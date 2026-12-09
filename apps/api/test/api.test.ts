import { describe, it, expect } from 'vitest';
import { buildApiServer } from '../src/app.js';

describe('MailForge Fastify API', () => {
  it('responds 200 on GET /health', async () => {
    const app = buildApiServer({ enableLogger: false });
    const res = await app.inject({ method: 'GET', url: '/health' });
    expect(res.statusCode).toBe(200);
    const body = res.json();
    expect(body.status).toBe('ok');
    expect(body.service).toBe('mailforge-api');
    await app.close();
  });

  it('validates domain payload on POST /api/domains/check', async () => {
    const app = buildApiServer({ enableLogger: false });
    const badRes = await app.inject({
      method: 'POST',
      url: '/api/domains/check',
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
      dnsChecker: fakeChecker as never,
    });

    const res = await app.inject({
      method: 'POST',
      url: '/api/domains/check',
      payload: { domain: 'example.com' },
    });

    expect(res.statusCode).toBe(200);
    expect(res.json().score).toBe(95);
    await app.close();
  });
});
