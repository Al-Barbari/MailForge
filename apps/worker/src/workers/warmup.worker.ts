import { randomUUID } from 'node:crypto';
import { prisma } from '@mailforge/database';
import {
  type MailConnectionManager,
  calculateNextWarmupLimit,
  computeWarmupAnalytics,
  generateWarmupEmail,
  generateWarmupReply,
  isJunkFolder,
  selectWarmupPeers,
  shouldAutoPauseForSpam,
} from '@mailforge/shared';
import { createWorkerMailManager } from '../mail-manager.js';

export interface WarmupImapClient {
  getMailboxLock(path: string): Promise<{ release: () => void }>;
  search(query: Record<string, unknown>, options?: { uid?: boolean }): Promise<number[] | false>;
  fetch(
    range: number[],
    query: Record<string, unknown>,
    options?: { uid?: boolean },
  ): AsyncIterable<{
    uid: number;
    envelope?: {
      messageId?: string;
      subject?: string;
      from?: Array<{ address?: string; name?: string }>;
    };
    source?: Buffer;
  }>;
  messageMove(range: string, destination: string, options?: { uid?: boolean }): Promise<unknown>;
  messageFlagsAdd(range: string, flags: string[], options?: { uid?: boolean }): Promise<unknown>;
}

export interface RescueFolderParams {
  client: WarmupImapClient;
  folderPath: string;
  isSpamFolder: boolean;
  mailbox: {
    id: string;
    email: string;
    displayName?: string | null;
    warmupTargetReplyRate: number;
  };
  sendReply: (input: {
    to: string;
    subject: string;
    text: string;
    inReplyTo: string;
    references: string;
    headers: Record<string, string>;
  }) => Promise<{ messageId?: string }>;
  recordPollResult: (result: {
    warmupId: string;
    folderFound: 'INBOX' | 'SPAM';
    rescuedFromSpam: boolean;
    markedRead: boolean;
    flagged: boolean;
    replied: boolean;
  }) => Promise<void>;
  randomFn?: () => number;
}

export interface WarmupPollOutcome {
  warmupId: string;
  folderFound: 'INBOX' | 'SPAM';
  rescuedFromSpam: boolean;
  replied: boolean;
}

function extractHeader(rawSource: Buffer, headerName: string): string | null {
  const text = rawSource.toString('utf8');
  const headerBlock = text.split(/\r?\n\r?\n/, 1)[0] ?? '';
  const regex = new RegExp(`^${headerName}:\\s*(.+)$`, 'im');
  const match = headerBlock.match(regex);
  return match ? match[1].trim() : null;
}

export async function rescueAndEngageWarmupFolder(
  params: RescueFolderParams,
): Promise<WarmupPollOutcome[]> {
  const {
    client,
    folderPath,
    isSpamFolder,
    mailbox,
    sendReply,
    recordPollResult,
    randomFn = Math.random,
  } = params;

  const outcomes: WarmupPollOutcome[] = [];
  const lock = await client.getMailboxLock(folderPath);

  try {
    const uids = await client.search(
      { seen: false, header: { 'X-Warmup-ID': '' } },
      { uid: true },
    );
    if (!uids || !Array.isArray(uids) || uids.length === 0) {
      return outcomes;
    }

    for await (const msg of client.fetch(
      uids,
      { uid: true, envelope: true, source: true },
      { uid: true },
    )) {
      const source = msg.source ?? Buffer.alloc(0);
      const warmupId = extractHeader(source, 'X-Warmup-ID');
      if (!warmupId) continue;

      const uidStr = String(msg.uid);
      if (isSpamFolder) {
        await client.messageMove(uidStr, 'INBOX', { uid: true });
      }
      await client.messageFlagsAdd(uidStr, ['\\Seen', '\\Flagged'], { uid: true });

      const fromAddress = msg.envelope?.from?.[0]?.address;
      const originalMsgId =
        msg.envelope?.messageId ?? extractHeader(source, 'Message-ID');
      const originalSubject = msg.envelope?.subject ?? 'Quick check-in';
      let replied = false;

      if (
        fromAddress &&
        originalMsgId &&
        fromAddress.toLowerCase() !== mailbox.email.toLowerCase() &&
        randomFn() < mailbox.warmupTargetReplyRate
      ) {
        const responderName = mailbox.displayName ?? mailbox.email.split('@')[0];
        const replyContent = generateWarmupReply(originalSubject, responderName);
        await sendReply({
          to: fromAddress,
          subject: replyContent.subject,
          text: replyContent.body,
          inReplyTo: originalMsgId,
          references: originalMsgId,
          headers: { 'X-Warmup-ID': warmupId },
        });
        replied = true;
      }

      const folderFound = isSpamFolder ? 'SPAM' : 'INBOX';
      await recordPollResult({
        warmupId,
        folderFound,
        rescuedFromSpam: isSpamFolder,
        markedRead: true,
        flagged: true,
        replied,
      });

      outcomes.push({
        warmupId,
        folderFound,
        rescuedFromSpam: isSpamFolder,
        replied,
      });
    }
  } finally {
    lock.release();
  }

  return outcomes;
}

