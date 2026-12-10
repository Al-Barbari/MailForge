const API_BASE = process.env.NEXT_PUBLIC_API_URL ?? 'http://localhost:4000';

export interface DnsReport {
  domain: string;
  checkedAt: string;
  score: number;
  mx: { valid: boolean; records: Array<{ exchange: string; priority: number }> };
  spf: { valid: boolean; record: string | null; lookupCount: number; withinLimit: boolean };
  dkim: { valid: boolean; selector: string | null; record: string | null };
  dmarc: { valid: boolean; policy: string | null; rua: string | null; record: string | null };
  rbl: { clean: boolean; checkedIps: string[]; listings: Array<{ ip: string; rbl: string; listed: boolean }> };
  fixInstructions: Array<{
    category: string;
    severity: 'critical' | 'warning' | 'info';
    title: string;
    recommendation: string;
  }>;
}

export interface MailboxItem {
  id: string;
  email: string;
  displayName?: string | null;
  domain: string;
  provider: string;
  status: string;
  pauseReason?: string | null;
  dailySendLimit: number;
  sentTodayCount: number;
  dnsHealthScore: number;
  warmupEnabled: boolean;
  warmupCurrentLimit: number;
  warmupSentToday: number;
  warmupMaxCap: number;
  warmupSpamRatePct: number;
  bounceRatePct: number;
}

export interface LintResponse {
  lint: {
    score: number;
    passed: boolean;
    warnings: Array<{ code: string; severity: string; message: string }>;
  };
  preview: {
    subject: string;
    body: string;
    contentHash: string;
  };
}

export async function checkDomainDns(domain: string, sendingIp?: string): Promise<DnsReport> {
  const res = await fetch(`${API_BASE}/api/domains/check`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ domain, ...(sendingIp ? { sendingIp } : {}) }),
  });
  if (!res.ok) throw new Error('DNS check failed');
  return res.json();
}

export async function fetchMailboxes(): Promise<MailboxItem[]> {
  const res = await fetch(`${API_BASE}/api/mailboxes`, { cache: 'no-store' });
  if (!res.ok) return [];
  return res.json();
}

export async function lintCampaignCopy(payload: {
  subject: string;
  body: string;
  hasUnsubscribeHeader: boolean;
  plainTextOnly: boolean;
  sampleVariables?: Record<string, string>;
}): Promise<LintResponse> {
  const res = await fetch(`${API_BASE}/api/campaigns/lint`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload),
  });
  if (!res.ok) throw new Error('Lint request failed');
  return res.json();
}

export async function fetchUniboxThreads() {
  const res = await fetch(`${API_BASE}/api/unibox/threads`, { cache: 'no-store' });
  if (!res.ok) return [];
  return res.json();
}

export async function sendUniboxReply(
  leadId: string,
  payload: { mailboxId: string; subject: string; bodyText: string },
) {
  const res = await fetch(`${API_BASE}/api/unibox/threads/${leadId}/reply`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload),
  });
  if (!res.ok) throw new Error('Failed to send reply');
  return res.json();
}
