import { loadConfig } from '../config.ts';
import { logger } from '../core/logger.ts';
import { startScheduler } from '../reminders/scheduler.ts';
import { createApp } from './server.ts';

const config = loadConfig();
const app = createApp(config, logger);
const stop = startScheduler(app);
app.server.listen(config.port, config.production ? undefined : 'localhost', () => {
  logger('info', 'DEYLO is running', { url: config.appUrl, email: app.mailer.delivers ? 'on' : 'off (written to data/outbox)', claude: config.anthropicKey ? 'on' : 'off (documents read on this server)' });
});
const quit = () => {
  stop();
  app.server.close(() => {
    app.db.close();
    process.exit(0);
  });
  setTimeout(() => process.exit(0), 3000).unref();
};
process.on('SIGINT', quit);
process.on('SIGTERM', quit);
