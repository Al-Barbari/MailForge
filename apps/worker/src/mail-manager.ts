import { prisma } from '@mailforge/database';
import { MailConnectionManager } from '@mailforge/shared';

export function createWorkerMailManager(): MailConnectionManager {
  return new MailConnectionManager({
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
}
