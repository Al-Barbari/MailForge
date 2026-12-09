import { buildApiServer } from './app.js';

const port = Number(process.env.API_PORT ?? 4000);
const host = process.env.API_HOST ?? '0.0.0.0';

const app = buildApiServer();

try {
  await app.listen({ port, host });
  app.log.info(`MailForge API listening on http://${host}:${port}`);
} catch (err) {
  app.log.error(err);
  process.exit(1);
}
