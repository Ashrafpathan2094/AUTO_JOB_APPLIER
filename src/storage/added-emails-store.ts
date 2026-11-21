import { readFile } from 'node:fs/promises';
import type { Logger } from '../core/logger';
import { appendJsonl } from './jsonl';

/** The file in the data folder that keeps the addresses the owner added by hand on the Emails page. */
export const ADDED_EMAILS_FILE = 'email-added.jsonl';

/** One address added by hand, as its newest line says: the company, the role, and the person's name typed with it, if any. */
export interface AddedAddress {
  /** In lower case. */
  address: string;
  name?: string;
  company?: string;
  role?: string;
  /** When this line was written. */
  at: string;
}

/** A line that deletes the address: from it on, the address was never added. */
interface DeletedLine {
  address: string;
  deleted: true;
  at: string;
}

const isText = (value: unknown): value is string => typeof value === 'string';
const isOptionalText = (value: unknown): boolean => value === undefined || isText(value);

/** The line as an added address or a deletion, or undefined when it does not fit either. */
function lineOf(value: unknown): AddedAddress | DeletedLine | undefined {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return undefined;
  const line = value as Record<string, unknown>;
  if (!isText(line.address) || line.address.trim() === '' || !isText(line.at)) return undefined;
  const address = line.address.trim().toLowerCase();
  if (line.deleted === true) return { address, deleted: true, at: line.at };
  if (line.deleted !== undefined || !isOptionalText(line.name) || !isOptionalText(line.company) || !isOptionalText(line.role)) return undefined;
  return {
    address,
    ...(isText(line.name) && line.name !== '' ? { name: line.name } : {}),
    ...(isText(line.company) && line.company !== '' ? { company: line.company } : {}),
    ...(isText(line.role) && line.role !== '' ? { role: line.role } : {}),
    at: line.at,
  };
}

/**
 * `data/email-added.jsonl`: the addresses the owner added by hand on the Emails page, one line per change, the newest line of an
 * address being its state; a `deleted` line takes the address off. The addresses, and the names, companies, and roles typed
 * with them, are third parties' details: they stay in this file and the dashboard, are never sent to an AI service, and the
 * log only counts them.
 */
export class AddedEmailsStore {
  constructor(
    private readonly path: string,
    private readonly log: Logger,
  ) {}

  /** Each added address's newest line, in the order the addresses were first added (since a `deleted` line, if any). */
  async latest(): Promise<Map<string, AddedAddress>> {
    let text: string;
    try {
      text = await readFile(this.path, 'utf8');
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code === 'ENOENT') return new Map();
      throw err;
    }
    const latest = new Map<string, AddedAddress>();
    // Read here rather than with readJsonl, so a line that parses but does not fit is named by its own line number too.
    text.split('\n').forEach((raw, index) => {
      if (raw.trim() === '') return;
      let parsed: unknown;
      try {
        parsed = JSON.parse(raw);
      } catch {
        this.log.warn(`email-added: skipped a line that does not parse (line ${index + 1})`);
        return;
      }
      const line = lineOf(parsed);
      if (line === undefined) {
        this.log.warn(`email-added: skipped a line that does not fit (line ${index + 1})`);
        return;
      }
      if ('deleted' in line) latest.delete(line.address);
      else latest.set(line.address, line);
    });
    return latest;
  }

  /** Adds the address, or replaces its details: the line holds only what is given, stamped now. */
  async put(entry: Omit<AddedAddress, 'at'>, at: Date = new Date()): Promise<AddedAddress> {
    const line: AddedAddress = {
      address: entry.address.trim().toLowerCase(),
      ...(entry.name ? { name: entry.name } : {}),
      ...(entry.company ? { company: entry.company } : {}),
      ...(entry.role ? { role: entry.role } : {}),
      at: at.toISOString(),
    };
    await appendJsonl(this.path, line);
    return line;
  }

  /** Deletes the address: from this line on it reads as never added. */
  async remove(address: string, at: Date = new Date()): Promise<void> {
    const line: DeletedLine = { address: address.trim().toLowerCase(), deleted: true, at: at.toISOString() };
    await appendJsonl(this.path, line);
  }
}
