import Fastify, { type FastifyInstance, type FastifyRequest, type FastifyReply } from 'fastify';
import cors from '@fastify/cors';
import { z } from 'zod';
import { Queue } from 'bullmq';
import { Redis } from 'ioredis';
import { prisma } from '@mailforge/database';
import {
  DnsHealthChecker,
  MailConnectionManager,
  computeNextJitteredSendTime,
  computeWarmupAnalytics,
  encryptNullable,
  encryptSecret,
  hashPassword,
  hashRenderedContent,
  lintEmailCopy,
  parseCsvLeads,
  renderTemplate,
  signJwt,
  validateExternalMailHost,
  validateLeadBatch,
  verifyJwt,
  verifyPassword,
  verifyUnsubscribeToken,
} from '@mailforge/shared';

export interface ApiServerOptions {
  enableLogger?: boolean;
  jwtSecret?: string;
  dnsChecker?: DnsHealthChecker;
  mailManager?: MailConnectionManager;
  validateHost?: (host: string) => Promise<void>;
}

declare module 'fastify' {
  interface FastifyRequest {
    authUser?: { id: string; email: string };
  }
}

const domainCheckSchema = z.object({
  domain: z.string().trim().min(3).max(255),
  sendingIp: z.string().ip().optional(),
  dkimSelectors: z.array(z.string().min(1)).optional(),
});

