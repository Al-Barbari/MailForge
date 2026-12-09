import { describe, it, expect } from 'vitest';
import {
  DnsHealthChecker,
  type DnsResolverAdapter,
} from '../src/dns/health-checker.js';

function createMockResolver(records: {
  mx?: Record<string, Array<{ exchange: string; priority: number }>>;
  txt?: Record<string, string[][]>;
  a?: Record<string, string[]>;
}): DnsResolverAdapter {
  return {
    async resolveMx(domain: string) {
      if (records.mx?.[domain]) return records.mx[domain];
      throw Object.assign(new Error('ENOTFOUND'), { code: 'ENOTFOUND' });
    },
    async resolveTxt(domain: string) {
      if (records.txt?.[domain]) return records.txt[domain];
      throw Object.assign(new Error('ENOTFOUND'), { code: 'ENOTFOUND' });
    },
    async resolve4(domain: string) {
      if (records.a?.[domain]) return records.a[domain];
      throw Object.assign(new Error('ENOTFOUND'), { code: 'ENOTFOUND' });
    },
  };
}

describe('DnsHealthChecker', () => {
  it('scores 100/100 for a fully configured domain with clean RBLs', async () => {
    const resolver = createMockResolver({
      mx: {
        'example.com': [{ exchange: 'aspmx.l.google.com', priority: 1 }],
      },
      txt: {
        'example.com': [['v=spf1 include:_spf.google.com ~all']],
        '_spf.google.com': [['v=spf1 ip4:209.85.128.0/17 ~all']],
        'google._domainkey.example.com': [['v=DKIM1; k=rsa; p=MIIBIjANBgkqhkiG9w0BAQEFAAOCAQ8A']],
        '_dmarc.example.com': [['v=DMARC1; p=reject; rua=mailto:dmarc@example.com']],
      },
      a: {
        'aspmx.l.google.com': ['142.250.10.27'],
      },
    });

    const checker = new DnsHealthChecker(resolver);
    const report = await checker.checkDomain('example.com', { sendingIp: '209.85.128.10' });

    expect(report.score).toBe(100);
    expect(report.mx.valid).toBe(true);
    expect(report.spf.valid).toBe(true);
    expect(report.spf.lookupCount).toBe(1);
    expect(report.spf.withinLimit).toBe(true);
    expect(report.dkim.valid).toBe(true);
    expect(report.dkim.selector).toBe('google');
    expect(report.dmarc.valid).toBe(true);
    expect(report.dmarc.policy).toBe('reject');
    expect(report.dmarc.rua).toBe('mailto:dmarc@example.com');
    expect(report.rbl.clean).toBe(true);
    expect(report.fixInstructions).toHaveLength(0);
  });

  it('detects SPF exceeding the 10-DNS-lookup limit across nested includes', async () => {
    const txt: Record<string, string[][]> = {
      'heavy.com': [
        [
          'v=spf1 include:a.com include:b.com include:c.com include:d.com include:e.com include:f.com include:g.com include:h.com include:i.com include:j.com include:k.com ~all',
        ],
      ],
    };
    for (const letter of ['a', 'b', 'c', 'd', 'e', 'f', 'g', 'h', 'i', 'j', 'k']) {
      txt[`${letter}.com`] = [['v=spf1 ip4:1.2.3.4 ~all']];
    }

    const resolver = createMockResolver({
      mx: { 'heavy.com': [{ exchange: 'mail.heavy.com', priority: 10 }] },
      txt,
    });

    const checker = new DnsHealthChecker(resolver);
    const report = await checker.checkDomain('heavy.com');

    expect(report.spf.valid).toBe(true);
    expect(report.spf.lookupCount).toBe(11);
    expect(report.spf.withinLimit).toBe(false);
    expect(report.score).toBeLessThan(100);
    expect(report.fixInstructions.some((f) => f.category === 'SPF')).toBe(true);
  });

  it('flags RBL blacklisting and lowers score significantly', async () => {
    const resolver = createMockResolver({
      mx: { 'listed.com': [{ exchange: 'mail.listed.com', priority: 10 }] },
      txt: {
        'listed.com': [['v=spf1 mx -all']],
        'default._domainkey.listed.com': [['v=DKIM1; p=ABC123']],
        '_dmarc.listed.com': [['v=DMARC1; p=quarantine; rua=mailto:d@listed.com']],
      },
      a: {
        'mail.listed.com': ['1.2.3.4'],
        '4.3.2.1.zen.spamhaus.org': ['127.0.0.2'],
      },
    });

    const checker = new DnsHealthChecker(resolver);
    const report = await checker.checkDomain('listed.com');

    expect(report.rbl.clean).toBe(false);
    expect(report.rbl.listings.some((l) => l.rbl === 'zen.spamhaus.org' && l.listed)).toBe(true);
    expect(report.score).toBeLessThanOrEqual(75);
    expect(report.fixInstructions.some((f) => f.category === 'RBL')).toBe(true);
  });

  it('provides actionable fix instructions when MX, DKIM, and DMARC are missing', async () => {
    const resolver = createMockResolver({});
    const checker = new DnsHealthChecker(resolver);
    const report = await checker.checkDomain('broken.example');

    expect(report.score).toBe(20); // Only RBL clean baseline if no IP is listed
    expect(report.mx.valid).toBe(false);
    expect(report.spf.valid).toBe(false);
    expect(report.dkim.valid).toBe(false);
    expect(report.dmarc.valid).toBe(false);
    expect(report.fixInstructions.length).toBeGreaterThanOrEqual(4);
  });
});
