const API_BASE = process.env.NEXT_PUBLIC_API_URL ?? 'http://localhost:4000';
const TOKEN_STORAGE_KEY = 'mailforge_jwt';

export function getAuthToken(): string | null {
  if (typeof window === 'undefined') return null;
  return window.localStorage.getItem(TOKEN_STORAGE_KEY);
}

export function setAuthToken(token: string) {
  if (typeof window !== 'undefined') {
    window.localStorage.setItem(TOKEN_STORAGE_KEY, token);
  }
}

export function clearAuthToken() {
  if (typeof window !== 'undefined') {
    window.localStorage.removeItem(TOKEN_STORAGE_KEY);
  }
}

function authHeaders(extra: Record<string, string> = {}): Record<string, string> {
  const token = getAuthToken();
  return {
    ...(token ? { Authorization: `Bearer ${token}` } : {}),
    ...extra,
  };
}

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

export interface WarmupAnalyticsResponse {
  mailboxId: string;
  warmupEnabled: boolean;
  warmupCurrentLimit: number;
  warmupSentToday: number;
  warmupMaxCap: number;
  windows: {
    last7Days: {
      windowDays: number;
      totalSent: number;
      inboxCount: number;
      spamCount: number;
      rescuedCount: number;
      repliedCount: number;
      inboxRatePct: number;
      spamRatePct: number;
    };
    last14Days: { totalSent: number; inboxCount: number; spamCount: number; inboxRatePct: number; spamRatePct: number };
    last30Days: { totalSent: number; inboxCount: number; spamCount: number; inboxRatePct: number; spamRatePct: number };
  };
}

export interface CampaignItem {
  id: string;
  name: string;
  status: string;
  plainTextOnly: boolean;
  _count?: { leads: number };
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

export async function registerUser(email: string, password: string, name?: string) {
  const res = await fetch(`${API_BASE}/api/auth/register`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ email, password, name }),
  });
  const data = await res.json();
  if (!res.ok) throw new Error(data.error ?? 'Registration failed');
  setAuthToken(data.token);
  return data;
}

export async function loginUser(email: string, password: string) {
  const res = await fetch(`${API_BASE}/api/auth/login`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ email, password }),
  });
  const data = await res.json();
  if (!res.ok) throw new Error(data.error ?? 'Login failed');
  setAuthToken(data.token);
  return data;
}

export async function checkDomainDns(domain: string, sendingIp?: string): Promise<DnsReport> {
  const res = await fetch(`${API_BASE}/api/domains/check`, {
    method: 'POST',
    headers: authHeaders({ 'Content-Type': 'application/json' }),
    body: JSON.stringify({ domain, ...(sendingIp ? { sendingIp } : {}) }),
  });
  if (!res.ok) throw new Error('DNS check failed');
  return res.json();
}

export async function fetchMailboxes(): Promise<MailboxItem[]> {
  const res = await fetch(`${API_BASE}/api/mailboxes`, {
    headers: authHeaders(),
    cache: 'no-store',
  });
  if (!res.ok) return [];
  return res.json();
}

export async function createMailbox(payload: {
  email: string;
  displayName?: string;
  smtpHost: string;
  smtpPort: number;
  smtpSecure: boolean;
  smtpUser: string;
  smtpPass: string;
  imapHost: string;
  imapPort: number;
  imapSecure: boolean;
  imapUser: string;
  imapPass: string;
  warmupEnabled: boolean;
}): Promise<MailboxItem> {
  const res = await fetch(`${API_BASE}/api/mailboxes`, {
    method: 'POST',
    headers: authHeaders({ 'Content-Type': 'application/json' }),
    body: JSON.stringify(payload),
  });
  const data = await res.json();
  if (!res.ok) throw new Error(data.error ?? 'Failed to create mailbox');
  return data;
}

export async function verifyMailbox(id: string) {
  const res = await fetch(`${API_BASE}/api/mailboxes/${id}/verify`, {
    method: 'POST',
    headers: authHeaders(),
  });
  return res.json();
}

export async function toggleMailboxWarmup(id: string, warmupEnabled: boolean) {
  const res = await fetch(`${API_BASE}/api/mailboxes/${id}/warmup/toggle`, {
    method: 'POST',
    headers: authHeaders({ 'Content-Type': 'application/json' }),
    body: JSON.stringify({ warmupEnabled }),
  });
  if (!res.ok) throw new Error('Failed to toggle warmup');
  return res.json();
}

export async function fetchMailboxWarmupAnalytics(id: string): Promise<WarmupAnalyticsResponse | null> {
  const res = await fetch(`${API_BASE}/api/mailboxes/${id}/warmup-analytics`, {
    headers: authHeaders(),
    cache: 'no-store',
  });
  if (!res.ok) return null;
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
    headers: authHeaders({ 'Content-Type': 'application/json' }),
    body: JSON.stringify(payload),
  });
  if (!res.ok) throw new Error('Lint request failed');
  return res.json();
}

export async function fetchCampaigns(): Promise<CampaignItem[]> {
  const res = await fetch(`${API_BASE}/api/campaigns`, {
    headers: authHeaders(),
    cache: 'no-store',
  });
  if (!res.ok) return [];
  return res.json();
}

export async function createCampaign(payload: {
  name: string;
  plainTextOnly: boolean;
  mailboxIds: string[];
  steps: Array<{
    stepOrder: number;
    delayDays: number;
    subjectTemplate: string;
    bodyTemplate: string;
    isReplyThread: boolean;
  }>;
}) {
  const res = await fetch(`${API_BASE}/api/campaigns`, {
    method: 'POST',
    headers: authHeaders({ 'Content-Type': 'application/json' }),
    body: JSON.stringify(payload),
  });
  const data = await res.json();
  if (!res.ok) throw new Error(data.error ?? 'Failed to create campaign');
  return data;
}

export async function importCampaignLeads(campaignId: string, csvText: string) {
  const res = await fetch(`${API_BASE}/api/campaigns/${campaignId}/leads/import`, {
    method: 'POST',
    headers: authHeaders({ 'Content-Type': 'application/json' }),
    body: JSON.stringify({ csvText }),
  });
  const data = await res.json();
  if (!res.ok) throw new Error(data.error ?? 'Failed to import leads');
  return data;
}

export async function launchCampaign(campaignId: string) {
  const res = await fetch(`${API_BASE}/api/campaigns/${campaignId}/launch`, {
    method: 'POST',
    headers: authHeaders(),
  });
  const data = await res.json();
  if (!res.ok) throw new Error(data.error ?? 'Failed to launch campaign');
  return data;
}

export async function fetchUniboxThreads() {
  const res = await fetch(`${API_BASE}/api/unibox/threads`, {
    headers: authHeaders(),
    cache: 'no-store',
  });
  if (!res.ok) return [];
  return res.json();
}

export async function sendUniboxReply(
  leadId: string,
  payload: { mailboxId: string; subject: string; bodyText: string },
) {
  const res = await fetch(`${API_BASE}/api/unibox/threads/${leadId}/reply`, {
    method: 'POST',
    headers: authHeaders({ 'Content-Type': 'application/json' }),
    body: JSON.stringify(payload),
  });
  if (!res.ok) throw new Error('Failed to send reply');
  return res.json();
}

export async function updateLeadSentiment(leadId: string, sentiment: string) {
  const res = await fetch(`${API_BASE}/api/unibox/leads/${leadId}/sentiment`, {
    method: 'PATCH',
    headers: authHeaders({ 'Content-Type': 'application/json' }),
    body: JSON.stringify({ sentiment }),
  });
  if (!res.ok) throw new Error('Failed to update sentiment');
  return res.json();
}
