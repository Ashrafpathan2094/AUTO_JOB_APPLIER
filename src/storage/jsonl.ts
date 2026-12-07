import { appendFile, mkdir, open, readFile, type FileHandle } from 'node:fs/promises';
import { dirname } from 'node:path';

const LF = 0x0a;

async function endsWithoutNewline(path: string): Promise<boolean> {
  let handle: FileHandle;
  try {
    handle = await open(path, 'r');
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'ENOENT') return false;
    throw err;
  }
  try {
    const { size } = await handle.stat();
    if (size === 0) return false;
    const last = Buffer.alloc(1);
    const { bytesRead } = await handle.read(last, 0, 1, size - 1);
    return bytesRead === 1 && last[0] !== LF;
  } finally {
    await handle.close();
  }
}

export async function appendJsonl(path: string, record: unknown): Promise<void> {
  await mkdir(dirname(path), { recursive: true });
  // A torn final line must not absorb the next record, so start a new line first.
  const prefix = (await endsWithoutNewline(path)) ? '\n' : '';
  await appendFile(path, `${prefix}${JSON.stringify(record)}\n`, 'utf8');
}

/** Appends several records, one per line, in a single write. */
export async function appendJsonlMany(path: string, records: readonly unknown[]): Promise<void> {
  if (records.length === 0) return;
  await mkdir(dirname(path), { recursive: true });
  const prefix = (await endsWithoutNewline(path)) ? '\n' : '';
  await appendFile(path, `${prefix}${records.map((record) => `${JSON.stringify(record)}\n`).join('')}`, 'utf8');
}

/**
 * How a reader checks each line that parses: `read` gives the line as a record, or undefined when it does not fit, and
 * `onMisfit` is told the line number of each line left out that way.
 */
export interface JsonlLineCheck<T> {
  read: (value: unknown) => T | undefined;
  onMisfit: (lineNumber: number) => void;
}

/**
 * Every line of the file that parses, in order; a file that is not there reads as none. A line that does not parse goes to
 * `onBadLine`. With `check`, a line that parses but does not fit is left out and its line number goes to `check.onMisfit`;
 * without it, every line that parses is kept as it is.
 */
export async function readJsonl<T>(
  path: string,
  onBadLine?: (line: string, lineNumber: number) => void,
  check?: JsonlLineCheck<T>,
): Promise<T[]> {
  let text: string;
  try {
    text = await readFile(path, 'utf8');
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'ENOENT') return [];
    throw err;
  }
  const records: T[] = [];
  text.split('\n').forEach((line, index) => {
    if (!line.trim()) return;
    let value: unknown;
    try {
      value = JSON.parse(line);
    } catch {
      onBadLine?.(line, index + 1);
      return;
    }
    if (check === undefined) {
      records.push(value as T);
      return;
    }
    const record = check.read(value);
    if (record === undefined) check.onMisfit(index + 1);
    else records.push(record);
  });
  return records;
}
