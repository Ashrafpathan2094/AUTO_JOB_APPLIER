import type { Logger } from '../core/logger';
import type { ContactSite } from '../core/types';
import { appendJsonl, readJsonl } from './jsonl';

/** The file in the data folder that keeps the WhatsApp messages written for the numbers on the Phones page. */
export const WHATSAPP_OUTBOX_FILE = 'whatsapp-outbox.jsonl';

/**
 * Where one number's message stands: written and waiting (`draft`), left out by the owner (`skipped`), being sent (`sending`),
 * `sent`, nothing sent for sure (`failed`: the chat did not open, the box was not found; a later Send tries again),
 * `not_on_whatsapp` (WhatsApp said so; never tried again), `unknown` (Send was pressed and nothing showed it went, or the dashboard
 * stopped then: it may have gone, so it is never sent again), or `removed` (taken off the messaging by the owner: no message is
 * written to it and none sent; one written before keeps its text, and a number removed with none has an empty text).
 */
export type WhatsAppStatus = 'draft' | 'skipped' | 'sending' | 'sent' | 'failed' | 'not_on_whatsapp' | 'unknown' | 'removed';

/** Whether the resume went with a sent message: it did, it did not (`resumeError` says why), or none was asked for. */
export type ResumeResult = 'sent' | 'failed' | 'off';

/** One number's message, as its latest line in the outbox says. */
export interface WhatsAppEntry {
  /** The number: a `+`, the country code, and the digits. One message per number, ever. */
  number: string;
  status: WhatsAppStatus;
  /** The message; empty on a number removed before any was written. */
  text: string;
  /** The job the message was written for (a LinkedIn job's or a LinkedIn post's, with `linkedin` and the job's id or the post's id). */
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
  /** Why a send failed or is unknown, in one line. */
  error?: string;
  /** On a sent message, whether the resume went with it. */
  resume?: ResumeResult;
  resumeError?: string;
  /** On a removed entry, the state its message had when the number was removed (`draft`, `failed`, or `skipped`), so Put back restores it. */
  removedFrom?: WhatsAppStatus;
}

/**
 * A line that takes a number back to having no entry, as if the outbox had never held it. It carries a `removed` status and an
 * empty text as well, so a reader that does not know `cleared` sees a number that is never sent.
 */
interface ClearedLine {
  number: string;
  cleared: true;
  status: 'removed';
  text: '';
  at: string;
}

/**
 * `data/whatsapp-outbox.jsonl`: the messages written for the numbers on the Phones page, one line per change, the latest line of a
 * number being its state. The numbers are third parties' contact details: they stay in this file and the dashboard, are never sent
 * to an AI service, and the log only counts them.
 */
export class WhatsAppOutboxStore {
  constructor(
    private readonly path: string,
    private readonly log: Logger,
  ) {}

  /** Each number's latest line, in the order the numbers first appeared (since a `cleared` line, if any). */
  async latest(): Promise<Map<string, WhatsAppEntry>> {
    const lines = await readJsonl<WhatsAppEntry | ClearedLine>(this.path, (_line, lineNumber) => this.log.warn(`whatsapp-outbox: skipped a line that does not parse (line ${lineNumber})`));
    const latest = new Map<string, WhatsAppEntry>();
    for (const line of lines) {
      if (line === null || typeof line !== 'object' || typeof line.number !== 'string') continue;
      if ('cleared' in line && line.cleared === true) {
        latest.delete(line.number);
        continue;
      }
      if (!('status' in line) || typeof line.status !== 'string') continue;
      latest.set(line.number, { ...line, text: typeof line.text === 'string' ? line.text : '' });
    }
    return latest;
  }

  /** Forgets the number: from this line on it has no entry, so it reads as one with no message written. */
  async clear(number: string, at: Date = new Date()): Promise<void> {
    const line: ClearedLine = { number, cleared: true, status: 'removed', text: '', at: at.toISOString() };
    await appendJsonl(this.path, line);
  }

  /** Writes the number's new state as a whole line, stamped now. */
  async put(entry: WhatsAppEntry, at: Date = new Date()): Promise<WhatsAppEntry> {
    const line: WhatsAppEntry = { ...entry, at: at.toISOString() };
    await appendJsonl(this.path, line);
    return line;
  }
}
