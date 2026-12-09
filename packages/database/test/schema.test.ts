import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

describe('Prisma Schema Completeness', () => {
  const schemaPath = resolve(__dirname, '../prisma/schema.prisma');
  const schema = readFileSync(schemaPath, 'utf-8');

  const requiredModels = [
    'User',
    'Mailbox',
    'DnsCheck',
    'Campaign',
    'SequenceStep',
    'Lead',
    'EmailLog',
    'WarmupLog',
    'SuppressionList',
  ];

  it.each(requiredModels)('defines model %s', (modelName) => {
    const regex = new RegExp(`^model\\s+${modelName}\\s+\\{`, 'm');
    expect(schema).toMatch(regex);
  });

  it('includes encrypted credential fields and OAuth2 fields on Mailbox', () => {
    expect(schema).toContain('smtpPassEncrypted');
    expect(schema).toContain('imapPassEncrypted');
    expect(schema).toContain('oauthAccessTokenEncrypted');
    expect(schema).toContain('oauthRefreshTokenEncrypted');
  });
});
