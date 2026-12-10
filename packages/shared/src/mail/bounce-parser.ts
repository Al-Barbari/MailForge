export interface BounceInput {
  from: string;
  subject: string;
  bodyText: string;
  excludeEmail?: string;
}

export interface ParsedBounce {
  isBounce: boolean;
  bounceType: 'HARD' | 'SOFT' | null;
  smtpCode: string | null;
  bouncedRecipient: string | null;
  reason: string | null;
}

const BOUNCE_SENDERS = [
  'mailer-daemon',
  'postmaster',
  'mail delivery subsystem',
  'noreply-dmarc',
];

const BOUNCE_SUBJECT_PATTERNS = [
  /delivery status notification/i,
  /undeliverable/i,
  /returned mail/i,
  /mail delivery failed/i,
  /failure notice/i,
];

export function parseBounceMessage(input: BounceInput): ParsedBounce {
  const fromLower = input.from.toLowerCase();
  const isBounceSender = BOUNCE_SENDERS.some((s) => fromLower.includes(s));
  const isBounceSubject = BOUNCE_SUBJECT_PATTERNS.some((re) =>
    re.test(input.subject),
  );

  const codeMatch = input.bodyText.match(/\b([45]\d{2})\s+(?:[45]\.\d+\.\d+)?/);
  const smtpCode = codeMatch ? codeMatch[1] : null;

  if (!isBounceSender && !isBounceSubject && !smtpCode) {
    return {
      isBounce: false,
      bounceType: null,
      smtpCode: null,
      bouncedRecipient: null,
      reason: null,
    };
  }

  const bounceType: 'HARD' | 'SOFT' = smtpCode?.startsWith('4') ? 'SOFT' : 'HARD';

  // Prefer structured DSN headers before falling back to body regex
  const dsnHeaderMatch = input.bodyText.match(
    /(?:Final-Recipient|Original-Recipient|X-Failed-Recipients):\s*(?:rfc822;\s*)?([a-zA-Z0-9._%+-]+@[a-zA-Z0-9.-]+\.[a-zA-Z]{2,})/i,
  );
  let bouncedRecipient = dsnHeaderMatch ? dsnHeaderMatch[1].toLowerCase() : null;

  if (!bouncedRecipient) {
    const excludeLower = input.excludeEmail?.toLowerCase();
    const emailMatches =
      input.bodyText.match(/[a-zA-Z0-9._%+-]+@[a-zA-Z0-9.-]+\.[a-zA-Z]{2,}/g) ?? [];
    bouncedRecipient =
      emailMatches
        .find(
          (e) =>
            e.toLowerCase() !== excludeLower &&
            !BOUNCE_SENDERS.some((s) => e.toLowerCase().includes(s)) &&
            !e.toLowerCase().includes('googlemail.com'),
        )
        ?.toLowerCase() ?? null;
  }

  return {
    isBounce: true,
    bounceType,
    smtpCode,
    bouncedRecipient,
    reason: input.bodyText.slice(0, 300).trim(),
  };
}

export function shouldAutoPauseForBounceRate(
  bouncedCount: number,
  totalSentCount: number,
  thresholdPct: number = 3,
  minSamples: number = 20,
): boolean {
  if (totalSentCount < minSamples) return false;
  const ratePct = (bouncedCount / totalSentCount) * 100;
  return ratePct > thresholdPct;
}