export async function runWarmupSendCycle(
  mailManager: MailConnectionManager = createWorkerMailManager(),
): Promise<{ sent: number }> {
  const pool = await prisma.mailbox.findMany({
    where: {
      warmupEnabled: true,
      status: { in: ['ACTIVE', 'WARMING'] },
    },
  });

  let sent = 0;
  for (const sender of pool) {
    try {
      const remaining = sender.warmupCurrentLimit - sender.warmupSentToday;
      if (remaining <= 0) continue;

      const peers = selectWarmupPeers(sender, pool, 1);
      if (peers.length === 0) continue;

      const receiver = peers[0];
      const warmupId = randomUUID();
      const senderName = sender.displayName ?? sender.email.split('@')[0];
      const receiverName = receiver.displayName ?? receiver.email.split('@')[0];
      const { subject, body } = generateWarmupEmail(senderName, receiverName);

      const info = await mailManager.sendMail(sender, {
        to: receiver.email,
        subject,
        text: body,
        headers: { 'X-Warmup-ID': warmupId },
      });

      await prisma.warmupLog.create({
        data: {
          warmupId,
          senderMailboxId: sender.id,
          receiverMailboxId: receiver.id,
          messageId: info.messageId,
          direction: 'SEED_OUTBOUND',
          folderFound: 'UNKNOWN',
        },
      });

      await prisma.mailbox.update({
        where: { id: sender.id },
        data: { warmupSentToday: { increment: 1 } },
      });

      sent += 1;
    } catch (err) {
      console.error(`[WarmupSend] Failed for mailbox ${sender.email}:`, err);
    }
  }

  return { sent };
}

export async function runWarmupPollCycle(
  mailManager: MailConnectionManager = createWorkerMailManager(),
): Promise<{ polledMailboxes: number; rescued: number; autoPaused: number }> {
  const thresholdPct = Number(process.env.WARMUP_SPAM_THRESHOLD_PCT ?? 15);
  const mailboxes = await prisma.mailbox.findMany({
    where: {
      warmupEnabled: true,
      status: { in: ['ACTIVE', 'WARMING'] },
    },
  });

  let rescued = 0;
  let autoPaused = 0;

  for (const mailbox of mailboxes) {
    try {
      await mailManager.withImapClient(mailbox, async (client) => {
        const folders = await client.list();
        const targetFolders = folders.filter(
          (f) => f.path.toUpperCase() === 'INBOX' || isJunkFolder(f),
        );

        for (const folder of targetFolders) {
          const isSpam = isJunkFolder(folder);
          const outcomes = await rescueAndEngageWarmupFolder({
            client,
            folderPath: folder.path,
            isSpamFolder: isSpam,
            mailbox,
            sendReply: (input) => mailManager.sendMail(mailbox, input),
            recordPollResult: async (res) => {
              await prisma.warmupLog.updateMany({
                where: { warmupId: res.warmupId, polledAt: null },
                data: {
                  folderFound: res.folderFound,
                  rescuedFromSpam: res.rescuedFromSpam,
                  markedRead: res.markedRead,
                  flagged: res.flagged,
                  replied: res.replied,
                  polledAt: new Date(),
                },
              });
            },
          });
          rescued += outcomes.filter((o) => o.rescuedFromSpam).length;
        }
      });

      const sevenDaysAgo = new Date(Date.now() - 7 * 86_400_000);
      const recentLogs = await prisma.warmupLog.findMany({
        where: {
          senderMailboxId: mailbox.id,
          sentAt: { gte: sevenDaysAgo },
        },
      });

      const analytics = computeWarmupAnalytics(recentLogs, 7);
      const placedCount = analytics.inboxCount + analytics.spamCount;
      const pauseTriggered = shouldAutoPauseForSpam(
        analytics.spamRatePct,
        placedCount,
        thresholdPct,
      );

      await prisma.mailbox.update({
        where: { id: mailbox.id },
        data: {
          warmupSpamRatePct: analytics.spamRatePct,
          lastImapPollAt: new Date(),
          ...(pauseTriggered
            ? {
                status: 'PAUSED',
                pauseReason: `Warmup spam rate ${analytics.spamRatePct}% exceeded ${thresholdPct}% threshold`,
              }
            : {}),
        },
      });

      if (pauseTriggered) {
        const linkedCampaigns = await prisma.campaignMailbox.findMany({
          where: { mailboxId: mailbox.id },
          select: { campaignId: true },
        });
        if (linkedCampaigns.length > 0) {
          await prisma.campaign.updateMany({
            where: {
              id: { in: linkedCampaigns.map((c) => c.campaignId) },
              status: 'ACTIVE',
            },
            data: { status: 'PAUSED' },
          });
        }
        autoPaused += 1;
      }
    } catch (err) {
      console.error(`[WarmupPoll] Failed for mailbox ${mailbox.email}:`, err);
    }
  }

  return { polledMailboxes: mailboxes.length, rescued, autoPaused };
}

export async function runDailyWarmupRampReset(): Promise<{ updated: number }> {
  // Reset daily campaign send counter for ALL mailboxes (including non-warmup)
  await prisma.mailbox.updateMany({
    data: { sentTodayCount: 0 },
  });

  const mailboxes = await prisma.mailbox.findMany({
    where: { warmupEnabled: true },
  });

  for (const mailbox of mailboxes) {
    const nextLimit = calculateNextWarmupLimit(
      mailbox.warmupCurrentLimit,
      mailbox.warmupDailyIncrement,
      mailbox.warmupMaxCap,
    );
    await prisma.mailbox.update({
      where: { id: mailbox.id },
      data: {
        warmupSentToday: 0,
        warmupCurrentLimit: nextLimit,
      },
    });
  }

  return { updated: mailboxes.length };
}
