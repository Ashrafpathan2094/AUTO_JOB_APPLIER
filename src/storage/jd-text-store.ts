import type { Logger } from '../core/logger';
import type { ContactSite } from '../core/types';
import { appendJsonl, readJsonl } from './jsonl';

/** The most of one description kept: enough for any real job description, and a bound on the file. */
export const MAX_JD_TEXT_CHARS = 20000;

interface JdTextLine {
  /** `<site>:<jobId>`, the id of the job's records. */
  applicationId: string;
  text: string;
  at: string;
}

/**
 * `data/jd-texts.jsonl`: the full text of each job description that held an email address or a phone number, written once per job,
 * so an email or a WhatsApp message to it can be written from the whole description (the records keep only a 600-character excerpt).
 */
export class JdTextStore {
  private ids?: Set<string>;

  constructor(
    private readonly path: string,
    private readonly log: Logger,
  ) {}

  /** Each job's description by `<site>:<jobId>`. */
  async readAll(): Promise<Map<string, string>> {
    const lines = await readJsonl<JdTextLine>(this.path, (_line, lineNumber) => this.log.warn(`jd-texts: skipped a line that does not parse (line ${lineNumber})`));
    const texts = new Map<string, string>();
    for (const line of lines) {
      if (line !== null && typeof line === 'object' && typeof line.applicationId === 'string' && typeof line.text === 'string') texts.set(line.applicationId, line.text);
    }
    return texts;
  }

  /** Keeps the job's description (or a LinkedIn post's text), unless one is kept already or it is empty. True when it wrote it. */
  async record(job: { portal: ContactSite; id: string }, text: string, at: string): Promise<boolean> {
    const applicationId = `${job.portal}:${job.id}`;
    const trimmed = text.trim();
    if (trimmed === '') return false;
    if (this.ids === undefined) this.ids = new Set((await this.readAll()).keys());
    if (this.ids.has(applicationId)) return false;
    await appendJsonl(this.path, { applicationId, text: trimmed.slice(0, MAX_JD_TEXT_CHARS), at } satisfies JdTextLine);
    this.ids.add(applicationId);
    return true;
  }
}
