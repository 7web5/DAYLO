import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import { AppError } from '../core/errors.ts';

const MAX_PAGES = 40;
const OCR_TIMEOUT = 60_000;
let queue: Promise<unknown> = Promise.resolve();

/** Text of a document, page by page, read on this server. Nothing is sent anywhere. */
export async function readText(mime: string, data: Buffer): Promise<string[]> {
  if (mime === 'text/plain') return [data.toString('utf8')];
  if (mime === 'application/pdf') return readPdf(data);
  // One image at a time: recognition uses a full CPU core.
  const job = queue.then(() => ocr(data));
  queue = job.catch(() => {});
  return [await job];
}

async function readPdf(data: Buffer): Promise<string[]> {
  const { getDocumentProxy } = await import('unpdf');
  try {
    const pdf = await getDocumentProxy(new Uint8Array(data));
    try {
      const pages: string[] = [];
      for (let i = 1; i <= Math.min(pdf.numPages, MAX_PAGES); i++) {
        const { items } = await (await pdf.getPage(i)).getTextContent();
        // Rebuild lines from positions: labels and values are often separate fragments.
        let out = '';
        let y: number | null = null;
        for (const it of items as { str?: string; transform?: number[]; hasEOL?: boolean }[]) {
          if (it.str === undefined) continue;
          const at = it.transform![5];
          if (y !== null && Math.abs(at - y) > 3 && !out.endsWith('\n')) out += '\n';
          else if (out && !/\s$/.test(out) && it.str && !/^\s/.test(it.str)) out += ' ';
          out += it.str;
          if (it.hasEOL) out += '\n';
          if (it.str.trim()) y = at;
        }
        pages.push(out);
      }
      return pages;
    } finally {
      await pdf.loadingTask.destroy();
    }
  } catch (e) {
    if (/password/i.test((e as Error).message)) throw new AppError(422, 'locked_pdf', 'This PDF is password-protected. Upload an unlocked copy, or enter the details yourself.');
    throw new AppError(422, 'corrupt', 'This PDF couldn’t be opened. It may be damaged. Try another copy, or enter the details yourself.');
  }
}

/** Width x height from the file header, so a tiny file can't expand into a huge bitmap. */
export function imageSize(b: Buffer): [number, number] | null {
  if (b[0] === 0x89 && b.length > 24) return [b.readUInt32BE(16), b.readUInt32BE(20)];
  for (let i = 2; i + 9 < b.length && b[i] === 0xff; ) {
    const m = b[i + 1];
    if (m >= 0xc0 && m <= 0xcf && ![0xc4, 0xc8, 0xcc].includes(m)) return [b.readUInt16BE(i + 7), b.readUInt16BE(i + 5)];
    i += 2 + b.readUInt16BE(i + 2);
  }
  return null;
}

async function ocr(data: Buffer): Promise<string> {
  const damaged = () => new AppError(422, 'corrupt', 'This image couldn’t be opened. It may be damaged. Try another copy, or enter the details yourself.');
  const size = imageSize(data);
  if (!size || !size[0] || !size[1]) throw damaged();
  if (size[0] * size[1] > 50_000_000) throw new AppError(422, 'too_large', 'This image has too many pixels to read. Upload a smaller copy.');
  const { createWorker } = await import('tesseract.js');
  const langPath = join(dirname(createRequire(import.meta.url).resolve('@tesseract.js-data/eng')), '4.0.0_best_int');
  let fail: (e: Error) => void = () => {};
  const failed = new Promise<never>((_, no) => (fail = no));
  failed.catch(() => {});
  const worker = await createWorker('eng', 1, { langPath, gzip: true, cacheMethod: 'none', errorHandler: () => fail(damaged()) });
  const timer = setTimeout(() => fail(new AppError(422, 'slow', 'Reading this image took too long. Try a smaller crop, or enter the details yourself.')), OCR_TIMEOUT);
  try {
    const { data: out } = await Promise.race([worker.recognize(data), failed]);
    return out.text;
  } catch (e) {
    throw e instanceof AppError ? e : damaged();
  } finally {
    clearTimeout(timer);
    await worker.terminate();
  }
}
