import { resolve4, resolveMx, resolveTxt } from 'node:dns/promises';
import { isIPv4 } from 'node:net';

export interface DnsResolverAdapter {
  resolveMx(domain: string): Promise<Array<{ exchange: string; priority: number }>>;
  resolveTxt(domain: string): Promise<string[][]>;
  resolve4(domain: string): Promise<string[]>;
}

export const defaultDnsResolver: DnsResolverAdapter = {
  resolveMx: (domain) => resolveMx(domain),
  resolveTxt: (domain) => resolveTxt(domain),
  resolve4: (domain) => resolve4(domain),
};

export interface FixInstruction {
  category: 'MX' | 'SPF' | 'DKIM' | 'DMARC' | 'RBL';
  severity: 'critical' | 'warning' | 'info';
  title: string;
  recommendation: string;
}

export interface RblListing {
  ip: string;
  rbl: string;
  listed: boolean;
  response?: string;
}

export interface DnsHealthReport {
  domain: string;
  checkedAt: string;
  score: number;
  mx: {
    valid: boolean;
    records: Array<{ exchange: string; priority: number }>;
  };
  spf: {
    valid: boolean;
    record: string | null;
    lookupCount: number;
    withinLimit: boolean;
    hasAllQualifier: boolean;
  };
  dkim: {
    valid: boolean;
    selector: string | null;
    record: string | null;
  };
  dmarc: {
    valid: boolean;
    policy: 'none' | 'quarantine' | 'reject' | null;
    rua: string | null;
    record: string | null;
  };
  rbl: {
    clean: boolean;
    checkedIps: string[];
    listings: RblListing[];
  };
  fixInstructions: FixInstruction[];
}

export interface CheckDomainOptions {
  sendingIp?: string;
  dkimSelectors?: string[];
}

const DEFAULT_DKIM_SELECTORS = [
  'google',
  'selector1',
  'selector2',
  'default',
  'mail',
  'dkim',
  'k1',
  's1',
];

const RBL_ZONES = [
  'zen.spamhaus.org',
  'b.barracudacentral.org',
  'bl.spamcop.net',
];

const MAX_SPF_LOOKUPS = 10;

export class DnsHealthChecker {
  constructor(private readonly resolver: DnsResolverAdapter = defaultDnsResolver) {}

  async checkDomain(
    rawDomain: string,
    options: CheckDomainOptions = {},
  ): Promise<DnsHealthReport> {
    const domain = rawDomain.trim().toLowerCase();
    const fixInstructions: FixInstruction[] = [];

    const [mx, spf, dkim, dmarc] = await Promise.all([
      this.checkMx(domain, fixInstructions),
      this.checkSpf(domain, fixInstructions),
      this.checkDkim(
        domain,
        options.dkimSelectors ?? DEFAULT_DKIM_SELECTORS,
        fixInstructions,
      ),
      this.checkDmarc(domain, fixInstructions),
    ]);

    const candidateIps = await this.collectCandidateIps(
      mx.records,
      options.sendingIp,
    );
    const rbl = await this.checkRbls(candidateIps, fixInstructions);

    const score = this.calculateScore({ mx, spf, dkim, dmarc, rbl });

    return {
      domain,
      checkedAt: new Date().toISOString(),
      score,
      mx,
      spf,
      dkim,
      dmarc,
      rbl,
      fixInstructions,
    };
  }

  private async checkMx(domain: string, fixes: FixInstruction[]) {
    try {
      const records = await this.resolver.resolveMx(domain);
      const sorted = [...records].sort((a, b) => a.priority - b.priority);
      const valid = sorted.length > 0 && sorted.every((r) => Boolean(r.exchange));
      if (!valid) {
        fixes.push({
          category: 'MX',
          severity: 'critical',
          title: 'Missing MX records',
          recommendation: `Add at least one valid MX record for ${domain} so recipient servers can verify your mail exchanger and deliver bounces/replies.`,
        });
      }
      return { valid, records: sorted };
    } catch {
      fixes.push({
        category: 'MX',
        severity: 'critical',
        title: 'No MX records found',
        recommendation: `Publish an MX record for ${domain} pointing to your mail provider.`,
      });
      return { valid: false, records: [] };
    }
  }

