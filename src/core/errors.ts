/** An error that is safe to show the user. `fields` maps field names to messages. */
export class AppError extends Error {
  readonly status: number;
  readonly code: string;
  readonly extra: Record<string, unknown>;
  constructor(status: number, code: string, message: string, extra: Record<string, unknown> = {}) {
    super(message);
    this.status = status;
    this.code = code;
    this.extra = extra;
  }
}
export const notFound = (what = 'That item') => new AppError(404, 'not_found', `${what} could not be found. It may have been deleted.`);
export const invalid = (fields: Record<string, string>) =>
  new AppError(422, 'invalid', Object.values(fields)[0] ?? 'Check the highlighted fields.', { fields });
