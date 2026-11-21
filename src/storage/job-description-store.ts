import { createHash } from 'node:crypto';
import { mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises';
import { dirname, join, relative, sep } from 'node:path';
import { isRecord } from '../core/json-fields';
import type { Logger } from '../core/logger';
import type { JobRef } from '../core/types';
import { isSiteId } from '../portals/sites';
import { MAX_JD_TEXT_CHARS } from './jd-text-store';

/** The folder in the data folder that keeps each scored job's description, a file per job in its site's own folder. */
export const JOB_DESCRIPTIONS_DIR = 'job-descriptions';

/** What one kept description's file holds. */
export interface KeptDescription {
  /** `<site>:<jobId>`, the id of the job's records. */
  applicationId: string;
  title: string;
  company: string;
  url: string;
  /** When it was kept, as ISO text: the time of the score it was read for. */
  at: string;
  text: string;
}

/**
 * A job id that can name its file as it is. Lower case only, since Windows file names ignore case: `ABC` and `abc` would
 * share one file. Every name starts `j-`, so no id names a device such as `con`.
 */
const PLAIN_JOB_ID = /^[a-z0-9_-]{1,120}$/;

/** This process's writes so far, so two writes at once in one process never share a temp file. */
let writes = 0;

/**
 * The file that keeps a job's description: `<dir>/<site>/j-<job id>.json` for a plain job id, else `<dir>/<site>/h-<the first 32
 * hex characters of the job id's SHA-256>.json`, so no job id can name a file outside its site's folder. The hash reads the id's
 * UTF-16 code units as they are: as UTF-8, every lone surrogate would become U+FFFD, and such ids would share one file.
 * Undefined for an id that is not `<site>:<job id>` with a known site and a job id.
 */
export function descriptionFile(dir: string, applicationId: string): string | undefined {
  const colon = applicationId.indexOf(':');
  if (colon < 0) return undefined;
  const site = applicationId.slice(0, colon);
  const jobId = applicationId.slice(colon + 1);
  if (!isSiteId(site) || jobId === '') return undefined;
  const name = PLAIN_JOB_ID.test(jobId) ? `j-${jobId}` : `h-${createHash('sha256').update(Buffer.from(jobId, 'utf16le')).digest('hex').slice(0, 32)}`;
  return join(dir, site, `${name}.json`);
}

/**
 * `data/job-descriptions/<site>/`: the description of each job a run scored, as the site gave it, with the job's title, company,
 * and link, for the dashboard's detail panel. One file per job; a job scored again has its file written again.
 */
export class JobDescriptionStore {
  constructor(
    private readonly dir: string,
    private readonly log: Logger,
  ) {}

  /** Keeps the job's description, cut at MAX_JD_TEXT_CHARS, in place of any kept before. False for an empty text. */
  async keep(job: Pick<JobRef, 'portal' | 'id' | 'title' | 'company' | 'url'>, text: string, at: string): Promise<boolean> {
    const trimmed = text.trim();
    if (trimmed === '') return false;
    const applicationId = `${job.portal}:${job.id}`;
    const file = descriptionFile(this.dir, applicationId);
    if (file === undefined) return false;
    const kept: KeptDescription = { applicationId, title: job.title, company: job.company, url: job.url, at, text: trimmed.slice(0, MAX_JD_TEXT_CHARS) };
    await mkdir(dirname(file), { recursive: true });
    // Written beside the file under a name of this process and this write, and moved over it, so the dashboard never reads half
    // of one and two writes never share a temp file.
    writes += 1;
    const temp = `${file}.${process.pid}-${writes}.tmp`;
    let moved = false;
    try {
      await writeFile(temp, JSON.stringify(kept), 'utf8');
      await rename(temp, file);
      moved = true;
    } finally {
      // A write or move that failed leaves no temp file behind.
      if (!moved) await rm(temp, { force: true }).catch(() => {});
    }
    return true;
  }

  /** The job's kept description, or null when none is kept or its file cannot be read as one. */
  async read(applicationId: string): Promise<KeptDescription | null> {
    const file = descriptionFile(this.dir, applicationId);
    if (file === undefined) return null;
    // The log names the file, never the id asked for: a file name is only a plain job id or a hash.
    const name = `${JOB_DESCRIPTIONS_DIR}/${relative(this.dir, file).split(sep).join('/')}`;
    let parsed: unknown;
    try {
      parsed = JSON.parse(await readFile(file, 'utf8'));
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code === 'ENOENT') return null;
      if (!(err instanceof SyntaxError)) throw err;
      this.log.warn(`${name} does not parse, so its description is not shown`);
      return null;
    }
    if (!isRecord(parsed) || typeof parsed.text !== 'string') {
      this.log.warn(`${name} holds no description text, so none is shown`);
      return null;
    }
    const field = (value: unknown): string => (typeof value === 'string' ? value : '');
    return { applicationId, title: field(parsed.title), company: field(parsed.company), url: field(parsed.url), at: field(parsed.at), text: parsed.text };
  }
}
