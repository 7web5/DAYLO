import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { Config } from '../config.ts';
import type { Logger } from '../core/logger.ts';

export interface Mail { to: string; subject: string; text: string }
export interface Mailer {
  /** False when no provider is set up: messages are only written to a local folder. */
  readonly delivers: boolean;
  /** True when undelivered messages are kept in data/outbox for the operator. */
  readonly outbox?: boolean;
  send(mail: Mail): Promise<void>;
}

/** Sends through Resend when RESEND_API_KEY is set. Otherwise writes to data/outbox. */
export function createMailer(config: Config, log: Logger): Mailer {
  if (config.resendKey) {
    return {
      delivers: true,
      async send(mail) {
        const res = await fetch('https://api.resend.com/emails', {
          method: 'POST',
          headers: { Authorization: `Bearer ${config.resendKey}`, 'Content-Type': 'application/json' },
          body: JSON.stringify({ from: config.mailFrom, to: [mail.to], subject: mail.subject, text: mail.text }),
          signal: AbortSignal.timeout(10_000),
        });
        if (!res.ok) throw new Error(`Email provider returned ${res.status}`);
      },
    };
  }
  if (config.database) return { delivers: false, send: async () => log('warn', 'email not configured; message dropped') };
  return {
    delivers: false,
    outbox: true,
    async send(mail) {
      const dir = join(config.dataDir, 'outbox');
      mkdirSync(dir, { recursive: true });
      const name = `${new Date().toISOString().replace(/[:.]/g, '-')}.txt`;
      writeFileSync(join(dir, name), `To: ${mail.to}\nSubject: ${mail.subject}\n\n${mail.text}\n`, { mode: 0o600 });
      log('warn', 'email not configured; message written to outbox', { file: name });
    },
  };
}