const createMailboxSchema = z.object({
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

  const jwtSecret = options.jwtSecret ?? process.env.JWT_SECRET;
  const dnsChecker = options.dnsChecker ?? new DnsHealthChecker();
  const validateHost = options.validateHost ?? validateExternalMailHost;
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

  let sharedRedis: Redis | null = null;
  let sharedCampaignQueue: Queue | null = null;

  function getCampaignQueue(): Queue {
    if (!sharedCampaignQueue) {
      sharedRedis = new Redis(process.env.REDIS_URL ?? 'redis://localhost:6379', {
        maxRetriesPerRequest: null,
      });
      sharedCampaignQueue = new Queue('campaign-send', { connection: sharedRedis });
    }
    return sharedCampaignQueue;
  }

  app.addHook('onClose', async () => {
    if (sharedCampaignQueue) await sharedCampaignQueue.close().catch(() => {});
    if (sharedRedis) await sharedRedis.quit().catch(() => {});
  });

  app.register(cors, {
    origin: process.env.CORS_ORIGIN ?? 'http://localhost:3000',
  });

  async function requireAuth(request: FastifyRequest, reply: FastifyReply) {
    const authHeader = request.headers.authorization;
    if (!authHeader || !authHeader.startsWith('Bearer ')) {
      return reply.status(401).send({ error: 'Unauthorized: Missing Bearer token' });
    }
    const token = authHeader.slice('Bearer '.length).trim();
    try {
      const payload = verifyJwt(token, jwtSecret);
      request.authUser = { id: payload.sub, email: payload.email };
    } catch {
      return reply.status(401).send({ error: 'Unauthorized: Invalid or expired token' });
    }
  }

  // =========================================================================
  // Health & Public Unsubscribe (HMAC-Signed, RFC 8058)
  // =========================================================================

  app.get('/health', async () => ({
    status: 'ok',
    service: 'mailforge-api',
    timestamp: new Date().toISOString(),
  }));

  async function handleUnsubscribe(
    emailRaw: string | undefined,
    campaignId: string | undefined,
    sig: string | undefined,
    reply: FastifyReply,
  ) {
    const email = emailRaw?.trim().toLowerCase();
    if (!email || !campaignId || !sig) {
      return reply.status(400).send({ error: 'Missing email, campaignId, or sig' });
    }
    if (!verifyUnsubscribeToken(email, campaignId, sig, jwtSecret)) {
      return reply.status(403).send({ error: 'Invalid unsubscribe signature' });
    }

    const campaign = await prisma.campaign.findUnique({
      where: { id: campaignId },
      select: { userId: true },
    });

    await prisma.lead.updateMany({
      where: { campaignId, email },
      data: { status: 'UNSUBSCRIBED', sentiment: 'UNSUBSCRIBE', nextSendAt: null },
    });

    if (campaign) {
      const domain = email.split('@')[1] ?? '';
      await prisma.suppressionList.upsert({
        where: { userId_email: { userId: campaign.userId, email } },
        update: { reason: 'UNSUBSCRIBE' },
        create: {
          userId: campaign.userId,
          email,
          domain,
          reason: 'UNSUBSCRIBE',
          source: 'ONE_CLICK_UNSUBSCRIBE',
        },
      });
    }

    return reply.status(200).send({ unsubscribed: true, email });
  }

  app.get('/api/unsubscribe', async (request, reply) => {
    const q = request.query as { email?: string; campaignId?: string; sig?: string };
    return handleUnsubscribe(q.email, q.campaignId, q.sig, reply);
  });

  app.post('/api/unsubscribe', async (request, reply) => {
    const q = request.query as { email?: string; campaignId?: string; sig?: string };
    return handleUnsubscribe(q.email, q.campaignId, q.sig, reply);
  });

  // =========================================================================
  // Auth (Register / Login)
  // =========================================================================

  app.post('/api/auth/register', async (request, reply) => {
    const schema = z.object({
      email: z.string().email(),
      password: z.string().min(8).max(128),
      name: z.string().min(1).max(100).optional(),
    });
    const parsed = schema.safeParse(request.body);
    if (!parsed.success) {
      return reply.status(400).send({ error: 'Validation failed', details: parsed.error.flatten() });
    }

    const email = parsed.data.email.toLowerCase();
    const existing = await prisma.user.findUnique({ where: { email } });
    if (existing) {
      return reply.status(409).send({ error: 'Email already registered' });
    }

    const user = await prisma.user.create({
      data: {
        email,
        passwordHash: hashPassword(parsed.data.password),
        name: parsed.data.name,
      },
    });

    const token = signJwt({ sub: user.id, email: user.email }, jwtSecret);
    return reply.status(201).send({
      token,
      user: { id: user.id, email: user.email, name: user.name },
    });
  });

  app.post('/api/auth/login', async (request, reply) => {
    const schema = z.object({
      email: z.string().email(),
      password: z.string().min(1),
    });
    const parsed = schema.safeParse(request.body);
    if (!parsed.success) {
      return reply.status(400).send({ error: 'Validation failed' });
    }

    const email = parsed.data.email.toLowerCase();
    const user = await prisma.user.findUnique({ where: { email } });
    if (!user || !verifyPassword(parsed.data.password, user.passwordHash)) {
      return reply.status(401).send({ error: 'Invalid credentials' });
    }

    const token = signJwt({ sub: user.id, email: user.email }, jwtSecret);
    return reply.status(200).send({
      token,
      user: { id: user.id, email: user.email, name: user.name },
    });
  });

  // =========================================================================
  // Protected Routes (JWT Required)
  // =========================================================================

  app.post('/api/domains/check', { preHandler: requireAuth }, async (request, reply) => {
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

  app.get('/api/mailboxes', { preHandler: requireAuth }, async (request) => {
    const userId = request.authUser!.id;
    const mailboxes = await prisma.mailbox.findMany({
      where: { userId },
      orderBy: { createdAt: 'desc' },
    });
    return mailboxes.map((m) => sanitizeMailbox(m));
  });

  app.post('/api/mailboxes', { preHandler: requireAuth }, async (request, reply) => {
    const parsed = createMailboxSchema.safeParse(request.body);
    if (!parsed.success) {
      return reply.status(400).send({
        error: 'Validation failed',
        details: parsed.error.flatten(),
      });
    }

    const data = parsed.data;
    try {
      await Promise.all([
        validateHost(data.smtpHost),
        validateHost(data.imapHost),
      ]);
    } catch (err) {
      return reply.status(400).send({
        error: err instanceof Error ? err.message : 'Invalid mail host',
      });
    }

    const userId = request.authUser!.id;
    const domain = data.email.split('@')[1].toLowerCase();

    const mailbox = await prisma.mailbox.create({
      data: {
        userId,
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

  app.post('/api/mailboxes/:id/verify', { preHandler: requireAuth }, async (request, reply) => {
    const { id } = request.params as { id: string };
    const userId = request.authUser!.id;
    const mailbox = await prisma.mailbox.findFirst({ where: { id, userId } });
    if (!mailbox) {
      return reply.status(404).send({ error: 'Mailbox not found' });
    }

    try {
      await Promise.all([
        validateHost(mailbox.smtpHost),
        validateHost(mailbox.imapHost),
      ]);
    } catch (err) {
      return reply.status(400).send({
        error: err instanceof Error ? err.message : 'Blocked mail host',
      });
    }

    const [smtp, imap] = await Promise.all([
      mailManager.verifySmtp(mailbox),
      mailManager.verifyImap(mailbox),
    ]);

    return reply.status(200).send({ mailboxId: id, smtp, imap });
  });

  app.post('/api/mailboxes/:id/dns-health', { preHandler: requireAuth }, async (request, reply) => {
    const { id } = request.params as { id: string };
    const userId = request.authUser!.id;
    const mailbox = await prisma.mailbox.findFirst({ where: { id, userId } });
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

  app.get('/api/mailboxes/:id/warmup-analytics', { preHandler: requireAuth }, async (request, reply) => {
    const { id } = request.params as { id: string };
    const userId = request.authUser!.id;
    const mailbox = await prisma.mailbox.findFirst({ where: { id, userId } });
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

  app.post('/api/mailboxes/:id/warmup/toggle', { preHandler: requireAuth }, async (request, reply) => {
    const { id } = request.params as { id: string };
    const userId = request.authUser!.id;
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

    const existing = await prisma.mailbox.findFirst({ where: { id, userId } });
    if (!existing) {
      return reply.status(404).send({ error: 'Mailbox not found' });
    }

    const updated = await prisma.mailbox.update({
      where: { id },
      data: parsed.data,
    });
    return reply.status(200).send(sanitizeMailbox(updated));
  });

  // =========================================================================
  // Campaigns, Spintax Linter & Lead Hygiene
  // =========================================================================

  app.post('/api/campaigns/lint', { preHandler: requireAuth }, async (request, reply) => {
    const schema = z.object({
      subject: z.string(),
      body: z.string(),
      hasUnsubscribeHeader: z.boolean().default(true),
      plainTextOnly: z.boolean().default(true),
      sampleVariables: z.record(z.string()).optional(),
    });
    const parsed = schema.safeParse(request.body);
    if (!parsed.success) {
      return reply.status(400).send({ error: 'Validation failed', details: parsed.error.flatten() });
    }

    const { subject, body, hasUnsubscribeHeader, plainTextOnly, sampleVariables } = parsed.data;
    const vars = sampleVariables ?? { firstName: 'Alex', company: 'Acme Corp' };
    const previewSubject = renderTemplate(subject, vars);
    const previewBody = renderTemplate(body, vars);
    const contentHash = hashRenderedContent(previewSubject, previewBody);
    const lint = lintEmailCopy({
      subject: previewSubject,
      body: previewBody,
      hasUnsubscribeHeader,
      plainTextOnly,
    });

    return reply.status(200).send({
      lint,
      preview: { subject: previewSubject, body: previewBody, contentHash },
    });
  });

  app.get('/api/campaigns', { preHandler: requireAuth }, async (request) => {
    const userId = request.authUser!.id;
    return prisma.campaign.findMany({
      where: { userId },
      include: {
        steps: { orderBy: { stepOrder: 'asc' } },
        campaignMailboxes: { include: { mailbox: { select: { id: true, email: true, status: true } } } },
        _count: { select: { leads: true } },
      },
      orderBy: { createdAt: 'desc' },
    });
  });

  app.post('/api/campaigns', { preHandler: requireAuth }, async (request, reply) => {
    const userId = request.authUser!.id;
    const schema = z.object({
      name: z.string().min(1),
      plainTextOnly: z.boolean().default(true),
      stopOnReply: z.boolean().default(true),
      sendingWindowStart: z.string().default('08:30'),
      sendingWindowEnd: z.string().default('16:30'),
      sendingDays: z.array(z.number().int().min(0).max(6)).default([1, 2, 3, 4, 5]),
      timezone: z.string().default('UTC'),
      minJitterSeconds: z.number().int().min(30).default(180),
      maxJitterSeconds: z.number().int().min(60).default(540),
      dailyLimit: z.number().int().min(1).default(100),
      mailboxIds: z.array(z.string()).min(1),
      steps: z
        .array(
          z.object({
            stepOrder: z.number().int().min(1),
            delayDays: z.number().int().min(0).default(0),
            subjectTemplate: z.string().min(1),
            bodyTemplate: z.string().min(1),
            isReplyThread: z.boolean().default(false),
          }),
        )
        .min(1),
    });

    const parsed = schema.safeParse(request.body);
    if (!parsed.success) {
      return reply.status(400).send({ error: 'Validation failed', details: parsed.error.flatten() });
    }

    const d = parsed.data;
    const ownedMailboxes = await prisma.mailbox.count({
      where: { id: { in: d.mailboxIds }, userId },
    });
    if (ownedMailboxes !== d.mailboxIds.length) {
      return reply.status(403).send({ error: 'One or more mailboxes do not belong to your account' });
    }

    const campaign = await prisma.campaign.create({
      data: {
        userId,
        name: d.name,
        plainTextOnly: d.plainTextOnly,
        stopOnReply: d.stopOnReply,
        sendingWindowStart: d.sendingWindowStart,
        sendingWindowEnd: d.sendingWindowEnd,
        sendingDays: d.sendingDays,
        timezone: d.timezone,
        minJitterSeconds: d.minJitterSeconds,
        maxJitterSeconds: d.maxJitterSeconds,
        dailyLimit: d.dailyLimit,
        campaignMailboxes: {
          create: d.mailboxIds.map((mailboxId) => ({ mailboxId })),
        },
        steps: {
          create: d.steps,
        },
      },
      include: { steps: true, campaignMailboxes: true },
    });

    return reply.status(201).send(campaign);
  });

  app.post('/api/campaigns/:id/leads/import', { preHandler: requireAuth }, async (request, reply) => {
    const { id } = request.params as { id: string };
    const userId = request.authUser!.id;
    const schema = z.object({
      csvText: z.string().min(1),
      mapping: z.record(z.string()).default({
        email: 'email',
        firstName: 'first_name',
        lastName: 'last_name',
        company: 'company',
      }),
      skipRoleBased: z.boolean().default(true),
      verifyMx: z.boolean().default(true),
    });

    const parsed = schema.safeParse(request.body);
    if (!parsed.success) {
      return reply.status(400).send({ error: 'Validation failed', details: parsed.error.flatten() });
    }

    const campaign = await prisma.campaign.findFirst({ where: { id, userId } });
    if (!campaign) {
      return reply.status(404).send({ error: 'Campaign not found' });
    }

    const rawRows = parseCsvLeads(parsed.data.csvText, {
      email: parsed.data.mapping.email ?? 'email',
      ...parsed.data.mapping,
    });

    const candidateEmails = [...new Set(rawRows.map((r) => r.email.trim().toLowerCase()).filter(Boolean))];
    const suppressed = candidateEmails.length > 0
      ? await prisma.suppressionList.findMany({
          where: {
            OR: [{ userId }, { userId: null }],
            email: { in: candidateEmails },
          },
          select: { email: true },
        })
      : [];
    const suppressionSet = new Set(suppressed.map((s) => s.email.toLowerCase()));

    const { valid, rejected } = await validateLeadBatch(rawRows, suppressionSet, {
      skipRoleBased: parsed.data.skipRoleBased,
      verifyMx: parsed.data.verifyMx,
    });

    let inserted = 0;
    for (const row of valid) {
      await prisma.lead.upsert({
        where: { campaignId_email: { campaignId: id, email: row.email } },
        update: {
          firstName: row.firstName,
          lastName: row.lastName,
          company: row.company,
          timezone: row.timezone,
          customFields: row.customFields,
        },
        create: {
          campaignId: id,
          email: row.email,
          firstName: row.firstName,
          lastName: row.lastName,
          company: row.company,
          timezone: row.timezone,
          customFields: row.customFields,
        },
      });
      inserted += 1;
    }

    return reply.status(200).send({
      totalParsed: rawRows.length,
      inserted,
      rejectedCount: rejected.length,
      rejected,
    });
  });

  app.post('/api/campaigns/:id/launch', { preHandler: requireAuth }, async (request, reply) => {
    const { id } = request.params as { id: string };
    const userId = request.authUser!.id;
    const campaign = await prisma.campaign.findFirst({
      where: { id, userId },
      include: {
        leads: { where: { status: 'PENDING' } },
        steps: { orderBy: { stepOrder: 'asc' } },
      },
    });
    if (!campaign) {
      return reply.status(404).send({ error: 'Campaign not found' });
    }
    if (campaign.steps.length === 0) {
      return reply.status(400).send({ error: 'Campaign has no sequence steps' });
    }

    await prisma.campaign.update({
      where: { id },
      data: { status: 'ACTIVE' },
    });

    const queue = getCampaignQueue();
    let cursorDate = new Date();
    let enqueued = 0;
    const firstStepOrder = campaign.steps[0].stepOrder;

    for (const lead of campaign.leads) {
      const sendAt = computeNextJitteredSendTime(cursorDate, {
        sendingDays: campaign.sendingDays,
        sendingWindowStart: campaign.sendingWindowStart,
        sendingWindowEnd: campaign.sendingWindowEnd,
        timezone: lead.timezone ?? campaign.timezone,
        minJitterSeconds: campaign.minJitterSeconds,
        maxJitterSeconds: campaign.maxJitterSeconds,
      });

      await queue.add(
        'campaign-send',
        { campaignId: id, leadId: lead.id, stepOrder: firstStepOrder },
        {
          delay: Math.max(0, sendAt.getTime() - Date.now()),
          jobId: `campaign_${id}_lead_${lead.id}_step_${firstStepOrder}`,
        },
      );
      cursorDate = sendAt;
      enqueued += 1;
    }

    return reply.status(200).send({ campaignId: id, status: 'ACTIVE', enqueued });
  });

  // =========================================================================
  // Unified Inbox (Unibox)
  // =========================================================================

  app.get('/api/unibox/threads', { preHandler: requireAuth }, async (request, reply) => {
    const userId = request.authUser!.id;
    const querySchema = z.object({
      sentiment: z
        .enum(['INTERESTED', 'NOT_INTERESTED', 'OUT_OF_OFFICE', 'UNSUBSCRIBE', 'NEUTRAL'])
        .optional(),
    });
    const parsed = querySchema.safeParse(request.query);
    if (!parsed.success) {
      return reply.status(400).send({ error: 'Invalid sentiment filter' });
    }

    const leads = await prisma.lead.findMany({
      where: {
        campaign: { userId },
        status: { in: ['REPLIED', 'UNSUBSCRIBED', 'BOUNCED'] },
        ...(parsed.data.sentiment ? { sentiment: parsed.data.sentiment } : {}),
      },
      include: {
        campaign: { select: { id: true, name: true } },
        emailLogs: { orderBy: { createdAt: 'asc' } },
      },
      orderBy: { updatedAt: 'desc' },
      take: 100,
    });
    return reply.status(200).send(leads);
  });

  app.post('/api/unibox/threads/:leadId/reply', { preHandler: requireAuth }, async (request, reply) => {
    const { leadId } = request.params as { leadId: string };
    const userId = request.authUser!.id;
    const schema = z.object({
      mailboxId: z.string().min(1),
      subject: z.string().min(1),
      bodyText: z.string().min(1),
    });
    const parsed = schema.safeParse(request.body);
    if (!parsed.success) {
      return reply.status(400).send({ error: 'Validation failed', details: parsed.error.flatten() });
    }

    const [lead, mailbox] = await Promise.all([
      prisma.lead.findFirst({
        where: { id: leadId, campaign: { userId } },
        include: { emailLogs: { orderBy: { createdAt: 'desc' }, take: 1 } },
      }),
      prisma.mailbox.findFirst({ where: { id: parsed.data.mailboxId, userId } }),
    ]);

    if (!lead || !mailbox) {
      return reply.status(404).send({ error: 'Lead or Mailbox not found' });
    }

    const lastMessageId = lead.emailLogs[0]?.messageId ?? undefined;
    const info = await mailManager.sendMail(mailbox, {
      to: lead.email,
      subject: /^re:/i.test(parsed.data.subject)
        ? parsed.data.subject
        : `Re: ${parsed.data.subject}`,
      text: parsed.data.bodyText,
      inReplyTo: lastMessageId,
      references: lastMessageId,
    });

    const log = await prisma.emailLog.create({
      data: {
        campaignId: lead.campaignId,
        leadId: lead.id,
        mailboxId: mailbox.id,
        messageId: info.messageId,
        inReplyTo: lastMessageId,
        references: lastMessageId,
        direction: 'OUTBOUND',
        subject: parsed.data.subject,
        bodyText: parsed.data.bodyText,
        status: 'SENT',
        sentAt: new Date(),
      },
    });

    return reply.status(201).send(log);
  });

  app.patch('/api/unibox/leads/:leadId/sentiment', { preHandler: requireAuth }, async (request, reply) => {
    const { leadId } = request.params as { leadId: string };
    const userId = request.authUser!.id;
    const schema = z.object({
      sentiment: z.enum([
        'INTERESTED',
        'NOT_INTERESTED',
        'OUT_OF_OFFICE',
        'UNSUBSCRIBE',
        'NEUTRAL',
      ]),
    });
    const parsed = schema.safeParse(request.body);
    if (!parsed.success) {
      return reply.status(400).send({ error: 'Validation failed', details: parsed.error.flatten() });
    }

    const existing = await prisma.lead.findFirst({
      where: { id: leadId, campaign: { userId } },
    });
    if (!existing) {
      return reply.status(404).send({ error: 'Lead not found' });
    }

    const updated = await prisma.lead.update({
      where: { id: leadId },
      data: { sentiment: parsed.data.sentiment },
    });
    return reply.status(200).send(updated);
  });

  return app;
}
