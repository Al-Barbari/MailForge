import { describe, it, expect, vi } from 'vitest';
import { rescueAndEngageWarmupFolder } from '../src/workers/warmup.worker.js';

describe('Warmup IMAP Spam Rescue & Engagement', () => {
  it('rescues X-Warmup-ID emails from Spam to INBOX, marks Seen & Flagged, and sends threaded reply', async () => {
    const messageMove = vi.fn().mockResolvedValue(true);
    const messageFlagsAdd = vi.fn().mockResolvedValue(true);
    const getMailboxLock = vi.fn().mockResolvedValue({ release: vi.fn() });

    const rawHeaders = Buffer.from(
      'Message-ID: <warmup-123@sender.com>\r\nFrom: "Alex" <alex@sender.com>\r\nSubject: Quick sync\r\nX-Warmup-ID: w-uuid-1\r\n\r\n',
    );

    const mockClient = {
      getMailboxLock,
      search: vi.fn().mockResolvedValue([42]),
      fetch: vi.fn().mockImplementation(async function* () {
        yield {
          uid: 42,
          envelope: {
            messageId: '<warmup-123@sender.com>',
            subject: 'Quick sync',
            from: [{ address: 'alex@sender.com', name: 'Alex' }],
          },
          source: rawHeaders,
        };
      }),
      messageMove,
      messageFlagsAdd,
    };

    const sendReply = vi.fn().mockResolvedValue({ messageId: '<reply-1@receiver.com>' });
    const recordPollResult = vi.fn().mockResolvedValue(undefined);

    const results = await rescueAndEngageWarmupFolder({
      client: mockClient as never,
      folderPath: '[Gmail]/Spam',
      isSpamFolder: true,
      mailbox: {
        id: 'mbx_rx',
        email: 'jordan@receiver.com',
        displayName: 'Jordan',
        warmupTargetReplyRate: 1.0, // force reply in test
      },
      sendReply,
      recordPollResult,
      randomFn: () => 0.1,
    });

    expect(results).toHaveLength(1);
    expect(mockClient.search).toHaveBeenCalledWith(
      { seen: false, header: { 'X-Warmup-ID': '' } },
      { uid: true },
    );
    expect(messageMove).toHaveBeenCalledWith('42', 'INBOX', { uid: true });
    expect(messageFlagsAdd).toHaveBeenCalledWith('42', ['\\Seen', '\\Flagged'], { uid: true });
    expect(sendReply).toHaveBeenCalledWith(
      expect.objectContaining({
        to: 'alex@sender.com',
        inReplyTo: '<warmup-123@sender.com>',
        references: '<warmup-123@sender.com>',
      }),
    );
    expect(recordPollResult).toHaveBeenCalledWith(
      expect.objectContaining({
        warmupId: 'w-uuid-1',
        folderFound: 'SPAM',
        rescuedFromSpam: true,
        markedRead: true,
        flagged: true,
        replied: true,
      }),
    );
  });
});
