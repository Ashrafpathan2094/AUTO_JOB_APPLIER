import { readFile } from 'node:fs/promises';
import { normalizeLink, type FoundContact } from '../core/jd-contacts';
import type { Logger } from '../core/logger';
import type { ContactSite } from '../core/types';
import { isSiteId } from '../portals/sites';
import { appendJsonl } from './jsonl';

/** One link or address found in one job's description, written the first time that job showed it (spec section 9). */
export interface JdContactLine {
  kind: 'link' | 'email';
  value: string;
  text?: string;
  /** The site the job is on, or `linkedin` for a LinkedIn post (its `jobId` the post's id). */
  site: ContactSite;
  jobId: string;
  title: string;
  company: string;
  /** `<site>:<jobId>`, the id of the job's records. */
  applicationId: string;
  /** When it was found. */
  at: string;
}

const keyOf = (line: Pick<JdContactLine, 'site' | 'jobId' | 'kind' | 'value'>): string => `${line.site}|${line.jobId}|${line.kind}|${line.value}`;

/** True for a site the contacts come from: one of the sites, or LinkedIn's posts. */
const isContactSite = (value: unknown): value is ContactSite => typeof value === 'string' && (isSiteId(value) || value === 'linkedin');

/**
 * A line with its link as the address a browser makes of it (normalizeLink), as lines written before links were kept that way
 * are read too; undefined for a link that is no http or https address. Email lines, and lines whose other fields are not as
 * written (left to the readers' own checks), come back as they are.
 */
function withParsedLink(line: JdContactLine): JdContactLine | undefined {
  if (line === null || typeof line !== 'object' || line.kind !== 'link' || typeof line.value !== 'string') return line;
  const value = normalizeLink(line.value);
  if (value === undefined) return undefined;
  return value === line.value ? line : { ...line, value };
}

/**
 * `data/jd-contacts.jsonl`: the links and email addresses in the job descriptions the tool reads. Each site, job, kind, and value
 * is written once, a link as its parsed address. The addresses are third parties' contact details: they stay in this file, are
 * never sent to an AI service, and the log only counts them.
 */
export class JdContactsStore {
  private keys?: Set<string>;

  constructor(
    private readonly path: string,
    private readonly log: Logger,
  ) {}

  /**
   * Every line, a link as its parsed address. A line that does not parse, or that is no object naming a site the contacts come
   * from, is left out with a warning that names only its line number.
   */
  async readAll(): Promise<JdContactLine[]> {
    let text: string;
    try {
      text = await readFile(this.path, 'utf8');
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code === 'ENOENT') return [];
      throw err;
    }
    const lines: JdContactLine[] = [];
    // Read here rather than with readJsonl, so a line that parses but does not fit is named by its own line number too.
    text.split('\n').forEach((raw, index) => {
      if (raw.trim() === '') return;
      let parsed: unknown;
      try {
        parsed = JSON.parse(raw);
      } catch {
        this.log.warn(`jd-contacts: skipped a line that does not parse (line ${index + 1})`);
        return;
      }
      if (parsed === null || typeof parsed !== 'object' || !isContactSite((parsed as { site?: unknown }).site)) {
        this.log.warn(`jd-contacts: skipped a line that does not fit (line ${index + 1})`);
        return;
      }
      const line = withParsedLink(parsed as JdContactLine);
      if (line !== undefined) lines.push(line);
    });
    return lines;
  }

  /**
   * Writes what the job's description (or the LinkedIn post) held that this file does not have yet, and says how many of each
   * kind it wrote. A run's JobRef is such a job.
   */
  async record(job: { portal: ContactSite; id: string; title: string; company: string }, found: readonly FoundContact[], at: string): Promise<{ links: number; emails: number }> {
    if (this.keys === undefined) this.keys = new Set((await this.readAll()).map(keyOf));
    const written = { links: 0, emails: 0 };
    for (const contact of found) {
      const value = contact.kind === 'link' ? normalizeLink(contact.value) : contact.value;
      if (value === undefined) continue;
      const line: JdContactLine = {
        kind: contact.kind,
        value,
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
