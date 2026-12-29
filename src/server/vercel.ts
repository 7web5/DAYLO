import type { IncomingMessage, ServerResponse } from 'node:http';
import { loadConfig, SetupError } from '../config.ts';
import { logger } from '../core/logger.ts';
import { createApp, type App } from './server.ts';

let app: App | null = null;

/** Vercel calls this for every /api request. Pages and scripts come straight from public/. */
export default async function handler(req: IncomingMessage, res: ServerResponse): Promise<void> {
  try {
    app ??= createApp(loadConfig(), logger);
  } catch (e) {
    logger('error', 'could not start', { error: (e as Error).message });
    res.writeHead(503, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
    res.end(JSON.stringify({ error: { code: 'setup', message: e instanceof SetupError ? `DEYLO isn’t finished being set up. ${e.message}` : 'DEYLO couldn’t open its database. Check that TURSO_DATABASE_URL and TURSO_AUTH_TOKEN are correct, then look at the logs in Vercel.' } }));
    return;
  }
  await app.handle(req, res);
}
