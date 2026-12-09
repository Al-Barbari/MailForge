import { describe, it, expect, vi } from 'vitest';
import { randomBytes } from 'node:crypto';
import { encryptSecret } from '../src/crypto/encryption.js';
import {
  MailConnectionManager,
  type MailboxConnectionConfig,
} from '../src/mail/connection-manager.js';
import { buildXOAuth2Token, refreshOAuth2Token } from '../src/mail/oauth.js';

describe('MailConnectionManager & OAuth2', () => {
  const key = randomBytes(32).toString('hex');

  const passwordMailbox: MailboxConnectionConfig = {
    id: 'mbx_1',
    email: 'alex@outreach.example',
    displayName: 'Alex Rivera',
    provider: 'SMTP_IMAP',
    authType: 'PASSWORD',
    smtpHost: 'smtp.outreach.example',
    smtpPort: 587,
    smtpSecure: false,
    smtpUser: 'alex@outreach.example',
    smtpPassEncrypted: encryptSecret('smtp-secret-123', key),
    imapHost: 'imap.outreach.example',
    imapPort: 993,
    imapSecure: true,
    imapUser: 'alex@outreach.example',
    imapPassEncrypted: encryptSecret('imap-secret-456', key),
  };

  const oauthMailbox: MailboxConnectionConfig = {
    id: 'mbx_2',
    email: 'alex@workspace.example',
    displayName: 'Alex Workspace',
    provider: 'GOOGLE_OAUTH',
    authType: 'OAUTH2',
    smtpHost: 'smtp.gmail.com',
    smtpPort: 465,
    smtpSecure: true,
    smtpUser: 'alex@workspace.example',
    imapHost: 'imap.gmail.com',
    imapPort: 993,
    imapSecure: true,
    imapUser: 'alex@workspace.example',
    oauthAccessTokenEncrypted: encryptSecret('ya29.valid-access-token', key),
    oauthRefreshTokenEncrypted: encryptSecret('1//valid-refresh-token', key),
    oauthTokenExpiresAt: new Date(Date.now() + 3600_000),
  };

  it('builds valid XOAUTH2 base64 token string', () => {
    const token = buildXOAuth2Token('user@example.com', 'access-123');
    const decoded = Buffer.from(token, 'base64').toString('utf8');
    expect(decoded).toBe('user=user@example.com\x01auth=Bearer access-123\x01\x01');
  });

  it('creates Nodemailer SMTP options with decrypted password', async () => {
    const manager = new MailConnectionManager({ encryptionKey: key });
    const opts = await manager.buildSmtpTransportOptions(passwordMailbox);

    expect(opts.host).toBe('smtp.outreach.example');
    expect(opts.port).toBe(587);
    expect(opts.auth).toEqual({
      user: 'alex@outreach.example',
      pass: 'smtp-secret-123',
    });
  });

  it('creates Nodemailer SMTP options with OAuth2 XOAUTH2 credentials', async () => {
    const manager = new MailConnectionManager({ encryptionKey: key });
    const opts = await manager.buildSmtpTransportOptions(oauthMailbox);

    expect(opts.host).toBe('smtp.gmail.com');
    expect(opts.auth).toMatchObject({
      type: 'OAuth2',
      user: 'alex@workspace.example',
      accessToken: 'ya29.valid-access-token',
      refreshToken: '1//valid-refresh-token',
    });
  });

  it('creates ImapFlow options with decrypted password or OAuth2 accessToken', async () => {
    const manager = new MailConnectionManager({ encryptionKey: key });

    const passImap = await manager.buildImapClientOptions(passwordMailbox);
    expect(passImap.auth).toEqual({
      user: 'alex@outreach.example',
      pass: 'imap-secret-456',
    });

    const oauthImap = await manager.buildImapClientOptions(oauthMailbox);
    expect(oauthImap.auth).toEqual({
      user: 'alex@workspace.example',
      accessToken: 'ya29.valid-access-token',
    });
  });

  it('refreshes expired OAuth2 tokens via provider endpoint', async () => {
    const mockFetch = vi.fn().mockResolvedValue({
      ok: true,
      json: async () => ({
        access_token: 'ya29.refreshed-token',
        expires_in: 3600,
      }),
    });

    const refreshed = await refreshOAuth2Token(
      'GOOGLE_OAUTH',
      '1//valid-refresh-token',
      {
        googleClientId: 'gid',
        googleClientSecret: 'gsec',
      },
      mockFetch as unknown as typeof fetch,
    );

    expect(mockFetch).toHaveBeenCalledTimes(1);
    expect(refreshed.accessToken).toBe('ya29.refreshed-token');
    expect(refreshed.expiresAt.getTime()).toBeGreaterThan(Date.now());
  });
});
