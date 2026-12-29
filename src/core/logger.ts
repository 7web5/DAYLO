/** JSON-lines log. Never pass email addresses, tokens or document contents. */
export type Logger = (level: 'info' | 'warn' | 'error', msg: string, meta?: Record<string, unknown>) => void;
export const logger: Logger = (level, msg, meta) => {
  (level === 'info' ? process.stdout : process.stderr).write(JSON.stringify({ t: new Date().toISOString(), level, msg, ...meta }) + '\n');
};
