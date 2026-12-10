import { describe, it, expect } from 'vitest';
import {
  parseCsvLeads,
  validateLeadBatch,
} from '../src/leads/hygiene.js';

describe('Lead List Hygiene Pipeline', () => {
  it('parses CSV with custom column mapping', () => {
    const csv = [
      'Email Address,First,Company,Custom Note',
      'alice@acme.com,Alice,Acme Inc,"VIP lead"',
      'bob@beta.io,Bob,Beta IO,Referral',
    ].join('\n');

    const rows = parseCsvLeads(csv, {
      email: 'Email Address',
      firstName: 'First',
      company: 'Company',
      custom_1: 'Custom Note',
    });

    expect(rows).toHaveLength(2);
    expect(rows[0]).toMatchObject({
      email: 'alice@acme.com',
      firstName: 'Alice',
      company: 'Acme Inc',
      customFields: { custom_1: 'VIP lead' },
    });
  });

  it('filters invalid syntax, disposable domains, role-based emails, duplicates, and suppressed leads', async () => {
    const rows = [
      { email: 'alex@validcorp.com', firstName: 'Alex' },
      { email: 'alex@validcorp.com', firstName: 'Alex Dup' },
      { email: 'not-an-email', firstName: 'Bad' },
      { email: 'burner@mailinator.com', firstName: 'Burner' },
      { email: 'info@validcorp.com', firstName: 'Role' },
      { email: 'unsub@validcorp.com', firstName: 'Unsub' },
    ];

    const suppressionSet = new Set(['unsub@validcorp.com']);
    const mxCheck = async (domain: string) => domain === 'validcorp.com';

    const result = await validateLeadBatch(rows, suppressionSet, {
      skipRoleBased: true,
      checkMx: mxCheck,
    });

    expect(result.valid).toHaveLength(1);
    expect(result.valid[0].email).toBe('alex@validcorp.com');

    const reasons = result.rejected.map((r) => r.reason);
    expect(reasons).toContain('DUPLICATE');
    expect(reasons).toContain('SYNTAX');
    expect(reasons).toContain('DISPOSABLE');
    expect(reasons).toContain('ROLE_BASED');
    expect(reasons).toContain('SUPPRESSED');
  });
});
