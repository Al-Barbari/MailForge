import type { Queue } from 'bullmq';
import { prisma } from '@mailforge/database';
import {
  type MailConnectionManager,
  computeNextJitteredSendTime,
  renderTemplate,
  selectNextMailbox,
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
    where: { email: lead.email.toLowerCase() },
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

  const pool = campaign.campaignMailboxes.map((cm) => cm.mailbox);
  const cursor = mailboxRotationCursor.get(campaign.id) ?? 0;
  const picked = selectNextMailbox(pool, cursor);

  if (!picked) {
    // Requeue with 30-min backoff if all mailboxes hit daily limit
    if (options.campaignQueue) {
      await options.campaignQueue.add('campaign-send', data, {
        delay: 1_800_000,
        jobId: `campaign_${campaign.id}_lead_${lead.id}_step_${step.stepOrder}_retry_${Date.now()}`,
      });
    }
    return { deferred: true, reason: 'NO_AVAILABLE_MAILBOX' };
  }

  mailboxRotationCursor.set(campaign.id, picked.nextCursor);
  const mailbox = picked.mailbox;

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

  const unsubscribeUrl = `${process.env.NEXT_PUBLIC_API_URL ?? 'http://localhost:4000'}/api/unsubscribe?email=${encodeURIComponent(lead.email)}&campaignId=${campaign.id}`;

  const info = await mailManager.sendMail(mailbox, {
    to: lead.email,
    subject: step.isReplyThread && !/^re:/i.test(subject) ? `Re: ${subject}` : subject,
    text: bodyText,
    html: campaign.plainTextOnly ? undefined : bodyText.replace(/\n/g, '<br/>'),
    inReplyTo,
    references,
    listUnsubscribeUrl: unsubscribeUrl,
  });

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

  await prisma.mailbox.update({
    where: { id: mailbox.id },
    data: { sentTodayCount: { increment: 1 } },
  });

  const nextStep = campaign.steps.find((s) => s.stepOrder === step.stepOrder + 1);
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
