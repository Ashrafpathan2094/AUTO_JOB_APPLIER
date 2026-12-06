import type { Logger } from '../core/logger';
import type { ContactSite } from '../core/types';
import { appendJsonl, readJsonl } from './jsonl';

/**
 * Where one address's email stands: written and waiting (`draft`), left out by the owner (`skipped`), being sent (`sending`),
 * `sent`, refused by Gmail for now (`failed`, tried again on the next Send all), refused for good (`rejected`: Gmail said the
 * address cannot take mail, or it is not one plain address; never tried again), `unknown` (the connection was lost while
 * it was being sent, or the dashboard stopped then: it may have gone out, so it is never sent again), or `removed` (taken off
 * the emailing by the owner: no email is written to it and none sent; an email written before keeps its text, with an empty
 * subject and body when none was).
 */
export type OutboxStatus = 'draft' | 'skipped' | 'sending' | 'sent' | 'failed' | 'rejected' | 'unknown' | 'removed';

/** One address's email, as its latest line in the outbox says. */
export interface OutboxEntry {
  /** The recipient, in lower case: one email per address, ever. */
  address: string;
  status: OutboxStatus;
  subject: string;
  body: string;
  /** The job the email was written for (a LinkedIn job's or a LinkedIn post's, with `linkedin` and the job's id or the post's id). */
  site?: ContactSite;
  jobId?: string;
  applicationId?: string;
  title?: string;
  company?: string;
  /** Who wrote it. */
  provider?: string;
  model?: string;
  writtenAt?: string;
  /** When this line was written. */
  at?: string;
  sentAt?: string;
  /** Gmail's id for the sent message. */
  messageId?: string;
  /** Why a send failed, in one line. */
  error?: string;
  /**
   * On a removed entry, the state its email had when the address was removed (`draft`, `failed`, or `skipped`), so Put back
   * gives a ticked-out email back ticked out. An entry removed with no email written, or before this was kept, has none.
   */
  removedFrom?: OutboxStatus;
}

/**
 * A line that takes an address back to having no entry at all, as if the outbox had never held it. It carries a `removed`
 * status with an empty subject and body as well: code from before this line existed passes over a line with no status, so the
 * line before it (a draft, say) would stand again there, and that code's Send all would send it. A `removed` status it never
 * sends and never writes over.
 */
interface ClearedLine {
  address: string;
  cleared: true;
  status: 'removed';
  subject: '';
  body: '';
  at: string;
}

/**
 * `data/email-outbox.jsonl`: the emails written for the addresses found in job descriptions, one line per change, the latest
 * line of an address being its state. A `cleared` line forgets the address (a removed address with no email, put back, so the
 * next Write emails writes it). The addresses are third parties' contact details: they stay in this file and the dashboard,
 * are never sent to an AI service, and the log only counts them.
 */
export class OutboxStore {
  constructor(
    private readonly path: string,
    private readonly log: Logger,
  ) {}

  /** Each address's latest line, in the order the addresses first appeared (since a `cleared` line, if any). */
  async latest(): Promise<Map<string, OutboxEntry>> {
    const lines = await readJsonl<OutboxEntry | ClearedLine>(this.path, (_line, lineNumber) => this.log.warn(`email-outbox: skipped a line that does not parse (line ${lineNumber})`));
    const latest = new Map<string, OutboxEntry>();
    for (const line of lines) {
      if (line === null || typeof line !== 'object' || typeof line.address !== 'string') continue;
      const address = line.address.toLowerCase();
      if ('cleared' in line && line.cleared === true) {
        latest.delete(address);
        continue;
      }
      if (!('status' in line) || typeof line.status !== 'string') continue;
      latest.set(address, { ...line, address });
    }
    return latest;
  }

  /**
   * Forgets the address: from this line on it has no entry, so it reads as one with no email written. The line reads as
   * removed, never as sendable, to code that does not know `cleared` (see ClearedLine).
   */
  async clear(address: string, at: Date = new Date()): Promise<void> {
    const line: ClearedLine = { address: address.toLowerCase(), cleared: true, status: 'removed', subject: '', body: '', at: at.toISOString() };
    await appendJsonl(this.path, line);
  }

  /** Writes the address's new state as a whole line, stamped now. */
  async put(entry: OutboxEntry, at: Date = new Date()): Promise<OutboxEntry> {
    const line: OutboxEntry = { ...entry, address: entry.address.toLowerCase(), at: at.toISOString() };
    await appendJsonl(this.path, line);
    return line;
  }
}
