import type { FoundContact } from '../core/jd-contacts';
import type { Logger } from '../core/logger';
import type { JobRef, PortalId } from '../core/types';
import { appendJsonl, readJsonl } from './jsonl';

/** One link or address found in one job's description, written the first time that job showed it (spec section 9). */
export interface JdContactLine {
  kind: 'link' | 'email';
  value: string;
  text?: string;
  site: PortalId;
  jobId: string;
  title: string;
  company: string;
  /** `<site>:<jobId>`, the id of the job's records. */
  applicationId: string;
  /** When it was found. */
  at: string;
}

const keyOf = (line: Pick<JdContactLine, 'site' | 'jobId' | 'kind' | 'value'>): string => `${line.site}|${line.jobId}|${line.kind}|${line.value}`;

/**
 * `data/jd-contacts.jsonl`: the links and email addresses in the job descriptions the tool reads. Each site, job, kind, and value
 * is written once. The addresses are third parties' contact details: they stay in this file, are never sent to an AI service,
 * and the log only counts them.
 */
export class JdContactsStore {
  private keys?: Set<string>;

  constructor(
    private readonly path: string,
    private readonly log: Logger,
  ) {}

  async readAll(): Promise<JdContactLine[]> {
    return readJsonl<JdContactLine>(this.path, (_line, lineNumber) => this.log.warn(`jd-contacts: skipped a line that does not parse (line ${lineNumber})`));
  }

  /** Writes what the job's description held that this file does not have yet, and says how many of each kind it wrote. */
  async record(job: JobRef, found: readonly FoundContact[], at: string): Promise<{ links: number; emails: number }> {
    if (this.keys === undefined) this.keys = new Set((await this.readAll()).map(keyOf));
    const written = { links: 0, emails: 0 };
    for (const contact of found) {
      const line: JdContactLine = {
        kind: contact.kind,
        value: contact.value,
        ...(contact.text === undefined ? {} : { text: contact.text }),
        site: job.portal,
        jobId: job.id,
        title: job.title,
        company: job.company,
        applicationId: `${job.portal}:${job.id}`,
        at,
      };
      const key = keyOf(line);
      if (this.keys.has(key)) continue;
      await appendJsonl(this.path, line);
      this.keys.add(key);
      if (contact.kind === 'link') written.links += 1;
      else written.emails += 1;
    }
    return written;
  }
}
