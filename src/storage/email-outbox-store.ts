import type { Logger } from '../core/logger';
import type { PortalId } from '../core/types';
import { appendJsonl, readJsonl } from './jsonl';

/**
 * Where one address's email stands: written and waiting (`draft`), left out by the owner (`skipped`), being sent (`sending`),
 * `sent`, refused by Gmail for now (`failed`, tried again on the next Send all), refused for good (`rejected`: Gmail said the
 * address cannot take mail, or it is not one plain address; never tried again), or `unknown` (the connection was lost while
 * it was being sent, or the dashboard stopped then: it may have gone out, so it is never sent again).
 */
export type OutboxStatus = 'draft' | 'skipped' | 'sending' | 'sent' | 'failed' | 'rejected' | 'unknown';

/** One address's email, as its latest line in the outbox says. */
export interface OutboxEntry {
  /** The recipient, in lower case: one email per address, ever. */
  address: string;
  status: OutboxStatus;
  subject: string;
  body: string;
  /** The job the email was written for. */
  site?: PortalId;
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
}

/**
 * `data/email-outbox.jsonl`: the emails written for the addresses found in job descriptions, one line per change, the latest
 * line of an address being its state. The addresses are third parties' contact details: they stay in this file and the
 * dashboard, are never sent to an AI service, and the log only counts them.
 */
export class OutboxStore {
  constructor(
    private readonly path: string,
    private readonly log: Logger,
  ) {}

  /** Each address's latest line, in the order the addresses first appeared. */
  async latest(): Promise<Map<string, OutboxEntry>> {
    const lines = await readJsonl<OutboxEntry>(this.path, (_line, lineNumber) => this.log.warn(`email-outbox: skipped a line that does not parse (line ${lineNumber})`));
    const latest = new Map<string, OutboxEntry>();
    for (const line of lines) {
      if (line === null || typeof line !== 'object' || typeof line.address !== 'string' || typeof line.status !== 'string') continue;
      latest.set(line.address.toLowerCase(), { ...line, address: line.address.toLowerCase() });
    }
    return latest;
  }

  /** Writes the address's new state as a whole line, stamped now. */
  async put(entry: OutboxEntry, at: Date = new Date()): Promise<OutboxEntry> {
    const line: OutboxEntry = { ...entry, address: entry.address.toLowerCase(), at: at.toISOString() };
    await appendJsonl(this.path, line);
    return line;
  }
}
