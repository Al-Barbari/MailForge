export interface SpamLintInput {
  subject: string;
  body: string;
  hasUnsubscribeHeader: boolean;
  plainTextOnly: boolean;
}

export interface SpamLintWarning {
  code: string;
  severity: 'high' | 'medium' | 'low';
  message: string;
}

export interface SpamLintResult {
  score: number;
  passed: boolean;
  warnings: SpamLintWarning[];
}

const SPAM_TRIGGER_PHRASES = [
  'free money',
  '100% free',
  'act now',
  'guaranteed',
  'click here',
  'urgent',
  'risk-free',
  'winner',
  'buy now',
  'limited time offer',
  'no obligation',
];

export function lintEmailCopy(input: SpamLintInput): SpamLintResult {
  const warnings: SpamLintWarning[] = [];
  let penalty = 0;

  const combined = `${input.subject}\n${input.body}`.toLowerCase();
  const matchedTriggers = SPAM_TRIGGER_PHRASES.filter((phrase) =>
    combined.includes(phrase),
  );
  if (matchedTriggers.length > 0) {
    penalty += Math.min(40, matchedTriggers.length * 15);
    warnings.push({
      code: 'SPAM_TRIGGER_WORDS',
      severity: 'high',
      message: `Contains spam trigger phrases: ${matchedTriggers.join(', ')}`,
    });
  }

  const lettersOnly = input.subject.replace(/[^a-zA-Z]/g, '');
  if (lettersOnly.length >= 6 && lettersOnly === lettersOnly.toUpperCase()) {
    penalty += 25;
    warnings.push({
      code: 'ALL_CAPS_SUBJECT',
      severity: 'high',
      message: 'Subject line is ALL CAPS, which strongly triggers spam filters.',
    });
  }

  if ((input.subject.match(/!/g)?.length ?? 0) >= 2) {
    penalty += 10;
    warnings.push({
      code: 'EXCESSIVE_EXCLAMATION',
      severity: 'medium',
      message: 'Avoid multiple exclamation marks in the subject line.',
    });
  }

  const urlCount = input.body.match(/https?:\/\/\S+/gi)?.length ?? 0;
  if (urlCount > 2) {
    penalty += 20;
    warnings.push({
      code: 'EXCESSIVE_LINKS',
      severity: 'high',
      message: `Body contains ${urlCount} links (keep cold emails to <= 2 links or plain text).`,
    });
  }

  if (!input.hasUnsubscribeHeader) {
    penalty += 15;
    warnings.push({
      code: 'MISSING_LIST_UNSUBSCRIBE',
      severity: 'medium',
      message: 'Missing List-Unsubscribe header for bulk/outreach compliance.',
    });
  }

  if (!input.plainTextOnly) {
    penalty += 5;
    warnings.push({
      code: 'HTML_MODE_ENABLED',
      severity: 'low',
      message: 'Plain-text-first mode is recommended over HTML to maximize primary inbox placement.',
    });
  }

  const score = Math.max(0, 100 - penalty);
  return {
    score,
    passed: score >= 70 && !warnings.some((w) => w.severity === 'high'),
    warnings,
  };
}
