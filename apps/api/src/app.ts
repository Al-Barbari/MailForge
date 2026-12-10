import Fastify, { type FastifyInstance } from 'fastify';
import cors from '@fastify/cors';
import { z } from 'zod';
import { prisma } from '@mailforge/database';
import {
  DnsHealthChecker,
  MailConnectionManager,
  computeWarmupAnalytics,
  encryptNullable,
  encryptSecret,
} from '@mailforge/shared';

export interface ApiServerOptions {
  enableLogger?: boolean;
  dnsChecker?: DnsHealthChecker;
  mailManager?: MailConnectionManager;
}

const domainCheckSchema = z.object({
  domain: z.string().trim().min(3).max(255),
  sendingIp: z.string().ip().optional(),
  dkimSelectors: z.array(z.string().min(1)).optional(),
});

const createMailboxSchema = z.object({
  userId: z.string().min(1),
  email: z.string().email(),
  displayName: z.string().optional(),
  provider: z.enum(['SMTP_IMAP', 'GOOGLE_OAUTH', 'MICROSOFT_OAUTH']).default('SMTP_IMAP'),
  authType: z.enum(['PASSWORD', 'OAUTH2']).default('PASSWORD'),
  smtpHost: z.string().min(1),
  smtpPort: z.number().int().min(1).max(65535).default(587),
  smtpSecure: z.boolean().default(false),
  smtpUser: z.string().min(1),
  smtpPass: z.string().optional(),
  imapHost: z.string().min(1),
  imapPort: z.number().int().min(1).max(65535).default(993),
  imapSecure: z.boolean().default(true),
  imapUser: z.string().min(1),
  imapPass: z.string().optional(),
  oauthAccessToken: z.string().optional(),
  oauthRefreshToken: z.string().optional(),
  oauthTokenExpiresAt: z.string().datetime().optional(),
  dailySendLimit: z.number().int().min(1).max(1000).default(30),
  warmupEnabled: z.boolean().default(false),
  warmupStartVolume: z.number().int().min(1).max(100).default(2),
  warmupDailyIncrement: z.number().int().min(1).max(50).default(2),
  warmupMaxCap: z.number().int().min(1).max(200).default(40),
  warmupTargetReplyRate: z.number().min(0).max(1).default(0.35),
});

function sanitizeMailbox<T extends Record<string, unknown>>(mailbox: T) {
  const {
    smtpPassEncrypted: _sp,
    imapPassEncrypted: _ip,
    oauthAccessTokenEncrypted: _oa,
    oauthRefreshTokenEncrypted: _or,
    ...safe
  } = mailbox;
  return safe;
}

