import { describe, it, expect } from 'vitest';
import {
  renderTemplate,
  resolveSpintax,
  hashRenderedContent,
} from '../src/campaign/spintax.js';
import { lintEmailCopy } from '../src/campaign/spam-linter.js';
import {
  selectNextMailbox,
  computeNextJitteredSendTime,
} from '../src/campaign/scheduler.js';

describe('Campaign Sequencer (Spintax, Spam Linter, Rotation, Jitter)', () => {
  it('resolves nested Spintax and interpolates lead variables with unique SHA-256 hash', () => {
    const template = '{Hi|Hello|{Hey|Hey there}} {{firstName}}, {quick question|thought of {{company}}}!';
    const rendered1 = renderTemplate(
      template,
      { firstName: 'Sam', company: 'Acme' },
      () => 0,
    );
    const rendered2 = renderTemplate(
      template,
      { firstName: 'Sam', company: 'Acme' },
      () => 0.99,
    );

    expect(rendered1).toBe('Hi Sam, quick question!');
    expect(rendered2).toBe('Hey there Sam, thought of Acme!');
    expect(hashRenderedContent('Subj', rendered1)).not.toBe(
      hashRenderedContent('Subj', rendered2),
    );
    expect(resolveSpintax('{A|B}', () => 0)).toBe('A');

    // Lead variable containing braces must not be treated as Spintax
    const safeRendered = renderTemplate(
      '{Hi|Hello} {{firstName}}, {check|see} {{company}}',
      { firstName: 'Sam', company: '{Acme|Beta}' },
      () => 0,
    );
    expect(safeRendered).toBe('Hi Sam, check {Acme|Beta}');
  });

  it('lints email copy for spam triggers, ALL CAPS, excessive links, and missing List-Unsubscribe', () => {
    const bad = lintEmailCopy({
      subject: 'ACT NOW FOR 100% FREE MONEY!!!',
      body: 'Click here https://a.com https://b.com https://c.com guaranteed!',
      hasUnsubscribeHeader: false,
      plainTextOnly: false,
    });

    expect(bad.passed).toBe(false);
    expect(bad.warnings.length).toBeGreaterThanOrEqual(4);

    const good = lintEmailCopy({
      subject: 'Quick question about Acme',
      body: 'Hi Sam, noticed your team is scaling outbound. Worth a brief chat?',
      hasUnsubscribeHeader: true,
      plainTextOnly: true,
    });

    expect(good.passed).toBe(true);
    expect(good.score).toBe(100);
  });

  it('rotates evenly across active mailboxes under daily limits', () => {
    const pool = [
      { id: 'm1', status: 'ACTIVE', dailySendLimit: 30, sentTodayCount: 30 }, // full
      { id: 'm2', status: 'PAUSED', dailySendLimit: 30, sentTodayCount: 0 }, // paused
      { id: 'm3', status: 'ACTIVE', dailySendLimit: 30, sentTodayCount: 5 },
      { id: 'm4', status: 'ACTIVE', dailySendLimit: 30, sentTodayCount: 2 },
    ];

    const pick1 = selectNextMailbox(pool, 0);
    expect(pick1?.mailbox.id).toBe('m3');
    const pick2 = selectNextMailbox(pool, pick1!.nextCursor);
    expect(pick2?.mailbox.id).toBe('m4');
  });

  it('schedules jittered send times within sending days and hours', () => {
    // Saturday 2026-12-12 10:00 UTC -> should advance to Monday 2026-12-14 >= 08:30 UTC
    const saturday = new Date('2026-12-12T10:00:00Z');
    const next = computeNextJitteredSendTime(
      saturday,
      {
        sendingDays: [1, 2, 3, 4, 5],
        sendingWindowStart: '08:30',
        sendingWindowEnd: '16:30',
        timezone: 'UTC',
        minJitterSeconds: 180,
        maxJitterSeconds: 540,
      },
      () => 0.5,
    );

    expect(next.getUTCDay()).toBe(1); // Monday
    expect(next.getUTCHours()).toBe(8);
    expect(next.getUTCMinutes()).toBeGreaterThanOrEqual(30);
  });
});
