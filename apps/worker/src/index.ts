import { Queue, Worker } from 'bullmq';
import { createRedisConnection, QUEUE_NAMES } from './queues.js';
import {
  runDailyWarmupRampReset,
  runWarmupPollCycle,
  runWarmupSendCycle,
} from './workers/warmup.worker.js';
import {
  processCampaignSendJob,
  type CampaignSendJobData,
} from './workers/campaign-sender.worker.js';

export async function startWorkers() {
  const connection = createRedisConnection();

  const warmupSendQueue = new Queue(QUEUE_NAMES.WARMUP_SEND, { connection });
  const warmupPollQueue = new Queue(QUEUE_NAMES.WARMUP_POLL, { connection });
  const warmupResetQueue = new Queue(QUEUE_NAMES.WARMUP_DAILY_RESET, { connection });
  const campaignSendQueue = new Queue<CampaignSendJobData>(QUEUE_NAMES.CAMPAIGN_SEND, {
    connection,
  });

  const pollIntervalMs = Number(process.env.WARMUP_POLL_INTERVAL_MS ?? 720_000);

  await warmupSendQueue.upsertJobScheduler(
    'warmup-send-tick',
    { every: 300_000 }, // every 5 minutes with natural jitter inside worker
    { name: 'warmup-send-tick' },
  );

  await warmupPollQueue.upsertJobScheduler(
    'warmup-poll-tick',
    { every: pollIntervalMs },
    { name: 'warmup-poll-tick' },
  );

  await warmupResetQueue.upsertJobScheduler(
    'warmup-daily-reset',
    { pattern: '5 0 * * *' },
    { name: 'warmup-daily-reset' },
  );

  const sendWorker = new Worker(
    QUEUE_NAMES.WARMUP_SEND,
    async () => runWarmupSendCycle(),
    { connection },
  );

  const pollWorker = new Worker(
    QUEUE_NAMES.WARMUP_POLL,
    async () => runWarmupPollCycle(),
    { connection },
  );

  const resetWorker = new Worker(
    QUEUE_NAMES.WARMUP_DAILY_RESET,
    async () => runDailyWarmupRampReset(),
    { connection },
  );

  const campaignWorker = new Worker<CampaignSendJobData>(
    QUEUE_NAMES.CAMPAIGN_SEND,
    async (job) =>
      processCampaignSendJob(job.data, {
        campaignQueue: campaignSendQueue,
      }),
    { connection, concurrency: 5 },
  );

  console.log('[MailForge Worker] Warmup & Campaign workers registered and listening.');

  return {
    connection,
    queues: [warmupSendQueue, warmupPollQueue, warmupResetQueue, campaignSendQueue],
    workers: [sendWorker, pollWorker, resetWorker, campaignWorker],
  };
}

if (import.meta.url === `file://${process.argv[1]}`) {
  startWorkers().catch((err) => {
    console.error('[MailForge Worker] Fatal startup error:', err);
    process.exit(1);
  });
}
