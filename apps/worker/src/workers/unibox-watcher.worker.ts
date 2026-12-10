import type { Queue } from 'bullmq';
import { prisma } from '@mailforge/database';
import {
  MailConnectionManager,
  classifyReplySentiment,
  parseBounceMessage,
  shouldAutoPauseForBounceRate,
} from '@mailforge/shared';
import type { CampaignSendJobData } from './campaign-sender.worker.js';

export async function cancelPendingFollowUps(
  campaignQueue: Pick<Queue<CampaignSendJobData>, 'getJob'>,
  campaignId: string,
  leadId: string,
  maxSteps: number = 10,
): Promise<number> {
  let cancelled = 0;
  for (let step = 1; step <= maxSteps; step++) {
    const jobId = `campaign_${campaignId}_lead_${leadId}_step_${step}`;
    const job = await campaignQueue.getJob(jobId);
    if (job) {
      await job.remove();
      cancelled += 1;
    }
  }
  return cancelled;
}

export async function runUniboxPollCycle(options: {
  mailManager?: MailConnectionManager;
  campaignQueue?: Pick<Queue<CampaignSendJobData>, 'getJob'>;
} = {}) {
  const mailManager = options.mailManager ?? new MailConnectionManager();
  const bounceThresholdPct = Number(process.env.BOUNCE_PAUSE_THRESHOLD_PCT ?? 3);

  const mailboxes = await prisma.mailbox.findMany({
    where: { status: { in: ['ACTIVE', 'WARMING'] } },
  });

  let repliesProcessed = 0;
  let bouncesProcessed = 0;

  for (const mailbox of mailboxes) {
    await mailManager.withImapClient(mailbox, async (client) => {
      const lock = await client.getMailboxLock('INBOX');
      try {
        const uids = await client.search({ seen: false }, { uid: true });
        if (!uids || !Array.isArray(uids) || uids.length === 0) return;

        for await (const msg of client.fetch(
          uids,
          { uid: true, envelope: true, source: true },
          { uid: true },
        )) {
          const rawText = msg.source?.toString('utf8') ?? '';
          if (/^X-Warmup-ID:/im.test(rawText)) continue;

          const from = msg.envelope?.from?.[0]?.address ?? '';
          const subject = msg.envelope?.subject ?? '';
          const inReplyTo = msg.envelope?.inReplyTo ?? undefined;
          const messageId = msg.envelope?.messageId ?? undefined;
          const bodyText = rawText.split(/\r?\n\r?\n/).slice(1).join('\n\n').slice(0, 4000);

          const bounce = parseBounceMessage({ from, subject, bodyText });
          if (bounce.isBounce && bounce.bouncedRecipient) {
            const bouncedLead = await prisma.lead.findFirst({
              where: { email: bounce.bouncedRecipient },
              orderBy: { updatedAt: 'desc' },
            });

            if (bouncedLead) {
              await prisma.lead.update({
                where: { id: bouncedLead.id },
                data: {
                  status: 'BOUNCED',
                  bouncedAt: new Date(),
                  bounceReason: bounce.reason,
                },
              });

              if (options.campaignQueue) {
                await cancelPendingFollowUps(
                  options.campaignQueue,
                  bouncedLead.campaignId,
                  bouncedLead.id,
                );
              }

              await prisma.emailLog.create({
                data: {
                  campaignId: bouncedLead.campaignId,
                  leadId: bouncedLead.id,
                  mailboxId: mailbox.id,
                  messageId,
                  inReplyTo,
                  direction: 'INBOUND',
                  subject,
                  bodyText,
                  status: 'BOUNCED',
                  bounceType: bounce.bounceType ?? 'HARD',
                  receivedAt: new Date(),
                },
              });
            }

            if (bounce.bounceType === 'HARD') {
              const domain = bounce.bouncedRecipient.split('@')[1] ?? '';
              await prisma.suppressionList.upsert({
                where: {
                  userId_email: {
                    userId: mailbox.userId,
                    email: bounce.bouncedRecipient,
                  },
                },
                update: { reason: 'BOUNCE_HARD' },
                create: {
                  userId: mailbox.userId,
                  email: bounce.bouncedRecipient,
                  domain,
                  reason: 'BOUNCE_HARD',
                  source: 'DSN_BOUNCE_PARSER',
                },
              });
            }

            bouncesProcessed += 1;
            await client.messageFlagsAdd(String(msg.uid), ['\\Seen'], { uid: true });
            continue;
          }

          // Otherwise check if this is a reply from an active Lead
          const lead = await prisma.lead.findFirst({
            where: {
              email: from.toLowerCase(),
              status: { in: ['IN_PROGRESS', 'COMPLETED', 'PENDING'] },
            },
            orderBy: { updatedAt: 'desc' },
          });

          if (lead) {
            const sentiment = classifyReplySentiment(subject, bodyText);
            const nextStatus = sentiment === 'UNSUBSCRIBE' ? 'UNSUBSCRIBED' : 'REPLIED';

            await prisma.lead.update({
              where: { id: lead.id },
              data: {
                status: nextStatus,
                sentiment,
                repliedAt: new Date(),
                nextSendAt: null,
              },
            });

            if (sentiment === 'UNSUBSCRIBE') {
              const domain = lead.email.split('@')[1] ?? '';
              await prisma.suppressionList.upsert({
                where: {
                  userId_email: { userId: mailbox.userId, email: lead.email },
                },
                update: { reason: 'UNSUBSCRIBE' },
                create: {
                  userId: mailbox.userId,
                  email: lead.email,
                  domain,
                  reason: 'UNSUBSCRIBE',
                  source: 'UNIBOX_REPLY',
                },
              });
            }

            await prisma.emailLog.create({
              data: {
                campaignId: lead.campaignId,
                leadId: lead.id,
                mailboxId: mailbox.id,
                messageId,
                inReplyTo,
                direction: 'INBOUND',
                subject,
                bodyText,
                status: 'REPLIED',
                sentiment,
                receivedAt: new Date(),
              },
            });

            if (options.campaignQueue) {
              await cancelPendingFollowUps(
                options.campaignQueue,
                lead.campaignId,
                lead.id,
              );
            }

            repliesProcessed += 1;
            await client.messageFlagsAdd(String(msg.uid), ['\\Seen'], { uid: true });
          }
        }
      } finally {
        lock.release();
      }
    });

    // Check 3% bounce rate threshold for mailbox auto-pause
    const [totalSent, totalBounced] = await Promise.all([
      prisma.emailLog.count({
        where: { mailboxId: mailbox.id, direction: 'OUTBOUND' },
      }),
      prisma.emailLog.count({
        where: { mailboxId: mailbox.id, status: 'BOUNCED' },
      }),
    ]);

    const bounceRatePct =
      totalSent > 0 ? Number(((totalBounced / totalSent) * 100).toFixed(2)) : 0;
    const shouldPause = shouldAutoPauseForBounceRate(
      totalBounced,
      totalSent,
      bounceThresholdPct,
    );

    await prisma.mailbox.update({
      where: { id: mailbox.id },
      data: {
        bounceRatePct,
        ...(shouldPause
          ? {
              status: 'PAUSED',
              pauseReason: `Bounce rate ${bounceRatePct}% exceeded ${bounceThresholdPct}% threshold`,
            }
          : {}),
      },
    });
  }

  return { mailboxesPolled: mailboxes.length, repliesProcessed, bouncesProcessed };
}
