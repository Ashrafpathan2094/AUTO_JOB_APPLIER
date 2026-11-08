import { open, readdir, stat } from 'node:fs/promises';
import { join } from 'node:path';

/** The largest resume PDF the tool attaches: Gmail takes 25 MB in all, and the email itself needs some of it. */
export const MAX_RESUME_PDF_BYTES = 20 * 1024 * 1024;

export type ResumePdf = { ok: true; path: string; filename: string; bytes: number } | { ok: false; problem: string };

/**
 * The one resume PDF in `dir`, attached to every email. Refused, with what to do, when the folder is missing or holds no PDF or
 * more than one, or when the file is not a PDF by its first bytes (`%PDF`) or is over 20 MB. Other files are ignored.
 */
export async function findResumePdf(dir: string): Promise<ResumePdf> {
  let names: string[];
  try {
    names = await readdir(dir);
  } catch {
    return { ok: false, problem: `the folder ${dir} is missing: make it and put your resume PDF in it` };
  }
  const pdfs = names.filter((name) => name.toLowerCase().endsWith('.pdf'));
  if (pdfs.length === 0) return { ok: false, problem: `no PDF in ${dir}: put your resume PDF there` };
  if (pdfs.length > 1) return { ok: false, problem: `${pdfs.length} PDFs in ${dir}, more than one: keep only the resume to send` };
  const filename = pdfs[0];
  const path = join(dir, filename);
  const info = await stat(path).catch(() => undefined);
  if (info === undefined || !info.isFile()) return { ok: false, problem: `${filename} in ${dir} could not be read` };
  if (info.size > MAX_RESUME_PDF_BYTES) return { ok: false, problem: `${filename} is over 20 MB, too large to attach` };
  const head = Buffer.alloc(4);
  try {
    const handle = await open(path, 'r');
    try {
      await handle.read(head, 0, 4, 0);
    } finally {
      await handle.close();
    }
  } catch {
    return { ok: false, problem: `${filename} in ${dir} could not be read` };
  }
  if (head.toString('latin1') !== '%PDF') return { ok: false, problem: `${filename} is not a PDF file, though its name ends in .pdf` };
  return { ok: true, path, filename, bytes: info.size };
}
