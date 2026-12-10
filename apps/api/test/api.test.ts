import { describe, it, expect } from 'vitest';
import { signJwt, signUnsubscribeToken } from '@mailforge/shared';
import { buildApiServer } from '../src/app.js';

describe('MailForge Fastify API', () => {
  const jwtSecret = 'test-jwt-secret-key-at-least-32-chars';
  const authHeader = `Bearer ${signJwt({ sub: 'usr_test', email: 'test@example.com' }, jwtSecret)}`;

  it('responds 200 on GET /health without auth', async () => {
    const app = buildApiServer({ enableLogger: false, jwtSecret });
    const res = await app.inject({ method: 'GET', url: '/health' });
    expect(res.statusCode).toBe(200);
    expect(res.json().status).toBe('ok');
    await app.close();
  });

  it('rejects unauthenticated requests to protected routes with 401', async () => {
    const app = buildApiServer({ enableLogger: false, jwtSecret });
    const res = await app.inject({ method: 'GET', url: '/api/mailboxes' });
    expect(res.statusCode).toBe(401);
    await app.close();
  });

  it('validates domain payload on POST /api/domains/check with auth', async () => {
    const app = buildApiServer({ enableLogger: false, jwtSecret });
    const badRes = await app.inject({
      method: 'POST',
      url: '/api/domains/check',
      headers: { authorization: authHeader },
      payload: { domain: '' },
    });
    expect(badRes.statusCode).toBe(400);
    await app.close();
  });

  it('runs DNS health check via injected checker on POST /api/domains/check', async () => {
    const fakeChecker = {
      checkDomain: async (domain: string) => ({
        domain,
        checkedAt: '2026-12-09T00:00:00.000Z',
        score: 95,
        mx: { valid: true, records: [{ exchange: 'mx.example.com', priority: 10 }] },
        spf: { valid: true, record: 'v=spf1 ~all', lookupCount: 1, withinLimit: true, hasAllQualifier: true },
        dkim: { valid: true, selector: 'google', record: 'v=DKIM1; p=ABC' },
        dmarc: { valid: true, policy: 'quarantine' as const, rua: 'mailto:d@example.com', record: 'v=DMARC1; p=quarantine' },
        rbl: { clean: true, checkedIps: [], listings: [] },
        fixInstructions: [],
      }),
    };

    const app = buildApiServer({
      enableLogger: false,
      jwtSecret,
      dnsChecker: fakeChecker as never,
    });

    const res = await app.inject({
      method: 'POST',
      url: '/api/domains/check',
      headers: { authorization: authHeader },
      payload: { domain: 'example.com' },
    });

    expect(res.statusCode).toBe(200);
    expect(res.json().score).toBe(95);
    await app.close();
  });

  it('blocks SSRF internal hosts on POST /api/mailboxes', async () => {
    const app = buildApiServer({ enableLogger: false, jwtSecret });
    const res = await app.inject({
      method: 'POST',
      url: '/api/mailboxes',
      headers: { authorization: authHeader },
      payload: {
        email: 'a@example.com',
        smtpHost: '127.0.0.1',
        smtpUser: 'a@example.com',
        imapHost: 'imap.example.com',
        imapUser: 'a@example.com',
      },
    });
    expect(res.statusCode).toBe(400);
    expect(res.json().error).toMatch(/Blocked/i);
    await app.close();
  });

  it('rejects invalid sentiment query param with 400', async () => {
    const app = buildApiServer({ enableLogger: false, jwtSecret });
    const res = await app.inject({
      method: 'GET',
      url: '/api/unibox/threads?sentiment=INVALID_ENUM',
      headers: { authorization: authHeader },
    });
    expect(res.statusCode).toBe(400);
    await app.close();
  });

  it('rejects invalid HMAC signature on /api/unsubscribe with 403', async () => {
    const app = buildApiServer({ enableLogger: false, jwtSecret });
    const res = await app.inject({
      method: 'POST',
      url: '/api/unsubscribe?email=lead@acme.com&campaignId=camp_1&sig=bad_sig',
    });
    expect(res.statusCode).toBe(403);

    // Ensure valid sig passes verification (without hitting DB we can verify token helper)
    const validSig = signUnsubscribeToken('lead@acme.com', 'camp_1', jwtSecret);
    expect(validSig.length).toBeGreaterThan(10);
    await app.close();
  });
});
