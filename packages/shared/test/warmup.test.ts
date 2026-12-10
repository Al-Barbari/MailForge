import { describe, it, expect } from 'vitest';
import {
  calculateNextWarmupLimit,
  selectWarmupPeers,
  generateWarmupEmail,
  generateWarmupReply,
  computeWarmupAnalytics,
  shouldAutoPauseForSpam,
  isJunkFolder,
} from '../src/warmup/engine.js';

describe('Warmup Engine Core', () => {
  it('ramps up daily warmup limit without exceeding maxCap', () => {
    expect(calculateNextWarmupLimit(2, 2, 40)).toBe(4);
    expect(calculateNextWarmupLimit(39, 2, 40)).toBe(40);
    expect(calculateNextWarmupLimit(40, 2, 40)).toBe(40);
  });

  it('selects warmup peers excluding the sender and preferring other domains', () => {
    const sender = { id: 'm1', email: 'a@d1.com', domain: 'd1.com' };
    const pool = [
      sender,
      { id: 'm2', email: 'b@d1.com', domain: 'd1.com' },
      { id: 'm3', email: 'c@d2.com', domain: 'd2.com' },
      { id: 'm4', email: 'd@d3.com', domain: 'd3.com' },
    ];

    const peers = selectWarmupPeers(sender, pool, 2);
    expect(peers).toHaveLength(2);
    expect(peers.every((p) => p.id !== 'm1')).toBe(true);
    // Cross-domain peers should be prioritized first
    expect(new Set(peers.map((p) => p.domain))).toEqual(new Set(['d2.com', 'd3.com']));
  });

  it('generates natural warmup emails and threaded replies', () => {
    const email = generateWarmupEmail('Alex', 'Jordan');
    expect(email.subject.length).toBeGreaterThan(5);
    expect(email.body.length).toBeGreaterThan(20);
    expect(email.body).toContain('Jordan');

    const reply = generateWarmupReply(email.subject, 'Jordan');
    expect(reply.subject).toMatch(/^Re:\s/i);
    expect(reply.body.length).toBeGreaterThan(10);
  });

  it('computes 7/14/30 day inbox vs spam placement analytics', () => {
    const now = Date.now();
    const dayMs = 86_400_000;
    const logs = [
      { folderFound: 'INBOX' as const, rescuedFromSpam: false, replied: true, sentAt: new Date(now - 1 * dayMs) },
      { folderFound: 'INBOX' as const, rescuedFromSpam: false, replied: false, sentAt: new Date(now - 2 * dayMs) },
      { folderFound: 'SPAM' as const, rescuedFromSpam: true, replied: true, sentAt: new Date(now - 3 * dayMs) },
      { folderFound: 'INBOX' as const, rescuedFromSpam: false, replied: false, sentAt: new Date(now - 10 * dayMs) },
      { folderFound: 'SPAM' as const, rescuedFromSpam: true, replied: false, sentAt: new Date(now - 20 * dayMs) },
    ];

    const stats7 = computeWarmupAnalytics(logs, 7, new Date(now));
    expect(stats7.totalSent).toBe(3);
    expect(stats7.inboxCount).toBe(2);
    expect(stats7.spamCount).toBe(1);
    expect(stats7.rescuedCount).toBe(1);
    expect(stats7.repliedCount).toBe(2);
    expect(stats7.spamRatePct).toBeCloseTo(33.33, 1);

    const stats30 = computeWarmupAnalytics(logs, 30, new Date(now));
    expect(stats30.totalSent).toBe(5);
    expect(stats30.spamRatePct).toBe(40);
  });

  it('triggers auto-pause when warmup spam rate exceeds 15% with sufficient sample', () => {
    expect(shouldAutoPauseForSpam(16, 10, 15)).toBe(true);
    expect(shouldAutoPauseForSpam(15, 10, 15)).toBe(false);
    expect(shouldAutoPauseForSpam(50, 2, 15)).toBe(false); // Too few samples
  });

  it('identifies junk/spam IMAP folders accurately', () => {
    expect(isJunkFolder({ path: '[Gmail]/Spam', specialUse: '\\Junk' })).toBe(true);
    expect(isJunkFolder({ path: 'Junk Email' })).toBe(true);
    expect(isJunkFolder({ path: 'INBOX', specialUse: '\\Inbox' })).toBe(false);
  });
});
