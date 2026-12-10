import Fastify, { type FastifyInstance } from 'fastify';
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
  hashRenderedContent,
  lintEmailCopy,
  parseCsvLeads,
  renderTemplate,
  validateLeadBatch,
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

  // =========================================================================
  // Campaigns, Spintax Linter & Lead Hygiene
  // =========================================================================

  app.post('/api/campaigns/lint', async (request, reply) => {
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

  app.get('/api/campaigns', async (request) => {
    const query = request.query as { userId?: string };
    return prisma.campaign.findMany({
      where: query.userId ? { userId: query.userId } : undefined,
      include: {
        steps: { orderBy: { stepOrder: 'asc' } },
        campaignMailboxes: { include: { mailbox: { select: { id: true, email: true, status: true } } } },
        _count: { select: { leads: true } },
      },
      orderBy: { createdAt: 'desc' },
    });
  });

  app.post('/api/campaigns', async (request, reply) => {
    const schema = z.object({
      userId: z.string().min(1),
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
    const campaign = await prisma.campaign.create({
      data: {
        userId: d.userId,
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

  app.post('/api/campaigns/:id/leads/import', async (request, reply) => {
    const { id } = request.params as { id: string };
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

    const campaign = await prisma.campaign.findUnique({ where: { id } });
    if (!campaign) {
      return reply.status(404).send({ error: 'Campaign not found' });
    }

    const rawRows = parseCsvLeads(parsed.data.csvText, {
      email: parsed.data.mapping.email ?? 'email',
      ...parsed.data.mapping,
    });

    const suppressed = await prisma.suppressionList.findMany({
      select: { email: true },
    });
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

  app.post('/api/campaigns/:id/launch', async (request, reply) => {
    const { id } = request.params as { id: string };
    const campaign = await prisma.campaign.findUnique({
      where: { id },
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

    const redis = new Redis(process.env.REDIS_URL ?? 'redis://localhost:6379', {
      maxRetriesPerRequest: null,
    });
    const queue = new Queue('campaign-send', { connection: redis });

    try {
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
    } finally {
      await queue.close();
      await redis.quit();
    }
  });

  // =========================================================================
  // Unified Inbox (Unibox)
  // =========================================================================

  app.get('/api/unibox/threads', async (request) => {
    const query = request.query as { sentiment?: string };
    const leads = await prisma.lead.findMany({
      where: {
        status: { in: ['REPLIED', 'UNSUBSCRIBED', 'BOUNCED'] },
        ...(query.sentiment ? { sentiment: query.sentiment as never } : {}),
      },
      include: {
        campaign: { select: { id: true, name: true } },
        emailLogs: { orderBy: { createdAt: 'asc' } },
      },
      orderBy: { updatedAt: 'desc' },
      take: 100,
    });
    return leads;
  });

  app.post('/api/unibox/threads/:leadId/reply', async (request, reply) => {
    const { leadId } = request.params as { leadId: string };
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
      prisma.lead.findUnique({
        where: { id: leadId },
        include: { emailLogs: { orderBy: { createdAt: 'desc' }, take: 1 } },
      }),
      prisma.mailbox.findUnique({ where: { id: parsed.data.mailboxId } }),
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

  app.patch('/api/unibox/leads/:leadId/sentiment', async (request, reply) => {
    const { leadId } = request.params as { leadId: string };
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

    const updated = await prisma.lead.update({
      where: { id: leadId },
      data: { sentiment: parsed.data.sentiment },
    });
    return reply.status(200).send(updated);
  });

  return app;
}
