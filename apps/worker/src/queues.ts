import { Redis } from 'ioredis';

export const QUEUE_NAMES = {
  WARMUP_SEND: 'warmup-send',
  WARMUP_POLL: 'warmup-poll',
  WARMUP_DAILY_RESET: 'warmup-daily-reset',
  CAMPAIGN_SEND: 'campaign-send',
  UNIBOX_POLL: 'unibox-poll',
} as const;

export function createRedisConnection() {
  const redisUrl = process.env.REDIS_URL ?? 'redis://localhost:6379';
  return new Redis(redisUrl, {
    maxRetriesPerRequest: null,
  });
}
