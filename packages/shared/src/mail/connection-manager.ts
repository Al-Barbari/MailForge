import nodemailer, { type Transporter } from 'nodemailer';
import type SMTPTransport from 'nodemailer/lib/smtp-transport/index.js';
import { ImapFlow, type ImapFlowOptions } from 'imapflow';
import { decryptNullable, encryptSecret } from '../crypto/encryption.js';
import {
  refreshOAuth2Token,
  type OAuthClientConfig,
  type OAuthProvider,
} from './oauth.js';

export interface MailboxConnectionConfig {
  id: string;
  email: string;
  displayName?: string | null;
  provider: 'SMTP_IMAP' | 'GOOGLE_OAUTH' | 'MICROSOFT_OAUTH';
  authType: 'PASSWORD' | 'OAUTH2';

  smtpHost: string;
  smtpPort: number;
  smtpSecure: boolean;
  smtpUser: string;
  smtpPassEncrypted?: string | null;

  imapHost: string;
  imapPort: number;
  imapSecure: boolean;
  imapUser: string;
  imapPassEncrypted?: string | null;

  oauthAccessTokenEncrypted?: string | null;
  oauthRefreshTokenEncrypted?: string | null;
  oauthTokenExpiresAt?: Date | null;
}

export interface SendMailInput {
  to: string | string[];
  subject: string;
  text: string;
  html?: string;
  inReplyTo?: string;
  references?: string | string[];
  headers?: Record<string, string>;
  listUnsubscribeUrl?: string;
}

export interface MailConnectionManagerOptions {
  encryptionKey?: string;
  oauthConfig?: OAuthClientConfig;
  onTokenRefreshed?: (
    mailboxId: string,
    tokens: {
      oauthAccessTokenEncrypted: string;
      oauthRefreshTokenEncrypted?: string;
      oauthTokenExpiresAt: Date;
    },
  ) => Promise<void>;
}

const TOKEN_REFRESH_SKEW_MS = 60_000;

export class MailConnectionManager {
  constructor(private readonly options: MailConnectionManagerOptions = {}) {}

  private async resolveOAuthAccessToken(
    mailbox: MailboxConnectionConfig,
  ): Promise<{ accessToken: string; refreshToken?: string }> {
    const accessToken = decryptNullable(
      mailbox.oauthAccessTokenEncrypted,
      this.options.encryptionKey,
    );
    const refreshToken = decryptNullable(
      mailbox.oauthRefreshTokenEncrypted,
      this.options.encryptionKey,
    );

    const isExpiring =
      !accessToken ||
      !mailbox.oauthTokenExpiresAt ||
      mailbox.oauthTokenExpiresAt.getTime() - Date.now() < TOKEN_REFRESH_SKEW_MS;

    if (!isExpiring && accessToken) {
      return { accessToken, refreshToken: refreshToken ?? undefined };
    }

    if (!refreshToken) {
      if (accessToken) return { accessToken };
      throw new Error(`Mailbox ${mailbox.email} has no valid OAuth2 access or refresh token.`);
    }

    if (mailbox.provider === 'SMTP_IMAP') {
      throw new Error(`Mailbox ${mailbox.email} uses OAUTH2 authType with SMTP_IMAP provider.`);
    }

    const refreshed = await refreshOAuth2Token(
      mailbox.provider as OAuthProvider,
      refreshToken,
      this.options.oauthConfig,
    );

    if (this.options.onTokenRefreshed) {
      await this.options.onTokenRefreshed(mailbox.id, {
        oauthAccessTokenEncrypted: encryptSecret(
          refreshed.accessToken,
          this.options.encryptionKey,
        ),
        oauthRefreshTokenEncrypted: refreshed.refreshToken
          ? encryptSecret(refreshed.refreshToken, this.options.encryptionKey)
          : undefined,
        oauthTokenExpiresAt: refreshed.expiresAt,
      });
    }

    return {
      accessToken: refreshed.accessToken,
      refreshToken: refreshed.refreshToken ?? refreshToken,
    };
  }

