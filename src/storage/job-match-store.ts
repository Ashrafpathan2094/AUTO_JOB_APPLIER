import type { Logger } from '../core/logger';
import type { JobMatch, PortalId } from '../core/types';
import { appendJsonl, readJsonl } from './jsonl';

/** The file in the data folder that keeps every job's match score. */
export const JOB_MATCH_FILE = 'job-matches.jsonl';

/** One job's match score, a line of `data/job-matches.jsonl`. */
export interface JobMatchLine extends JobMatch {
  /** `<site>:<jobId>`, the id of the job's records. */
  applicationId: string;
  portal: PortalId;
  jobId: string;
  /** A hash of the resume text the score was made from; a score is reused only while the resume text still hashes the same. */
  resumeHash: string;
  runId: string;
  at: string;
}

const PORTALS: ReadonlySet<string> = new Set(['naukri', 'indeed', 'wellfound']);

function isStringArray(value: unknown): boolean {
  return Array.isArray(value) && value.every((item) => typeof item === 'string');
}

function isLine(value: unknown): value is JobMatchLine {
  if (value === null || typeof value !== 'object') return false;
  const line = value as Record<string, unknown>;
  return (
    typeof line.applicationId === 'string' &&
    typeof line.portal === 'string' &&
    PORTALS.has(line.portal) &&
    typeof line.jobId === 'string' &&
    typeof line.score === 'number' &&
    Number.isFinite(line.score) &&
    typeof line.summary === 'string' &&
    (line.met === undefined || isStringArray(line.met)) &&
    (line.gaps === undefined || isStringArray(line.gaps)) &&
    typeof line.provider === 'string' &&
    typeof line.model === 'string' &&
    typeof line.resumeHash === 'string' &&
    typeof line.runId === 'string' &&
    typeof line.at === 'string'
  );
}

/** `data/job-matches.jsonl`: each time the AI scored a job's description against the resume, and the score it gave. */
export class JobMatchStore {
  constructor(
    private readonly path: string,
    private readonly log: Logger,
  ) {}

  /** Every score, in the order made; lines that do not parse or do not fit are left out with a warning. */
  async readAll(): Promise<JobMatchLine[]> {
    const lines = await readJsonl<unknown>(this.path, (_line, lineNumber) =>
      this.log.warn(`job-matches: skipped a line that does not parse (line ${lineNumber})`),
    );
    const matches: JobMatchLine[] = [];
    lines.forEach((line, index) => {
      if (isLine(line)) matches.push(line);
      else this.log.warn(`job-matches: skipped a line that does not fit (line ${index + 1})`);
    });
    return matches;
  }

  /** The newest score for each job by `<site>:<jobId>`: the last line in the file. */
  async latestById(): Promise<Map<string, JobMatchLine>> {
    const latest = new Map<string, JobMatchLine>();
    for (const line of await this.readAll()) latest.set(line.applicationId, line);
    return latest;
  }

  async append(line: JobMatchLine): Promise<void> {
    await appendJsonl(this.path, line);
  }
}
