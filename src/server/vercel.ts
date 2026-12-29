import type { IncomingMessage, ServerResponse } from 'node:http';
import { loadConfig } from '../config.ts';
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
    res.end(JSON.stringify({ error: { code: 'setup', message: 'DEYLO isn’t finished being set up. Check the server’s settings and logs.' } }));
    return;
  }
  await app.handle(req, res);
}