  private async checkSpf(domain: string, fixes: FixInstruction[]) {
    const txtRecords = await this.safeResolveTxt(domain);
    const spfRecord =
      txtRecords.find((entry) => entry.toLowerCase().startsWith('v=spf1')) ?? null;

    if (!spfRecord) {
      fixes.push({
        category: 'SPF',
        severity: 'critical',
        title: 'Missing SPF record',
        recommendation: `Add a TXT record on ${domain} starting with "v=spf1" authorizing your sending server/provider and ending with "~all" or "-all".`,
      });
      return {
        valid: false,
        record: null,
        lookupCount: 0,
        withinLimit: true,
        hasAllQualifier: false,
      };
    }

    const hasAllQualifier = /\s[-~?+]all(\s|$)/i.test(spfRecord);
    if (!hasAllQualifier) {
      fixes.push({
        category: 'SPF',
        severity: 'warning',
        title: 'SPF record missing explicit "all" mechanism',
        recommendation: `End your SPF record with "~all" (softfail) or "-all" (hardfail) to prevent unauthorized spoofing.`,
      });
    }

    const visited = new Set<string>();
    const lookupCount = await this.countSpfLookups(domain, spfRecord, visited);
    const withinLimit = lookupCount <= MAX_SPF_LOOKUPS;

    if (!withinLimit) {
      fixes.push({
        category: 'SPF',
        severity: 'critical',
        title: `SPF exceeds 10-DNS-lookup limit (${lookupCount} lookups)`,
        recommendation: `Flatten or remove unused "include:" mechanisms on ${domain} so total recursive DNS lookups stay at or below ${MAX_SPF_LOOKUPS}.`,
      });
    }

    return {
      valid: true,
      record: spfRecord,
      lookupCount,
      withinLimit,
      hasAllQualifier,
    };
  }

  private async countSpfLookups(
    domain: string,
    spfRecord: string,
    visited: Set<string>,
  ): Promise<number> {
    if (visited.has(domain)) return 0;
    visited.add(domain);

    const tokens = spfRecord.trim().split(/\s+/);
    let count = 0;

    for (const rawToken of tokens) {
      const token = rawToken.replace(/^[+\-~?]/, '').toLowerCase();

      if (token.startsWith('include:')) {
        count += 1;
        const target = token.slice('include:'.length);
        if (target && !visited.has(target)) {
          const targetTxt = await this.safeResolveTxt(target);
          const nestedSpf = targetTxt.find((r) =>
            r.toLowerCase().startsWith('v=spf1'),
          );
          if (nestedSpf) {
            count += await this.countSpfLookups(target, nestedSpf, visited);
          }
        }
      } else if (token.startsWith('redirect=')) {
        count += 1;
        const target = token.slice('redirect='.length);
        if (target && !visited.has(target)) {
          const targetTxt = await this.safeResolveTxt(target);
          const nestedSpf = targetTxt.find((r) =>
            r.toLowerCase().startsWith('v=spf1'),
          );
          if (nestedSpf) {
            count += await this.countSpfLookups(target, nestedSpf, visited);
          }
        }
      } else if (
        token === 'a' ||
        token.startsWith('a:') ||
        token.startsWith('a/') ||
        token === 'mx' ||
        token.startsWith('mx:') ||
        token.startsWith('mx/') ||
        token === 'ptr' ||
        token.startsWith('ptr:') ||
        token.startsWith('exists:')
      ) {
        count += 1;
      }
    }

    return count;
  }

  private async checkDkim(
    domain: string,
    selectors: string[],
    fixes: FixInstruction[],
  ) {
    for (const selector of selectors) {
      const host = `${selector}._domainkey.${domain}`;
      const records = await this.safeResolveTxt(host);
      const dkimRecord = records.find(
        (r) => /p=[A-Za-z0-9+/=]{8,}/.test(r) || r.toLowerCase().includes('v=dkim1'),
      );
      if (dkimRecord) {
        const hasPublicKey = /p=[A-Za-z0-9+/=]{8,}/.test(dkimRecord);
        if (hasPublicKey) {
          return { valid: true, selector, record: dkimRecord };
        }
      }
    }

    fixes.push({
      category: 'DKIM',
      severity: 'critical',
      title: 'No valid DKIM public key found',
      recommendation: `Checked selectors (${selectors.join(', ')}) on ${domain}. Publish a 2048-bit DKIM TXT record at <selector>._domainkey.${domain}.`,
    });

    return { valid: false, selector: null, record: null };
  }

