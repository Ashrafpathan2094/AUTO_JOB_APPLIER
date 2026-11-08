import { isRecord } from '../core/json-fields';
import type { Logger } from '../core/logger';
import type { NaukriStatusEntry, PortalId, StatusSnapshot as NaukriStatusSnapshot } from '../core/types';
import { appendJsonl, readJsonl } from './jsonl';

const statusesKey = (statuses: NaukriStatusEntry[]): string => JSON.stringify(statuses.map((s) => [s.id, s.value, s.at]));

/** True when two status lists hold the same entries in the same order. */
export function sameStatuses(a: NaukriStatusEntry[], b: NaukriStatusEntry[]): boolean {
  return statusesKey(a) === statusesKey(b);
}

const MATCHING_KEYS = ['industry', 'experience', 'functionalArea', 'keySkills', 'earlyApplicant', 'location'] as const;

/** True when two match details say the same: both missing, or every part the same. */
function sameMatching(a: NaukriStatusSnapshot['matching'], b: NaukriStatusSnapshot['matching']): boolean {
  if (a === undefined || b === undefined) return a === b;
  return MATCHING_KEYS.every((key) => a[key] === b[key]);
}

/**
 * True when `next` says nothing the newest line `current` does not: the same statuses, openness, score, applicant count,
 * match rating, match details, title, and company. A title or company that changed gets a line too, so names read wrongly
 * once are put right by the next sync (Indeed's My jobs names carried a screen-reader note until 2026-11-08). Anything else
 * about an application (its activity note) is not worth a line of its own.
 */
function sameState(current: NaukriStatusSnapshot, next: NaukriStatusSnapshot): boolean {
  return (
    current.title === next.title &&
    current.company === next.company &&
    sameStatuses(current.statuses, next.statuses) &&
    current.isOpen === next.isOpen &&
    current.arsScore === next.arsScore &&
    current.totalApplicants === next.totalApplicants &&
    current.matchScore === next.matchScore &&
    sameMatching(current.matching, next.matching)
  );
}

/** Names a sync writes when the page held none to read: Indeed's My jobs reader gives these two, Wellfound's an empty one. */
const PLACEHOLDER_NAMES: ReadonlySet<string> = new Set(['', 'untitled job', 'unknown']);
/** A name that says nothing: a placeholder, or no text at all (an old or hand-edited line without one). */
const isPlaceholderName = (name: unknown): boolean => typeof name !== 'string' || PLACEHOLDER_NAMES.has(name.trim().toLowerCase());

/** `next` with the newest line's title or company kept wherever `next` read only a placeholder: a bad read never replaces a good name. */
function withKnownNames(current: NaukriStatusSnapshot, next: NaukriStatusSnapshot): NaukriStatusSnapshot {
  return {
    ...next,
    ...(isPlaceholderName(next.title) && !isPlaceholderName(current.title) ? { title: current.title } : {}),
    ...(isPlaceholderName(next.company) && !isPlaceholderName(current.company) ? { company: current.company } : {}),
  };
}

/** Only lines the store can compare: a job id and a list of status entries. */
function isSnapshot(value: unknown): value is NaukriStatusSnapshot {
  return (
    isRecord(value) &&
    typeof value.jobId === 'string' &&
    value.jobId !== '' &&
    Array.isArray(value.statuses) &&
    value.statuses.every(isRecord)
  );
}

function newestByJob(snapshots: NaukriStatusSnapshot[]): Map<string, NaukriStatusSnapshot> {
  const newest = new Map<string, NaukriStatusSnapshot>();
  // The file is only ever appended to, so a later line is a newer one.
  for (const snapshot of snapshots) newest.set(snapshot.jobId, snapshot);
  return newest;
}

/** What a site says about each application (`naukri-status.jsonl`, `indeed-status.jsonl`), as a log of changes, one store per file. */
export class StatusStore {
  constructor(
    private readonly path: string,
    private readonly log?: Logger,
  ) {}

  /**
   * Writes the snapshot, with the newest line's title and company kept wherever it read only a placeholder (see
   * `withKnownNames`), unless it then says what that newest line already says (see `sameState`). Resolves with whether a line
   * was written. The file is read afresh each time, so the answer holds even when another process has added
   * lines since the store was made.
   */
  async append(snapshot: NaukriStatusSnapshot): Promise<boolean> {
    const newest = newestByJob(await this.read(false)).get(snapshot.jobId);
    const named = newest ? withKnownNames(newest, snapshot) : snapshot;
    if (newest && sameState(newest, named)) return false;
    await appendJsonl(this.path, named);
    return true;
  }

  async readAll(): Promise<NaukriStatusSnapshot[]> {
    return this.read(true);
  }

  /** The newest snapshot of each job, by job id. */
  async latestByJob(): Promise<Map<string, NaukriStatusSnapshot>> {
    return newestByJob(await this.readAll());
  }

  /** `report` is false for the read inside `append`, which would otherwise repeat the same warning for every job of a sync. */
  private async read(report: boolean): Promise<NaukriStatusSnapshot[]> {
    const all = await readJsonl<unknown>(this.path, (_line, lineNumber) => {
      if (report) this.log?.warn(`skipping malformed line ${lineNumber} in ${this.path}`);
    });
    const valid = all.filter(isSnapshot);
    if (report && valid.length < all.length) this.log?.warn(`skipping ${all.length - valid.length} unusable snapshots in ${this.path}`);
    return valid;
  }
}

/** The name the Naukri code has always used for the store of its own file. */
export { StatusStore as NaukriStatusStore };

/** The file a site's statuses are kept in, in the data folder: `naukri-status.jsonl`, `indeed-status.jsonl`. */
export function statusFileName(site: PortalId): string {
  return `${site}-status.jsonl`;
}
