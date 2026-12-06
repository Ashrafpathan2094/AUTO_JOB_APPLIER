import { normalizeLink, withIndiaCode, type FoundContact } from '../core/jd-contacts';
import type { Logger } from '../core/logger';
import type { ContactSite } from '../core/types';
import { isSiteId } from '../portals/sites';
import { appendJsonl, readJsonl } from './jsonl';

/** One link, address, or phone number found in one job's description, written the first time that job showed it (spec section 9). */
export interface JdContactLine {
  kind: 'link' | 'email' | 'phone';
  value: string;
  /** For a link, the text the description showed for it; for a phone number, how it was written, when that is not the value. */
  text?: string;
  /** The site the job is on; `linkedin` is a LinkedIn job (its `jobId` LinkedIn's numeric job id) or a LinkedIn post (its `jobId` the post's id). */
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

/** True for a site the contacts come from: one of the sites, LinkedIn (its jobs and its posts) included. */
const isContactSite = (value: unknown): value is ContactSite => typeof value === 'string' && isSiteId(value);

/** A parsed line as a contact line when it is an object naming a site the contacts come from; its other fields are the readers' to check. */
const namingContactSite = (value: unknown): JdContactLine | undefined =>
  value !== null && typeof value === 'object' && isContactSite((value as { site?: unknown }).site) ? (value as JdContactLine) : undefined;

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
 * A line with its phone number read through withIndiaCode when it was kept with no country code (as lines written before such
 * numbers were taken as Indian are), so the pages and the de-duplication see one form of a number. A value with a `+`, and any
 * line that is no phone line or whose value is not as written, comes back as it is.
 */
function withIndiaPhone(line: JdContactLine): JdContactLine {
  if (line === null || typeof line !== 'object' || line.kind !== 'phone' || typeof line.value !== 'string' || !/^\d+$/.test(line.value)) return line;
  const value = withIndiaCode(line.value);
  return value === line.value ? line : { ...line, value };
}

/**
 * `data/jd-contacts.jsonl`: the links, email addresses, and phone numbers in the job descriptions the tool reads. Each site, job,
 * kind, and value is written once, a link as its parsed address. The addresses and numbers are third parties' contact details:
 * they stay in this file, are never sent to an AI service, and the log only counts them. A line of before phone numbers were
 * kept reads as it always did, and a phone number kept with no country code reads as withIndiaCode gives it.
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
    const lines = await readJsonl<JdContactLine>(this.path, (_line, lineNumber) => this.log.warn(`jd-contacts: skipped a line that does not parse (line ${lineNumber})`), {
      read: namingContactSite,
      onMisfit: (lineNumber) => this.log.warn(`jd-contacts: skipped a line that does not fit (line ${lineNumber})`),
    });
    return lines.flatMap((line) => {
      const parsed = withParsedLink(line);
      return parsed === undefined ? [] : [withIndiaPhone(parsed)];
    });
  }

  /**
   * Writes what the job's description (or the LinkedIn post) held that this file does not have yet, and says how many of each
   * kind it wrote. A run's JobRef is such a job.
   */
  async record(
    job: { portal: ContactSite; id: string; title: string; company: string },
    found: readonly FoundContact[],
    at: string,
  ): Promise<{ links: number; emails: number; phones: number }> {
    if (this.keys === undefined) this.keys = new Set((await this.readAll()).map(keyOf));
    const written = { links: 0, emails: 0, phones: 0 };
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
      else if (contact.kind === 'email') written.emails += 1;
      else written.phones += 1;
    }
    return written;
  }
}