  private async checkDmarc(domain: string, fixes: FixInstruction[]) {
    const records = await this.safeResolveTxt(`_dmarc.${domain}`);
    const dmarcRecord =
      records.find((r) => r.toLowerCase().startsWith('v=dmarc1')) ?? null;

    if (!dmarcRecord) {
      fixes.push({
        category: 'DMARC',
        severity: 'critical',
        title: 'Missing DMARC record',
        recommendation: `Publish a TXT record at _dmarc.${domain}, e.g. "v=DMARC1; p=quarantine; rua=mailto:dmarc@${domain}".`,
      });
      return { valid: false, policy: null, rua: null, record: null };
    }

    const policyMatch = dmarcRecord.match(/\bp=(none|quarantine|reject)\b/i);
    const policy = policyMatch
      ? (policyMatch[1].toLowerCase() as 'none' | 'quarantine' | 'reject')
      : null;

    const ruaMatch = dmarcRecord.match(/\brua=([^;\s]+)/i);
    const rua = ruaMatch ? ruaMatch[1] : null;

    if (!policy) {
      fixes.push({
        category: 'DMARC',
        severity: 'critical',
        title: 'DMARC record missing policy tag (p=)',
        recommendation: `Add p=none, p=quarantine, or p=reject to _dmarc.${domain}.`,
      });
    } else if (policy === 'none') {
      fixes.push({
        category: 'DMARC',
        severity: 'warning',
        title: 'DMARC policy is set to "p=none" (monitoring only)',
        recommendation: `Once SPF and DKIM pass consistently, upgrade _dmarc.${domain} from p=none to p=quarantine or p=reject for stronger inbox trust.`,
      });
    }

    if (!rua) {
      fixes.push({
        category: 'DMARC',
        severity: 'info',
        title: 'DMARC aggregate reporting (rua=) not configured',
        recommendation: `Add rua=mailto:dmarc@${domain} to receive daily XML deliverability reports.`,
      });
    }

    return {
      valid: Boolean(policy),
      policy,
      rua,
      record: dmarcRecord,
    };
  }

  private async collectCandidateIps(
    mxRecords: Array<{ exchange: string; priority: number }>,
    explicitIp?: string,
  ): Promise<string[]> {
    const ips = new Set<string>();
    if (explicitIp && isIPv4(explicitIp)) {
      ips.add(explicitIp);
    }
    for (const mx of mxRecords.slice(0, 3)) {
      try {
        const resolved = await this.resolver.resolve4(mx.exchange);
        for (const ip of resolved) {
          ips.add(ip);
        }
      } catch {
        // Ignore unresolvable MX exchange A records
      }
    }
    return [...ips];
  }

  private async checkRbls(ips: string[], fixes: FixInstruction[]) {
    const listings: RblListing[] = [];
    let clean = true;

    for (const ip of ips) {
      const reversedIp = ip.split('.').reverse().join('.');
      for (const rbl of RBL_ZONES) {
        const queryHost = `${reversedIp}.${rbl}`;
        try {
          const result = await this.resolver.resolve4(queryHost);
          const first = result[0] ?? '';
          // Spamhaus returns 127.255.255.254 when queried from open/public DNS resolvers
          if (first.startsWith('127.255.255.')) {
            continue;
          }
          if (first.startsWith('127.0.0.')) {
            clean = false;
            listings.push({ ip, rbl, listed: true, response: first });
          }
        } catch {
          // NXDOMAIN means the IP is NOT listed on this RBL
        }
      }
    }

    if (!clean) {
      const listedNames = [...new Set(listings.map((l) => `${l.ip} on ${l.rbl}`))];
      fixes.push({
        category: 'RBL',
        severity: 'critical',
        title: 'Sending IP is listed on one or more RBL blacklists',
        recommendation: `Request delisting immediately for: ${listedNames.join(', ')}. Pause cold outreach from affected mailboxes until delisted.`,
      });
    }

    return { clean, checkedIps: ips, listings };
  }

  private calculateScore(input: {
    mx: { valid: boolean };
    spf: { valid: boolean; withinLimit: boolean };
    dkim: { valid: boolean };
    dmarc: { valid: boolean; policy: string | null; rua: string | null };
    rbl: { clean: boolean };
  }): number {
    let score = 0;

    if (input.mx.valid) score += 20;

    if (input.spf.valid) {
      score += 10;
      if (input.spf.withinLimit) score += 10;
    }

    if (input.dkim.valid) score += 20;

    if (input.dmarc.valid) {
      if (input.dmarc.policy === 'reject') {
        score += 20;
      } else if (input.dmarc.policy === 'quarantine') {
        score += input.dmarc.rua ? 20 : 15;
      } else if (input.dmarc.policy === 'none') {
        score += input.dmarc.rua ? 15 : 10;
      }
    }

    if (input.rbl.clean) score += 20;

    return Math.min(100, Math.max(0, score));
  }

  private async safeResolveTxt(domain: string): Promise<string[]> {
    try {
      const chunks = await this.resolver.resolveTxt(domain);
      return chunks.map((parts) => parts.join(''));
    } catch {
      return [];
    }
  }
}