  async buildSmtpTransportOptions(
    mailbox: MailboxConnectionConfig,
  ): Promise<SMTPTransport.Options> {
    if (mailbox.authType === 'OAUTH2') {
      const { accessToken, refreshToken } = await this.resolveOAuthAccessToken(mailbox);
      const isGoogle = mailbox.provider === 'GOOGLE_OAUTH';
      return {
        host: mailbox.smtpHost,
        port: mailbox.smtpPort,
        secure: mailbox.smtpSecure,
        auth: {
          type: 'OAuth2',
          user: mailbox.smtpUser,
          accessToken,
          refreshToken,
          clientId: isGoogle
            ? (this.options.oauthConfig?.googleClientId ?? process.env.GOOGLE_CLIENT_ID)
            : (this.options.oauthConfig?.microsoftClientId ?? process.env.MICROSOFT_CLIENT_ID),
          clientSecret: isGoogle
            ? (this.options.oauthConfig?.googleClientSecret ?? process.env.GOOGLE_CLIENT_SECRET)
            : (this.options.oauthConfig?.microsoftClientSecret ?? process.env.MICROSOFT_CLIENT_SECRET),
        },
        connectionTimeout: 15_000,
        greetingTimeout: 15_000,
      };
    }

    const pass = decryptNullable(
      mailbox.smtpPassEncrypted,
      this.options.encryptionKey,
    );
    if (!pass) {
      throw new Error(`Mailbox ${mailbox.email} is missing SMTP password.`);
    }

    return {
      host: mailbox.smtpHost,
      port: mailbox.smtpPort,
      secure: mailbox.smtpSecure,
      auth: {
        user: mailbox.smtpUser,
        pass,
      },
      connectionTimeout: 15_000,
      greetingTimeout: 15_000,
    };
  }

  async createSmtpTransport(
    mailbox: MailboxConnectionConfig,
  ): Promise<Transporter> {
    const opts = await this.buildSmtpTransportOptions(mailbox);
    return nodemailer.createTransport(opts);
  }

  async verifySmtp(mailbox: MailboxConnectionConfig): Promise<{ ok: boolean; error?: string }> {
    const transport = await this.createSmtpTransport(mailbox);
    try {
      await transport.verify();
      return { ok: true };
    } catch (err) {
      return {
        ok: false,
        error: err instanceof Error ? err.message : 'SMTP verification failed',
      };
    } finally {
      transport.close();
    }
  }

  async sendMail(mailbox: MailboxConnectionConfig, input: SendMailInput) {
    const transport = await this.createSmtpTransport(mailbox);
    const headers: Record<string, string> = { ...(input.headers ?? {}) };
    if (input.listUnsubscribeUrl) {
      headers['List-Unsubscribe'] = `<${input.listUnsubscribeUrl}>`;
      headers['List-Unsubscribe-Post'] = 'List-Unsubscribe=One-Click';
    }

    try {
      const safeDisplayName = mailbox.displayName
        ? mailbox.displayName.replace(/[\r\n"]+/g, '').trim()
        : '';
      const from = safeDisplayName
        ? `"${safeDisplayName}" <${mailbox.email}>`
        : mailbox.email;

      return await transport.sendMail({
        from,
        to: input.to,
        subject: input.subject.replace(/[\r\n]+/g, ' ').trim(),
        text: input.text,
        html: input.html,
        inReplyTo: input.inReplyTo,
        references: input.references,
        headers,
      });
    } finally {
      transport.close();
    }
  }

  async buildImapClientOptions(
    mailbox: MailboxConnectionConfig,
  ): Promise<ImapFlowOptions> {
    if (mailbox.authType === 'OAUTH2') {
      const { accessToken } = await this.resolveOAuthAccessToken(mailbox);
      return {
        host: mailbox.imapHost,
        port: mailbox.imapPort,
        secure: mailbox.imapSecure,
        auth: {
          user: mailbox.imapUser,
          accessToken,
        },
        logger: false,
      };
    }

    const pass = decryptNullable(
      mailbox.imapPassEncrypted,
      this.options.encryptionKey,
    );
    if (!pass) {
      throw new Error(`Mailbox ${mailbox.email} is missing IMAP password.`);
    }

    return {
      host: mailbox.imapHost,
      port: mailbox.imapPort,
      secure: mailbox.imapSecure,
      auth: {
        user: mailbox.imapUser,
        pass,
      },
      logger: false,
    };
  }

  async createImapClient(mailbox: MailboxConnectionConfig): Promise<ImapFlow> {
    const opts = await this.buildImapClientOptions(mailbox);
    const client = new ImapFlow(opts);
    client.on('error', () => {
      // Prevent unhandled error event crashes on transient socket drops
    });
    return client;
  }

  async withImapClient<T>(
    mailbox: MailboxConnectionConfig,
    fn: (client: ImapFlow) => Promise<T>,
  ): Promise<T> {
    const client = await this.createImapClient(mailbox);
    try {
      await client.connect();
      return await fn(client);
    } finally {
      await client.logout().catch(() => {});
    }
  }

  async verifyImap(
    mailbox: MailboxConnectionConfig,
  ): Promise<{ ok: boolean; folders?: string[]; error?: string }> {
    try {
      const folders = await this.withImapClient(mailbox, async (client) => {
        const list = await client.list();
        return list.map((f) => f.path);
      });
      return { ok: true, folders };
    } catch (err) {
      return {
        ok: false,
        error: err instanceof Error ? err.message : 'IMAP verification failed',
      };
    }
  }
}
