import { describe, it, expect, vi } from 'vitest';
import {
  parseBounceMessage,
  shouldAutoPauseForBounceRate,
} from '../src/mail/bounce-parser.js';
import { classifyReplySentiment } from '../src/mail/sentiment.js';

describe('Bounce Parser & Sentiment Classifier', () => {
  it('parses hard bounce DSN (550 5.1.1) and extracts recipient email', () => {
    const result = parseBounceMessage({
      from: 'mailer-daemon@googlemail.com',
      subject: 'Delivery Status Notification (Failure)',
      bodyText:
        'Address not found. Your message could not be delivered to ghost@deadcompany.com. 550 5.1.1 The email account that you tried to reach does not exist.',
    });

    expect(result.isBounce).toBe(true);
    expect(result.bounceType).toBe('HARD');
    expect(result.smtpCode).toBe('550');
    expect(result.bouncedRecipient).toBe('ghost@deadcompany.com');
  });

  it('parses soft bounce (421 / mailbox full)', () => {
    const result = parseBounceMessage({
      from: 'postmaster@outlook.com',
      subject: 'Undeliverable: Quick question',
      bodyText: '452 4.2.2 Mailbox full for user@busycorp.com, try again later.',
    });

    expect(result.isBounce).toBe(true);
    expect(result.bounceType).toBe('SOFT');
    expect(result.bouncedRecipient).toBe('user@busycorp.com');
  });

  it('prefers Final-Recipient DSN header over earlier sender email in body', () => {
    const result = parseBounceMessage({
      from: 'MAILER-DAEMON@mx.example.com',
      subject: 'Returned mail: see transcript for details',
      bodyText:
        'From: sender@mycompany.com\nTo: target@client.org\nFinal-Recipient: rfc822; target@client.org\nDiagnostic-Code: smtp; 550 5.1.1 User unknown',
      excludeEmail: 'sender@mycompany.com',
    });

    expect(result.isBounce).toBe(true);
    expect(result.bounceType).toBe('HARD');
    expect(result.bouncedRecipient).toBe('target@client.org');
  });

  it('auto-pauses mailbox when bounce rate exceeds 3% with sufficient sends', () => {
    expect(shouldAutoPauseForBounceRate(4, 100, 3)).toBe(true);
    expect(shouldAutoPauseForBounceRate(3, 100, 3)).toBe(false);
    expect(shouldAutoPauseForBounceRate(1, 5, 3)).toBe(false); // < minSamples
  });

  it('classifies reply sentiments accurately', () => {
    expect(
      classifyReplySentiment('Re: Quick chat', 'Yes, sounds interesting! Let us book a call Tuesday.'),
    ).toBe('INTERESTED');
    expect(
      classifyReplySentiment('Re: Quick chat', 'Please unsubscribe me from this list.'),
    ).toBe('UNSUBSCRIBE');
    expect(
      classifyReplySentiment('Automatic reply: Out of Office', 'I am out of office until Monday.'),
    ).toBe('OUT_OF_OFFICE');
    expect(
      classifyReplySentiment('Re: Quick chat', 'No thanks, we are not interested right now.'),
    ).toBe('NOT_INTERESTED');
  });
});