export function buildApiServer(options: ApiServerOptions = {}): FastifyInstance {
  const app = Fastify({
    logger: options.enableLogger ?? true,
  });

  const dnsChecker = options.dnsChecker ?? new DnsHealthChecker();
  const mailManager =
    options.mailManager ??
    new MailConnectionManager({
      onTokenRefreshed: async (mailboxId, tokens) => {
        await prisma.mailbox.update({
          where: { id: mailboxId },
          data: {
            oauthAccessTokenEncrypted: tokens.oauthAccessTokenEncrypted,
            ...(tokens.oauthRefreshTokenEncrypted
              ? { oauthRefreshTokenEncrypted: tokens.oauthRefreshTokenEncrypted }
              : {}),
            oauthTokenExpiresAt: tokens.oauthTokenExpiresAt,
          },
        });
      },
    });

  app.register(cors, {
    origin: process.env.CORS_ORIGIN ?? '*',
  });

  app.get('/health', async () => ({
    status: 'ok',
    service: 'mailforge-api',
    timestamp: new Date().toISOString(),
  }));

  app.post('/api/domains/check', async (request, reply) => {
    const parsed = domainCheckSchema.safeParse(request.body);
    if (!parsed.success) {
      return reply.status(400).send({
        error: 'Validation failed',
        details: parsed.error.flatten(),
      });
    }

    const report = await dnsChecker.checkDomain(parsed.data.domain, {
      sendingIp: parsed.data.sendingIp,
      dkimSelectors: parsed.data.dkimSelectors,
    });
    return reply.status(200).send(report);
  });

  app.get('/api/mailboxes', async (request) => {
    const query = request.query as { userId?: string };
    const mailboxes = await prisma.mailbox.findMany({
      where: query.userId ? { userId: query.userId } : undefined,
      orderBy: { createdAt: 'desc' },
    });
    return mailboxes.map((m) => sanitizeMailbox(m));
  });

  app.post('/api/mailboxes', async (request, reply) => {
    const parsed = createMailboxSchema.safeParse(request.body);
    if (!parsed.success) {
      return reply.status(400).send({
        error: 'Validation failed',
        details: parsed.error.flatten(),
      });
    }

    const data = parsed.data;
    const domain = data.email.split('@')[1].toLowerCase();

    const mailbox = await prisma.mailbox.create({
      data: {
        userId: data.userId,
        email: data.email.toLowerCase(),
        displayName: data.displayName,
        domain,
        provider: data.provider,
        authType: data.authType,
        smtpHost: data.smtpHost,
        smtpPort: data.smtpPort,
        smtpSecure: data.smtpSecure,
        smtpUser: data.smtpUser,
        smtpPassEncrypted: encryptNullable(data.smtpPass),
        imapHost: data.imapHost,
        imapPort: data.imapPort,
        imapSecure: data.imapSecure,
        imapUser: data.imapUser,
        imapPassEncrypted: encryptNullable(data.imapPass),
        oauthAccessTokenEncrypted: data.oauthAccessToken
          ? encryptSecret(data.oauthAccessToken)
          : null,
        oauthRefreshTokenEncrypted: data.oauthRefreshToken
          ? encryptSecret(data.oauthRefreshToken)
          : null,
        oauthTokenExpiresAt: data.oauthTokenExpiresAt
          ? new Date(data.oauthTokenExpiresAt)
          : null,
        dailySendLimit: data.dailySendLimit,
        warmupEnabled: data.warmupEnabled,
        warmupStartVolume: data.warmupStartVolume,
        warmupDailyIncrement: data.warmupDailyIncrement,
        warmupMaxCap: data.warmupMaxCap,
        warmupTargetReplyRate: data.warmupTargetReplyRate,
        warmupCurrentLimit: data.warmupStartVolume,
      },
    });

    return reply.status(201).send(sanitizeMailbox(mailbox));
  });

  app.post('/api/mailboxes/:id/verify', async (request, reply) => {
    const { id } = request.params as { id: string };
    const mailbox = await prisma.mailbox.findUnique({ where: { id } });
    if (!mailbox) {
      return reply.status(404).send({ error: 'Mailbox not found' });
    }

    const [smtp, imap] = await Promise.all([
      mailManager.verifySmtp(mailbox),
      mailManager.verifyImap(mailbox),
    ]);

    return reply.status(200).send({ mailboxId: id, smtp, imap });
  });

  app.post('/api/mailboxes/:id/dns-health', async (request, reply) => {
    const { id } = request.params as { id: string };
    const mailbox = await prisma.mailbox.findUnique({ where: { id } });
    if (!mailbox) {
      return reply.status(404).send({ error: 'Mailbox not found' });
    }

    const report = await dnsChecker.checkDomain(mailbox.domain);

    const savedCheck = await prisma.dnsCheck.create({
      data: {
        mailboxId: mailbox.id,
        domain: mailbox.domain,
        mxValid: report.mx.valid,
        mxRecords: report.mx.records,
        spfValid: report.spf.valid,
        spfRecord: report.spf.record,
        spfLookupCount: report.spf.lookupCount,
        spfWithinLimit: report.spf.withinLimit,
        dkimValid: report.dkim.valid,
        dkimSelector: report.dkim.selector,
        dkimRecord: report.dkim.record,
        dmarcValid: report.dmarc.valid,
        dmarcPolicy: report.dmarc.policy,
        dmarcRua: report.dmarc.rua,
        dmarcRecord: report.dmarc.record,
        rblClean: report.rbl.clean,
        rblListings: report.rbl.listings as unknown as object,
        score: report.score,
        fixInstructions: report.fixInstructions as unknown as object,
      },
    });

    await prisma.mailbox.update({
      where: { id: mailbox.id },
      data: {
        dnsHealthScore: report.score,
        lastDnsCheckAt: new Date(),
      },
    });

    return reply.status(200).send({ report, checkId: savedCheck.id });
  });

  app.get('/api/mailboxes/:id/warmup-analytics', async (request, reply) => {
    const { id } = request.params as { id: string };
    const mailbox = await prisma.mailbox.findUnique({ where: { id } });
    if (!mailbox) {
      return reply.status(404).send({ error: 'Mailbox not found' });
    }

    const thirtyDaysAgo = new Date(Date.now() - 30 * 86_400_000);
    const logs = await prisma.warmupLog.findMany({
      where: {
        senderMailboxId: id,
        sentAt: { gte: thirtyDaysAgo },
      },
      orderBy: { sentAt: 'desc' },
    });

    return reply.status(200).send({
      mailboxId: id,
      warmupEnabled: mailbox.warmupEnabled,
      warmupCurrentLimit: mailbox.warmupCurrentLimit,
      warmupSentToday: mailbox.warmupSentToday,
      warmupMaxCap: mailbox.warmupMaxCap,
      windows: {
        last7Days: computeWarmupAnalytics(logs, 7),
        last14Days: computeWarmupAnalytics(logs, 14),
        last30Days: computeWarmupAnalytics(logs, 30),
      },
      recentLogs: logs.slice(0, 25),
    });
  });

  app.post('/api/mailboxes/:id/warmup/toggle', async (request, reply) => {
    const { id } = request.params as { id: string };
    const bodySchema = z.object({
      warmupEnabled: z.boolean(),
      warmupStartVolume: z.number().int().min(1).max(100).optional(),
      warmupDailyIncrement: z.number().int().min(1).max(50).optional(),
      warmupMaxCap: z.number().int().min(1).max(200).optional(),
      warmupTargetReplyRate: z.number().min(0).max(1).optional(),
    });
    const parsed = bodySchema.safeParse(request.body);
    if (!parsed.success) {
      return reply.status(400).send({ error: 'Validation failed', details: parsed.error.flatten() });
    }

    const updated = await prisma.mailbox.update({
      where: { id },
      data: parsed.data,
    });
    return reply.status(200).send(sanitizeMailbox(updated));
  });

  return app;
}
