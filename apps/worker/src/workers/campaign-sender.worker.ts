import type { Queue } from 'bullmq';
import { prisma } from '@mailforge/database';
import {
  type MailConnectionManager,
  computeNextJitteredSendTime,
  renderTemplate,
  selectNextMailbox,
  signUnsubscribeToken,
} from '@mailforge/shared';
import { createWorkerMailManager } from '../mail-manager.js';

export interface CampaignSendJobData {
  campaignId: string;
  leadId: string;
  stepOrder: number;
}

const mailboxRotationCursor = new Map<string, number>();

export async function processCampaignSendJob(
  data: CampaignSendJobData,
  options: {
    mailManager?: MailConnectionManager;
    campaignQueue?: Pick<Queue<CampaignSendJobData>, 'add'>;
  } = {},
) {
  const mailManager = options.mailManager ?? createWorkerMailManager();

  const [campaign, lead] = await Promise.all([
    prisma.campaign.findUnique({
      where: { id: data.campaignId },
      include: {
        steps: { orderBy: { stepOrder: 'asc' } },
        campaignMailboxes: { include: { mailbox: true } },
      },
    }),
    prisma.lead.findUnique({ where: { id: data.leadId } }),
  ]);

  if (!campaign || campaign.status !== 'ACTIVE' || !lead) {
    return { skipped: true, reason: 'CAMPAIGN_OR_LEAD_INACTIVE' };
  }

  if (lead.status !== 'PENDING' && lead.status !== 'IN_PROGRESS') {
    return { skipped: true, reason: `LEAD_STATUS_${lead.status}` };
  }

  const suppressed = await prisma.suppressionList.findFirst({
    where: {
      OR: [{ userId: campaign.userId }, { userId: null }],
      email: lead.email.toLowerCase(),
    },
  });
  if (suppressed) {
    await prisma.lead.update({
      where: { id: lead.id },
      data: { status: 'UNSUBSCRIBED' },
    });
    return { skipped: true, reason: 'SUPPRESSED' };
  }

  const step = campaign.steps.find((s) => s.stepOrder === data.stepOrder);
  if (!step) {
    await prisma.lead.update({
      where: { id: lead.id },
      data: { status: 'COMPLETED' },
    });
    return { skipped: true, reason: 'NO_MORE_STEPS' };
  }

  // Enforce Campaign.dailyLimit
  const startOfDayUtc = new Date();
  startOfDayUtc.setUTCHours(0, 0, 0, 0);
  const campaignSentToday = await prisma.emailLog.count({
    where: {
      campaignId: campaign.id,
      direction: 'OUTBOUND',
      status: 'SENT',
      sentAt: { gte: startOfDayUtc },
    },
  });

  if (campaignSentToday >= campaign.dailyLimit) {
    if (options.campaignQueue) {
      await options.campaignQueue.add('campaign-send', data, {
        delay: 3_600_000,
        jobId: `campaign_${campaign.id}_lead_${lead.id}_step_${step.stepOrder}_retry`,
      });
    }
    return { deferred: true, reason: 'CAMPAIGN_DAILY_LIMIT' };
  }

  const pool = campaign.campaignMailboxes.map((cm) => cm.mailbox);
  const cursor = mailboxRotationCursor.get(campaign.id) ?? 0;
  let picked = selectNextMailbox(pool, cursor);
  let reservedMailbox: (typeof pool)[number] | null = null;

  // Atomically reserve dailySendLimit slot in PostgreSQL across concurrent workers
  while (picked) {
    const affected = await prisma.$executeRaw`
      UPDATE "Mailbox"
      SET "sentTodayCount" = "sentTodayCount" + 1
      WHERE "id" = ${picked.mailbox.id}
        AND "status" = 'ACTIVE'
        AND "sentTodayCount" < "dailySendLimit"
    `;
    if (affected > 0) {
      reservedMailbox = picked.mailbox;
      mailboxRotationCursor.set(campaign.id, picked.nextCursor);
      break;
    }
    const remainingPool = pool.filter((m) => m.id !== picked!.mailbox.id);
    if (remainingPool.length === 0) break;
    picked = selectNextMailbox(remainingPool, 0);
  }

  if (!reservedMailbox) {
    if (options.campaignQueue) {
      await options.campaignQueue.add('campaign-send', data, {
        delay: 1_800_000,
        jobId: `campaign_${campaign.id}_lead_${lead.id}_step_${step.stepOrder}_retry`,
      });
    }
    return { deferred: true, reason: 'NO_AVAILABLE_MAILBOX' };
  }

  const mailbox = reservedMailbox;

  const customVars =
    lead.customFields && typeof lead.customFields === 'object'
      ? (lead.customFields as Record<string, string>)
      : {};

  const vars: Record<string, string | undefined> = {
    firstName: lead.firstName ?? '',
    lastName: lead.lastName ?? '',
    company: lead.company ?? '',
    email: lead.email,
    ...customVars,
  };

  const subject = renderTemplate(step.subjectTemplate, vars);
  const bodyText = renderTemplate(step.bodyTemplate, vars);

  let inReplyTo: string | undefined;
  let references: string | undefined;
  if (step.isReplyThread) {
    const previousLog = await prisma.emailLog.findFirst({
      where: { leadId: lead.id, direction: 'OUTBOUND', status: 'SENT' },
      orderBy: { sentAt: 'desc' },
    });
    if (previousLog?.messageId) {
      inReplyTo = previousLog.messageId;
      references = previousLog.messageId;
    }
  }

  const apiPublicUrl =
    process.env.API_PUBLIC_URL ??
    process.env.NEXT_PUBLIC_API_URL ??
    'http://localhost:4000';
  const sig = signUnsubscribeToken(lead.email, campaign.id);
  const unsubscribeUrl = `${apiPublicUrl}/api/unsubscribe?email=${encodeURIComponent(lead.email)}&campaignId=${encodeURIComponent(campaign.id)}&sig=${encodeURIComponent(sig)}`;

  let info;
  try {
    info = await mailManager.sendMail(mailbox, {
      to: lead.email,
      subject: step.isReplyThread && !/^re:/i.test(subject) ? `Re: ${subject}` : subject,
      text: bodyText,
      html: campaign.plainTextOnly ? undefined : bodyText.replace(/\n/g, '<br/>'),
      inReplyTo,
      references,
      listUnsubscribeUrl: unsubscribeUrl,
    });
  } catch (err) {
    // Release reserved quota slot if SMTP send fails
    await prisma.$executeRaw`
      UPDATE "Mailbox"
      SET "sentTodayCount" = GREATEST(0, "sentTodayCount" - 1)
      WHERE "id" = ${mailbox.id}
    `;
    throw err;
  }

  await prisma.emailLog.create({
    data: {
      campaignId: campaign.id,
      sequenceStepId: step.id,
      leadId: lead.id,
      mailboxId: mailbox.id,
      messageId: info.messageId,
      inReplyTo,
      references,
      direction: 'OUTBOUND',
      subject,
      bodyText,
      status: 'SENT',
      sentAt: new Date(),
    },
  });

  // Support non-contiguous stepOrder values (e.g. 1 -> 3)
  const nextStep = campaign.steps.find((s) => s.stepOrder > step.stepOrder);
  if (nextStep && options.campaignQueue) {
    const baseNext = new Date(Date.now() + nextStep.delayDays * 86_400_000);
    const nextSendAt = computeNextJitteredSendTime(baseNext, {
      sendingDays: campaign.sendingDays,
      sendingWindowStart: campaign.sendingWindowStart,
      sendingWindowEnd: campaign.sendingWindowEnd,
      timezone: lead.timezone ?? campaign.timezone,
      minJitterSeconds: campaign.minJitterSeconds,
      maxJitterSeconds: campaign.maxJitterSeconds,
    });

    await prisma.lead.update({
      where: { id: lead.id },
      data: {
        status: 'IN_PROGRESS',
        currentStep: step.stepOrder,
        lastContactedAt: new Date(),
        nextSendAt,
      },
    });

    await options.campaignQueue.add(
      'campaign-send',
      {
        campaignId: campaign.id,
        leadId: lead.id,
        stepOrder: nextStep.stepOrder,
      },
      {
        delay: Math.max(0, nextSendAt.getTime() - Date.now()),
        jobId: `campaign_${campaign.id}_lead_${lead.id}_step_${nextStep.stepOrder}`,
      },
    );
  } else {
    await prisma.lead.update({
      where: { id: lead.id },
      data: {
        status: 'COMPLETED',
        currentStep: step.stepOrder,
        lastContactedAt: new Date(),
        nextSendAt: null,
      },
    });
  }

  return { sent: true, messageId: info.messageId, mailboxId: mailbox.id };
}
