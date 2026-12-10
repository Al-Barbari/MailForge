import { describe, it, expect, vi } from 'vitest';
import { cancelPendingFollowUps } from '../src/workers/unibox-watcher.worker.js';

describe('Unibox Sequence Cancellation', () => {
  it('removes all pending BullMQ follow-up jobs for a lead when they reply', async () => {
    const remove = vi.fn().mockResolvedValue(undefined);
    const fakeQueue = {
      getJob: vi.fn().mockImplementation(async (jobId: string) => {
        if (jobId.endsWith('_step_2') || jobId.endsWith('_step_3')) {
          return { remove };
        }
        return null;
      }),
    };

    const cancelled = await cancelPendingFollowUps(fakeQueue as never, 'camp_1', 'lead_1', 5);
    expect(cancelled).toBe(2);
    expect(remove).toHaveBeenCalledTimes(2);
  });

  it('cancels non-contiguous steps > 10 and _retry jobs', async () => {
    const remove = vi.fn().mockResolvedValue(undefined);
    const fakeQueue = {
      getJob: vi.fn().mockImplementation(async (jobId: string) => {
        if (jobId.endsWith('_step_15_retry') || jobId.endsWith('_step_20')) {
          return { remove };
        }
        return null;
      }),
    };

    const cancelled = await cancelPendingFollowUps(
      fakeQueue as never,
      'camp_1',
      'lead_1',
      [1, 15, 20],
    );
    expect(cancelled).toBe(2);
    expect(remove).toHaveBeenCalledTimes(2);
  });
});
