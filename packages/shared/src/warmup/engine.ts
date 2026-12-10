export interface WarmupPeer {
  id: string;
  email: string;
  domain: string;
  displayName?: string | null;
}

export interface WarmupLogSample {
  folderFound: 'INBOX' | 'SPAM' | 'UNKNOWN';
  rescuedFromSpam: boolean;
  replied: boolean;
  sentAt: Date;
}

export interface WarmupAnalyticsWindow {
  windowDays: number;
  totalSent: number;
  inboxCount: number;
  spamCount: number;
  unknownCount: number;
  rescuedCount: number;
  repliedCount: number;
  inboxRatePct: number;
  spamRatePct: number;
}

export function calculateNextWarmupLimit(
  currentLimit: number,
  dailyIncrement: number,
  maxCap: number,
): number {
  return Math.min(maxCap, currentLimit + Math.max(1, dailyIncrement));
}

function shuffleArray<T>(items: T[], randomFn: () => number): T[] {
  const copy = [...items];
  for (let i = copy.length - 1; i > 0; i--) {
    const j = Math.floor(randomFn() * (i + 1));
    [copy[i], copy[j]] = [copy[j], copy[i]];
  }
  return copy;
}

export function selectWarmupPeers<T extends WarmupPeer>(
  sender: T,
  pool: T[],
  count: number,
  randomFn: () => number = Math.random,
): T[] {
  const candidates = pool.filter((m) => m.id !== sender.id);
  const crossDomain = shuffleArray(
    candidates.filter((m) => m.domain !== sender.domain),
    randomFn,
  );
  const sameDomain = shuffleArray(
    candidates.filter((m) => m.domain === sender.domain),
    randomFn,
  );
  return [...crossDomain, ...sameDomain].slice(0, Math.max(0, count));
}

const SUBJECT_TEMPLATES = [
  'Quick check-in on {topic}',
  'Following up on {topic} notes',
  'Thoughts on {topic} this week?',
  'Schedule update for {topic}',
  'Reconnecting about {topic}',
];

const TOPICS = [
  'Q2 planning',
  'the project timeline',
  'our team sync',
  'the draft proposal',
  'next week’s agenda',
  'the vendor review',
];

const BODY_OPENERS = [
  'Hope your week is going smoothly.',
  'Just wanted to touch base briefly.',
  'Hope you had a great start to the day.',
  'Wanted to send a quick note before things get busy.',
];

const BODY_CLOSERS = [
  'Let me know what works best on your end.',
  'Happy to jump on a quick call if that helps.',
  'Appreciate you taking a look when you have a moment.',
  'Talk soon and have a great rest of your day.',
];

function pick<T>(items: T[], idx?: number): T {
  const index = idx ?? Math.floor(Math.random() * items.length);
  return items[index % items.length];
}

export function generateWarmupEmail(
  senderName: string,
  receiverName: string,
): { subject: string; body: string } {
  const topic = pick(TOPICS);
  const subject = pick(SUBJECT_TEMPLATES).replace('{topic}', topic);
  const opener = pick(BODY_OPENERS);
  const closer = pick(BODY_CLOSERS);
  const body = `Hi ${receiverName},\n\n${opener} I was reviewing ${topic} and wanted to make sure we're aligned on the next steps.\n\n${closer}\n\nBest,\n${senderName}`;
  return { subject, body };
}

const REPLY_BODIES = [
  'Thanks for the note! Everything looks good on my end — let’s keep moving forward as planned.',
  'Got it, appreciate the update. I will review the details this afternoon and follow up.',
  'Sounds great, thanks for checking in! Looking forward to catching up soon.',
  'Thanks for sending this over. Everything is aligned from my side.',
];

export function generateWarmupReply(
  originalSubject: string,
  responderName: string,
): { subject: string; body: string } {
  const normalizedSubject = /^re:/i.test(originalSubject.trim())
    ? originalSubject.trim()
    : `Re: ${originalSubject.trim()}`;
  const body = `${pick(REPLY_BODIES)}\n\nBest,\n${responderName}`;
  return { subject: normalizedSubject, body };
}

export function computeWarmupAnalytics(
  logs: WarmupLogSample[],
  windowDays: number,
  now: Date = new Date(),
): WarmupAnalyticsWindow {
  const cutoff = now.getTime() - windowDays * 86_400_000;
  const inWindow = logs.filter((l) => l.sentAt.getTime() >= cutoff);

  const totalSent = inWindow.length;
  const inboxCount = inWindow.filter((l) => l.folderFound === 'INBOX').length;
  const spamCount = inWindow.filter((l) => l.folderFound === 'SPAM').length;
  const unknownCount = inWindow.filter((l) => l.folderFound === 'UNKNOWN').length;
  const rescuedCount = inWindow.filter((l) => l.rescuedFromSpam).length;
  const repliedCount = inWindow.filter((l) => l.replied).length;

  const placed = inboxCount + spamCount;
  const inboxRatePct = placed > 0 ? Number(((inboxCount / placed) * 100).toFixed(2)) : 100;
  const spamRatePct = placed > 0 ? Number(((spamCount / placed) * 100).toFixed(2)) : 0;

  return {
    windowDays,
    totalSent,
    inboxCount,
    spamCount,
    unknownCount,
    rescuedCount,
    repliedCount,
    inboxRatePct,
    spamRatePct,
  };
}

export function shouldAutoPauseForSpam(
  spamRatePct: number,
  placedSampleCount: number,
  thresholdPct: number = 15,
  minSampleSize: number = 5,
): boolean {
  if (placedSampleCount < minSampleSize) return false;
  return spamRatePct > thresholdPct;
}

export function isJunkFolder(folder: { path: string; specialUse?: string }): boolean {
  if (folder.specialUse && folder.specialUse.toLowerCase() === '\\junk') {
    return true;
  }
  const normalized = folder.path.toLowerCase();
  return (
    normalized === 'spam' ||
    normalized === 'junk' ||
    normalized === 'junk email' ||
    normalized === 'bulk mail' ||
    normalized.endsWith('/spam') ||
    normalized.endsWith('/junk')
  );
}
