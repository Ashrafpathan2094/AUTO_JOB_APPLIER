import type { ProviderStateFile } from '../ai/provider-state';
import { redactContacts } from '../core/contacts';
import { jobGroupKey } from '../core/job-group';
import { normalizeText, questionKey } from '../core/question-key';
import {
  ANNOTATION_STAGES,
  type AnnotationStage,
  type AnswerSource,
  type ApplicationRecord,
  type ApplicationStatus,
  type MergedAnnotation,
  type NaukriStatusEntry,
  type PerformanceSnapshot,
  type PortalId,
  type QaRecord,
  type RunEvent,
  type RunFilters,
  type StatusSnapshot,
} from '../core/types';
import type { ResumeState } from '../matching/resume-state';
import { hasRecruiterAction, naukriTimeMs, newestStatus } from '../portals/naukri/history-parse';
import { indiaDay, isSiteId, SITES } from '../portals/sites';
import { HEARTBEAT_INTERVAL_MS } from '../runner/heartbeat';
import { reasonKey } from '../runner/run';
import { annotationKey } from '../storage/annotation-store';
import { countAppliedByDay } from '../storage/application-store';
import type { CompanySiteOpen, CompanySiteResult } from '../storage/company-site-store';
import type { JobMatchLine } from '../storage/job-match-store';
import type { NaukriRefreshFacts, ProfileRefreshRecord, RefreshResult } from '../storage/profile-refresh-store';
import { flaggedAnswerKey } from '../storage/qa-store';
import type { RunState } from './records';
import { dayKeyOf, type DayKey } from './stats';
import { checkLoginCommand } from './sync-runner';

// Everything the dashboard shows is worked out here from the records read for one request. The functions are pure: no file
// is read, no clock is asked (the caller passes `now`), and no input is changed.

// ---------------------------------------------------------------------------------------------------------------------
// Calendar days

export const DAY_PATTERN = /^\d{4}-\d{2}-\d{2}$/;
const DAY_MS = 86_400_000;

/** True for a real calendar day written YYYY-MM-DD. */
export function isCalendarDay(text: string): boolean {
  if (!DAY_PATTERN.test(text)) return false;
  const [year, month, day] = text.split('-').map(Number);
  const date = new Date(Date.UTC(year, month - 1, day));
  return date.getUTCFullYear() === year && date.getUTCMonth() === month - 1 && date.getUTCDate() === day;
}

/** The day `count` days after `day` (before it, when negative). */
export function addDays(day: string, count: number): string {
  const [year, month, date] = day.split('-').map(Number);
  return new Date(Date.UTC(year, month - 1, date + count)).toISOString().slice(0, 10);
}

/** How many days `to` is after `from`; negative when it is before. */
export function daysBetween(from: string, to: string): number {
  const [fromYear, fromMonth, fromDay] = from.split('-').map(Number);
  const [toYear, toMonth, toDay] = to.split('-').map(Number);
  return Math.round((Date.UTC(toYear, toMonth - 1, toDay) - Date.UTC(fromYear, fromMonth - 1, fromDay)) / DAY_MS);
}

/** Every day from `from` to `to`, both included. */
export function listDays(from: string, to: string): string[] {
  const days: string[] = [];
  for (let offset = 0, last = daysBetween(from, to); offset <= last; offset += 1) days.push(addDays(from, offset));
  return days;
}

// ---------------------------------------------------------------------------------------------------------------------
// Small readers for values that came from a file or a reply. Anything of the wrong type is left out.

const textOrNull = (value: unknown): string | null => (typeof value === 'string' && value.trim() !== '' ? value.trim() : null);
const redactedOrNull = (value: unknown): string | null => {
  const text = textOrNull(value);
  return text === null ? null : redactContacts(text);
};
const numberOrNull = (value: unknown): number | null => (typeof value === 'number' && Number.isFinite(value) ? value : null);
const booleanOrNull = (value: unknown): boolean | null => (typeof value === 'boolean' ? value : null);

function stringList(value: unknown, limit = 100): string[] {
  if (!Array.isArray(value)) return [];
  return value.filter((item): item is string => typeof item === 'string' && item.trim() !== '').slice(0, limit);
}

/** An https address, or null: a link from a record is never passed on unless it is a secure web address. */
function httpsUrl(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  try {
    const url = new URL(value.trim());
    return url.protocol === 'https:' ? url.href : null;
  } catch {
    return null;
  }
}

// Contact details are replaced in every text a response carries (see redactContacts).
export { redactContacts };

const timeOf = (iso: string): number => Date.parse(iso);
/** The time of ISO text, or the lowest number for none or text that is no time, so it sorts before any real time. */
const timeOrLowest = (iso: string | null): number => {
  const time = iso === null ? Number.NaN : timeOf(iso);
  return Number.isNaN(time) ? Number.NEGATIVE_INFINITY : time;
};
const byNumber = (a: number, b: number): number => (a < b ? -1 : a > b ? 1 : 0);

// ---------------------------------------------------------------------------------------------------------------------
// Kinds and stages

/**
 * What a row is. An `application` was submitted. An `unknown` failed after its Apply click, so it may have gone through. A
 * `site_only` is an application the site lists that the tool did not make (only Naukri lists any today; the kind's old name,
 * `naukri_only`, is still read from links). A `failed` or `skipped` job is an attempt that did not submit anything; a
 * company-site job whose button for the company's site the tool pressed stays `skipped` though the site lists it (see
 * buildDataset).
 */
export type RowKind = 'application' | 'unknown' | 'site_only' | 'failed' | 'skipped';
export const ROW_KINDS: readonly RowKind[] = ['application', 'unknown', 'site_only', 'failed', 'skipped'];
/** The kinds that are real applications. The numbers, the funnel, the companies, and the pipeline count these. */
export const TRACKED_KINDS: readonly RowKind[] = ['application', 'unknown', 'site_only'];
const TRACKED: ReadonlySet<RowKind> = new Set(TRACKED_KINDS);

/** The kind of a tool's own record (never `site_only`). */
export function kindOfRecord(record: ApplicationRecord): Exclude<RowKind, 'site_only'> {
  if (record.status === 'applied') return 'application';
  if (record.status === 'failed') return record.submitAttempted === true ? 'unknown' : 'failed';
  return 'skipped';
}

export type Stage = AnnotationStage | 'unknown' | 'none';
/** The order stages are listed in, from the first to the last. */
export const STAGE_ORDER: readonly Stage[] = [...ANNOTATION_STAGES, 'unknown', 'none'];
const STAGE_SET: ReadonlySet<string> = new Set(STAGE_ORDER);
export const isStage = (value: string): value is Stage => STAGE_SET.has(value);
const ANNOTATION_STAGE_SET: ReadonlySet<string> = new Set(ANNOTATION_STAGES);

/** The furthest point of the funnel an application reached, whatever became of it after. */
export type Reached = 'none' | 'applied' | 'viewed' | 'shortlisted' | 'interview' | 'offer';
const REACHED_BY_RANK: readonly Reached[] = ['none', 'applied', 'viewed', 'shortlisted', 'interview', 'offer'];
const RANK: Record<Reached, number> = { none: 0, applied: 1, viewed: 2, shortlisted: 3, interview: 4, offer: 5 };
/** The funnel, from the first step to the last. */
export const FUNNEL_STAGES = ['applied', 'viewed', 'shortlisted', 'interview', 'offer'] as const;

// Naukri's words, Indeed's (Application viewed, Employer reached out, Not selected by employer, Interviewing, Offer received,
// Hired), and Wellfound's (Pending, Accepted: "the company has accepted the application and wants to continue with the
// screening process", Not Accepted, Rejected; help.wellfound.com/article/763-status-applications). Indeed's "Employer reached
// out" is the employer contacting you, so it is the shortlisted step, as Naukri's contacted statuses are.
const REJECTED = /reject|not shortlisted|not selected|not accepted|declined/i;
const CLOSED = /\bclosed\b/i;
const OFFER = /\boffer\b|\bhired\b/i;
const INTERVIEW = /interview/i;
const SHORTLISTED = /shortlist|contact|reached out|\baccepted\b/i;
const VIEWED = /viewed/i;

type StatusClass = 'rejected' | 'closed' | 'offer' | 'interview' | 'shortlisted' | 'viewed' | 'other';

/**
 * What a site's status text means. A rejection is tested first, so "Not shortlisted" or "Not selected" is not read as a step
 * forward, and an offer before an interview, so "Offer received after interview" is an offer.
 */
export function classifyStatus(value: string): StatusClass {
  if (REJECTED.test(value)) return 'rejected';
  if (CLOSED.test(value)) return 'closed';
  if (OFFER.test(value)) return 'offer';
  if (INTERVIEW.test(value)) return 'interview';
  if (SHORTLISTED.test(value)) return 'shortlisted';
  if (VIEWED.test(value)) return 'viewed';
  return 'other';
}

export interface StageResolution {
  /** Where the application stands now. */
  stage: Stage;
  /** The furthest funnel step it reached, counting what the owner set by hand. */
  reached: Reached;
  /** A status said the job closed. That is a note on the job, not a stage. */
  closed: boolean;
}

/**
 * Works out the stage of an application.
 * - The stage the owner set wins.
 * - Otherwise a rejection among the newest status ends it (`rejected`).
 * - Otherwise it is the furthest status reached: viewed, then shortlisted or contacted, then interview, then an offer; and
 *   `applied` when the application is known to have gone in (a tool application, one made outside the tool, or an unknown
 *   outcome that the site lists).
 * - An unknown outcome with no status from the site is `unknown`; an attempt that submitted nothing is `none`.
 * What was reached counts the owner's own interview and offer too, and a rejection or withdrawal does not undo it.
 */
export function resolveStage(input: { kind: RowKind; statuses: NaukriStatusEntry[]; manual: AnnotationStage | null }): StageResolution {
  const { kind, statuses, manual } = input;
  let progress = 0;
  let closed = false;
  for (const status of statuses) {
    switch (classifyStatus(status.value)) {
      case 'closed':
        closed = true;
        break;
      case 'offer':
        progress = Math.max(progress, RANK.offer);
        break;
      case 'interview':
        progress = Math.max(progress, RANK.interview);
        break;
      case 'shortlisted':
        progress = Math.max(progress, RANK.shortlisted);
        break;
      case 'viewed':
        progress = Math.max(progress, RANK.viewed);
        break;
      default:
        break;
    }
  }
  // The exit is read from the newest status that is not a closing note: a job closing after a rejection is still a rejection.
  const newest = newestStatus(statuses.filter((status) => classifyStatus(status.value) !== 'closed'));
  const rejected = newest !== undefined && classifyStatus(newest.value) === 'rejected';
  const manualRank = manual !== null && manual !== 'rejected' && manual !== 'withdrawn' ? RANK[manual] : 0;
  const reached = REACHED_BY_RANK[Math.max(TRACKED.has(kind) ? RANK.applied : 0, progress, manualRank)];

  let stage: Stage;
  if (manual !== null) stage = manual;
  else if (rejected) stage = 'rejected';
  else if (progress > 0) stage = REACHED_BY_RANK[progress];
  else if (kind === 'application' || kind === 'site_only') stage = 'applied';
  else if (kind === 'unknown') stage = statuses.length > 0 ? 'applied' : 'unknown';
  else stage = 'none';
  return { stage, reached, closed };
}

// ---------------------------------------------------------------------------------------------------------------------
// Rows

/** What the site says about an application, for any site with a sync: its newest status and every status it lists. */
export interface RowStatus {
  site: PortalId;
  /** The newest status, and when it happened. */
  text: string | null;
  at: string | null;
  /** Every status the site lists, oldest first. */
  history: Array<{ id: number; value: string; at: string }>;
}

/** Naukri's own extras about an application, beside its status: only Naukri reports these. */
export interface RowNaukri {
  isOpen: boolean | null;
  /** Naukri's own match between the profile and the job, 0 to 100. */
  arsScore: number | null;
  totalApplicants: number | null;
  /** LOW, MEDIUM, HIGH, or COMPLETE. */
  matchScore: string | null;
}

export interface RowAnnotation {
  stage: AnnotationStage | null;
  note: string | null;
  tags: string[];
  followUpAt: string | null;
  starred: boolean;
  /** When the owner marked that they applied to the job by hand, or null. */
  appliedByHandAt: string | null;
  /** When the owner discarded the skipped job, or null. A job is discarded or applied by hand, never both. */
  discardedAt: string | null;
}

/** An annotation as the owner left it, with the keys of the answers flagged as wrong and when it was last changed. */
export interface AnnotationView extends RowAnnotation {
  wrongQa: string[];
  at: string | null;
}

export interface RowJob {
  skills: { preferred: string[]; other: string[] } | null;
  tags: string[];
  salaryText: string | null;
  experienceText: string | null;
  workMode: string | null;
  employmentType: string | null;
  logoUrl: string | null;
  vacancy: number | null;
  applyCount: number | null;
  viewCount: number | null;
}

export interface Row {
  /** The application id, for example `naukri:123456`. */
  id: string;
  portal: PortalId;
  jobId: string;
  title: string;
  company: string;
  location: string | null;
  /** The job's page, only when it is an https address. */
  url: string | null;
  /** When the application was made: the tool's record time, or for a row the tool did not make its first status. */
  appliedAt: string;
  /**
   * False when nothing says when the application was made: a row a site lists that the tool did not make, whose first status
   * is dated no earlier than the first sync that listed it (Indeed's My jobs shows no dates, so its sync dates each status by
   * the sync that first saw it). `appliedAt` is then when the tool first heard of it; the per-day figures leave the row out,
   * and so does any date range with a start, while All time counts it.
   */
  appliedDateKnown: boolean;
  runId: string | null;
  dryRun: boolean | null;
  kind: RowKind;
  /** The status of the tool's own record. Null for a Naukri-only row. */
  botStatus: ApplicationStatus | null;
  reason: string | null;
  submitAttempted: boolean | null;
  questionsAsked: number;
  sources: Record<AnswerSource, number>;
  /** The question the application stopped at, when it failed because no tier could answer one. */
  blockedBy: { text: string; type: string; options: string[] | null } | null;
  /**
   * The AI's score of the resume against the job, 0 to 100, and its one-line reason, when a run scored it: the newest line of
   * the scores file (job-matches.jsonl) for the job, else the match on its record. `at` is when the score was made (null for one
   * read from a record), and `stale` is true when it was made from an earlier resume text than the one the AI reads now.
   */
  match: { score: number; summary: string; at: string | null; stale: boolean } | null;
  stage: Stage;
  reached: Reached;
  closed: boolean;
  /** The site lists a status beyond Applied or Application Sent. */
  recruiterAction: boolean;
  /** What the site says about the application, once a sync has read it. Null when no sync has listed it. */
  status: RowStatus | null;
  /** Naukri's own extras (match, applicants, openness), for a Naukri row a sync has read; null otherwise. */
  naukri: RowNaukri | null;
  annotation: RowAnnotation | null;
  job: RowJob;
}

/** Everything known about one job, and the row made from it. */
export interface JobEntry {
  row: Row;
  /** Every record of the tool for the job, oldest first. */
  attempts: ApplicationRecord[];
  /** The newest record, which stands for the job. */
  record?: ApplicationRecord;
  /** Every Naukri snapshot of the job, oldest first. */
  snapshots: StatusSnapshot[];
  annotation?: MergedAnnotation;
  /** Every time a run opened the job's company site through the job site's own button, oldest first; empty when none has. */
  companySiteOpens: CompanySiteOpen[];
  /** The scores file's newest line for the job, when the row's match is made from it. */
  matchLine?: JobMatchLine;
}

/** What the records of one request add up to. */
export interface Dataset {
  /** One row for every job, whatever its kind, in no particular order. */
  rows: Row[];
  /** The entries by application id. */
  byId: ReadonlyMap<string, JobEntry>;
  /** The records of the tool, all of them. */
  records: ApplicationRecord[];
  /** The answers given, all of them. */
  qa: QaRecord[];
  /** The answers given to each application, in the order they were asked. */
  qaByApplication: ReadonlyMap<string, QaRecord[]>;
  /** The answers the owner flagged as wrong, as `applicationId|questionKey`. */
  flagged: ReadonlySet<string>;
  dayKey: DayKey;
  /** Today's date in the dashboard's time zone. */
  today: string;
  now: Date;
}

export interface DashboardData {
  records: ApplicationRecord[];
  qa: QaRecord[];
  snapshots: StatusSnapshot[];
  annotations: ReadonlyMap<string, MergedAnnotation>;
  /** Every company-site job the runs opened on its own site (company-site-opens.jsonl), in the order made. */
  companySiteOpens: readonly CompanySiteOpen[];
  /** The newest score of each job (job-matches.jsonl), by application id. */
  matches: ReadonlyMap<string, JobMatchLine>;
  /**
   * The hash of the resume text the AI reads now, as a run works it out; a score made from another text is from an earlier
   * resume. Null when the profile cannot be read, and then no score is taken as from an earlier one.
   */
  resumeHash: string | null;
}

/**
 * A time from Naukri as ISO text in UTC. Naukri words its status times as text such as "2026-10-30 17:20:11", which is Indian
 * Standard Time (UTC+05:30) whatever zone this machine is in and whatever `DashboardDeps.timeZone` says: that setting decides
 * which calendar day a time falls on, not what the time is. A time already in ISO form comes out as it went in. Empty when the
 * text is no time at all, or a date before 2000, a placeholder and not something that happened. The store keeps Naukri's own
 * text; every time the API returns is made here (see `naukriTimeMs`).
 */
function isoTime(text: unknown): string {
  if (typeof text !== 'string') return '';
  const time = naukriTimeMs(text);
  return Number.isNaN(time) ? '' : new Date(time).toISOString();
}

const isoStatuses = (statuses: NaukriStatusEntry[]): NaukriStatusEntry[] =>
  statuses.map((entry) => ({ ...entry, at: isoTime(entry.at) }));

function sortedStatuses(statuses: NaukriStatusEntry[]): NaukriStatusEntry[] {
  // Dated entries first, oldest first, with equal times in the order of their ids (as newestStatus has it, so the last of the
  // list is the newest); an entry whose date cannot be read keeps its place after them.
  return statuses
    .map((entry, index) => ({ entry, index, time: timeOf(entry.at), id: Number.isFinite(entry.id) ? entry.id : 0 }))
    .sort((a, b) => {
      const aKnown = !Number.isNaN(a.time);
      const bKnown = !Number.isNaN(b.time);
      if (aKnown && bKnown) return a.time - b.time || a.id - b.id || a.index - b.index;
      if (aKnown !== bKnown) return aKnown ? -1 : 1;
      return a.index - b.index;
    })
    .map(({ entry }) => entry);
}

function firstStatusTime(statuses: NaukriStatusEntry[]): string | undefined {
  let first: number | undefined;
  for (const { at } of statuses) {
    const time = timeOf(at);
    if (!Number.isNaN(time) && (first === undefined || time < first)) first = time;
  }
  return first === undefined ? undefined : new Date(first).toISOString();
}

function cleanAnnotation(merged: MergedAnnotation | undefined): AnnotationView {
  const stage = textOrNull(merged?.stage);
  const followUpAt = textOrNull(merged?.followUpAt);
  return {
    stage: stage !== null && ANNOTATION_STAGE_SET.has(stage) ? (stage as AnnotationStage) : null,
    note: textOrNull(merged?.note),
    tags: stringList(merged?.tags, 12),
    followUpAt: followUpAt !== null && isCalendarDay(followUpAt) ? followUpAt : null,
    starred: merged?.starred === true,
    appliedByHandAt: isoOrNull(merged?.appliedByHandAt),
    discardedAt: isoOrNull(merged?.discardedAt),
    wrongQa: stringList(merged?.wrongQa, 500),
    at: textOrNull(merged?.at),
  };
}

/** The annotation as the owner left it. Every field is there; one that is not set is null, false, or empty. */
export const annotationView = (merged: MergedAnnotation | undefined): AnnotationView => cleanAnnotation(merged);

function rowAnnotation(merged: MergedAnnotation | undefined): RowAnnotation | null {
  const { stage, note, tags, followUpAt, starred, appliedByHandAt, discardedAt } = cleanAnnotation(merged);
  const empty = stage === null && note === null && tags.length === 0 && followUpAt === null && !starred && appliedByHandAt === null && discardedAt === null;
  return empty ? null : { stage, note, tags, followUpAt, starred, appliedByHandAt, discardedAt };
}

function rowJob(job: Partial<ApplicationRecord['job']> | undefined, fallbackLogo: string | undefined): RowJob {
  const skills = job?.skills;
  return {
    skills: skills ? { preferred: stringList(skills.preferred, 60), other: stringList(skills.other, 60) } : null,
    tags: stringList(job?.tags, 30),
    salaryText: textOrNull(job?.salaryText),
    experienceText: textOrNull(job?.experienceText),
    workMode: textOrNull(job?.workMode),
    employmentType: textOrNull(job?.employmentType),
    logoUrl: httpsUrl(job?.logoUrl) ?? httpsUrl(fallbackLogo),
    vacancy: numberOrNull(job?.vacancy),
    applyCount: numberOrNull(job?.applyCount),
    viewCount: numberOrNull(job?.viewCount),
  };
}

function countSources(answers: readonly QaRecord[]): Record<AnswerSource, number> {
  const sources: Record<AnswerSource, number> = { ai: 0, rule: 0, cache: 0, human: 0, guess: 0, note: 0 };
  for (const { answer } of answers) if (Object.hasOwn(sources, answer.source)) sources[answer.source] += 1;
  return sources;
}

function rowBlockedBy(record: ApplicationRecord | undefined): Row['blockedBy'] {
  const blocked = record?.blockedBy;
  if (blocked === undefined || blocked === null || typeof blocked.text !== 'string' || typeof blocked.type !== 'string') return null;
  const options = stringList(blocked.options, 100).map(redactContacts);
  return { text: redactContacts(blocked.text), type: blocked.type, options: options.length > 0 ? options : null };
}

/** A score as the pages show it: a whole number from 0 to 100. */
const wholeScore = (value: number): number => Math.round(Math.max(0, Math.min(100, value)));

/** True when a score was made from another resume text than the one the AI reads now; never while that text is unknown. */
const isStale = (lineHash: string, resumeHash: string | null): boolean => resumeHash !== null && lineHash !== resumeHash;

/** The AI's match of the record, or null: a record from before the match, or one whose match has no number or no summary. */
function rowMatch(record: ApplicationRecord | undefined): Row['match'] {
  const match: unknown = record?.match;
  if (typeof match !== 'object' || match === null) return null;
  const { score, summary } = match as Record<string, unknown>;
  const value = numberOrNull(score);
  const text = redactedOrNull(summary);
  if (value === null || text === null) return null;
  // A record does not say which resume text its score came from, so it is not marked as an earlier one.
  return { score: wholeScore(value), summary: text, at: null, stale: false };
}

/** A line of the scores file as a row's match, or null for none or one with no summary to show. */
function lineMatch(line: JobMatchLine | undefined, resumeHash: string | null): Row['match'] {
  if (line === undefined) return null;
  const value = numberOrNull(line.score);
  const text = redactedOrNull(line.summary);
  if (value === null || text === null) return null;
  return { score: wholeScore(value), summary: text, at: isoOrNull(line.at), stale: isStale(line.resumeHash, resumeHash) };
}

const jobKey = (portal: string, jobId: string): string => `${portal}:${jobId}`;

/** Every company-site open of each job, by application id, oldest first: by time, then in the order made. */
function opensById(opens: readonly CompanySiteOpen[]): Map<string, CompanySiteOpen[]> {
  const byId = new Map<string, CompanySiteOpen[]>();
  for (const open of opens) {
    const list = byId.get(open.applicationId);
    if (list === undefined) byId.set(open.applicationId, [open]);
    else list.push(open);
  }
  for (const list of byId.values()) list.sort((a, b) => byNumber(timeOrLowest(a.at), timeOrLowest(b.at)));
  return byId;
}

/**
 * The results of an open in which the tool pressed the job site's own button and the company's page opened. An open that found
 * the job applied already, found no button, or failed pressed nothing.
 */
const PRESSED_RESULTS: ReadonlySet<CompanySiteResult> = new Set<CompanySiteResult>(['marked', 'opened']);

/**
 * Makes one row for every job the tool or Naukri knows. The tool's newest record stands for a job. A job whose newest record is
 * an application or an unknown outcome is a row of that kind; a job Naukri lists that the tool did not apply to (no record of
 * those kinds) is `site_only`, except a company-site job whose button for the company's site the tool pressed (below); the
 * rest are attempts, `failed` or `skipped`.
 */
export function buildDataset(data: DashboardData, options: { now: Date; timeZone?: string }): Dataset {
  const dayKey = dayKeyOf(options.timeZone);
  interface Gathered {
    attempts: ApplicationRecord[];
    snapshots: StatusSnapshot[];
  }
  const entries = new Map<string, Gathered>();
  const entryFor = (key: string): Gathered => {
    const existing = entries.get(key);
    if (existing) return existing;
    const created: Gathered = { attempts: [], snapshots: [] };
    entries.set(key, created);
    return created;
  };
  for (const record of data.records) entryFor(jobKey(record.portal, record.job.id)).attempts.push(record);
  for (const snapshot of data.snapshots) entryFor(jobKey(snapshot.portal, snapshot.jobId)).snapshots.push(snapshot);

  const qaByApplication = new Map<string, QaRecord[]>();
  for (const record of data.qa) {
    const list = qaByApplication.get(record.applicationId) ?? [];
    list.push(record);
    qaByApplication.set(record.applicationId, list);
  }
  const opens = opensById(data.companySiteOpens);

  const rows: Row[] = [];
  const byId = new Map<string, JobEntry>();
  for (const [key, { attempts: unsorted, snapshots }] of entries) {
    // The newest finishing record stands for the job; on a tie the one later in the file does. An application, or an unknown
    // outcome, is not displaced by a later attempt that submitted nothing (the runner does not make one, but the ledger may).
    const attempts = unsorted
      .map((record, index) => ({ record, index }))
      .sort((a, b) => timeOf(a.record.finishedAt) - timeOf(b.record.finishedAt) || a.index - b.index)
      .map(({ record }) => record);
    const record =
      [...attempts].reverse().find((attempt) => ['application', 'unknown'].includes(kindOfRecord(attempt))) ?? attempts.at(-1);
    const snapshot = snapshots.at(-1);
    const jobId = record?.job.id ?? snapshot?.jobId ?? key;
    const portal = (record?.portal ?? snapshot?.portal ?? 'naukri') as PortalId;
    const id = record?.id ?? jobKey(portal, jobId);
    const annotation = data.annotations.get(annotationKey(portal, jobId));
    const companySiteOpens = opens.get(id) ?? [];
    const botKind = record ? kindOfRecord(record) : undefined;
    // A company-site job whose button for the company's site the tool pressed, in any open of it, stays a skip when the site then
    // lists it: the site lists it because of that press (Naukri counts it as an application), not because the owner applied. An
    // open that pressed nothing (the job was applied already, had no button, or the open failed) does not count, so a job the
    // owner applied to through that button by hand is `site_only` as any other.
    const pressedByTool =
      botKind === 'skipped' &&
      reasonKey(record?.reason) === 'external_apply' &&
      // A failed open that kept the company's page's address pressed the button too (Naukri refused it, or did not list it then).
      companySiteOpens.some((open) => PRESSED_RESULTS.has(open.result) || (open.result === 'failed' && typeof open.companyUrl === 'string'));
    const kind: RowKind =
      botKind === 'application' || botKind === 'unknown' ? botKind : snapshot && !pressedByTool ? 'site_only' : (botKind ?? 'skipped');
    const botRow = kind !== 'site_only' && record !== undefined;
    // The job's score is the newest line of the scores file, whatever the row's kind, so a score made after the record (the
    // resume changed and a run scored the job again) is the one shown. A record's own match stands in when the file has none.
    const matchLine = data.matches.get(jobKey(portal, jobId));
    const scored = lineMatch(matchLine, data.resumeHash);

    // Naukri's status times, as ISO text in UTC from here on: the stage rules, the order, and everything returned use these.
    const statuses = isoStatuses(snapshot?.statuses ?? []);
    const manual = cleanAnnotation(annotation).stage;
    const { stage, reached, closed } = resolveStage({ kind, statuses, manual });
    const answers = botRow ? (qaByApplication.get(record.id) ?? []).filter((answer) => answer.runId === record.runId) : [];
    const newest = newestStatus(statuses);
    // A site's own date for an application it lists comes before the sync that first listed it, as Naukri's times do; a first
    // status dated by that sync (Indeed's), or no status at all, says only when the tool heard of it.
    const firstStatus = firstStatusTime(statuses);
    const firstListed = snapshots[0]?.syncedAt;
    const appliedDateKnown = botRow || (firstStatus !== undefined && firstListed !== undefined && timeOf(firstStatus) < timeOf(firstListed));

    const row: Row = {
      id,
      portal,
      jobId,
      title: botRow ? record.job.title : (snapshot?.title ?? record?.job.title ?? ''),
      company: botRow ? record.job.company : (snapshot?.company ?? record?.job.company ?? ''),
      location: textOrNull(botRow ? record.job.location : (snapshot?.location ?? record?.job.location)),
      url: httpsUrl(record?.job.url),
      appliedAt: botRow ? record.finishedAt : (firstStatus ?? firstListed ?? record?.finishedAt ?? options.now.toISOString()),
      appliedDateKnown,
      runId: botRow ? record.runId : null,
      dryRun: botRow ? record.dryRun : null,
      kind,
      botStatus: botRow ? record.status : null,
      reason: botRow ? textOrNull(record.reason) : null,
      submitAttempted: botRow ? record.submitAttempted === true : null,
      questionsAsked: botRow && Number.isFinite(record.questionsAsked) ? Math.max(0, record.questionsAsked) : 0,
      sources: countSources(answers),
      blockedBy: botRow ? rowBlockedBy(record) : null,
      match: scored ?? (botRow ? rowMatch(record) : null),
      stage,
      reached,
      closed,
      recruiterAction: hasRecruiterAction(statuses),
      status: snapshot
        ? {
            site: portal,
            text: newest?.value ?? null,
            at: textOrNull(newest?.at),
            history: sortedStatuses(statuses).map(({ id: statusId, value, at }) => ({
              id: typeof statusId === 'number' ? statusId : 0,
              value,
              at,
            })),
          }
        : null,
      naukri:
        snapshot && portal === 'naukri'
        ? {
            isOpen: booleanOrNull(snapshot.isOpen),
            arsScore: numberOrNull(snapshot.arsScore),
            totalApplicants: numberOrNull(snapshot.totalApplicants),
            matchScore: textOrNull(snapshot.matchScore),
          }
        : null,
      annotation: rowAnnotation(annotation),
      job: rowJob(record?.job, snapshot?.logoUrl),
    };
    rows.push(row);
    byId.set(id, { row, attempts, record, snapshots, annotation, companySiteOpens, ...(scored === null ? {} : { matchLine }) });
  }

  const flagged = new Set<string>();
  for (const merged of data.annotations.values()) {
    for (const questionKeyOfFlag of stringList(merged.wrongQa, 500)) {
      flagged.add(flaggedAnswerKey(jobKey(merged.portal, merged.jobId), questionKeyOfFlag));
    }
  }

  return {
    rows,
    byId,
    records: data.records,
    qa: data.qa,
    qaByApplication,
    flagged,
    dayKey,
    today: dayKey(options.now.toISOString()),
    now: options.now,
  };
}

// ---------------------------------------------------------------------------------------------------------------------
// Filtering, sorting, and facets for the applications table

export interface RowFilter {
  /** The sites to keep; every site when left out. Applied before every other filter. */
  portals?: ReadonlySet<PortalId>;
  /** Lower case, trimmed. Matches the title, company, location, and the text of the questions asked. */
  search?: string;
  kinds: ReadonlySet<RowKind>;
  stages?: ReadonlySet<Stage>;
  /** Lower-case Naukri status texts; a row matches on its newest status. */
  statuses?: ReadonlySet<string>;
  /** Lower-case company names. */
  companies?: ReadonlySet<string>;
  from?: string;
  to?: string;
  runs?: ReadonlySet<string>;
  /** A row matches when any of these sources answered one of its questions. */
  sources?: ReadonlySet<AnswerSource>;
  /** Naukri's match score, 0 to 100: at least `matchMin`, under `matchBelow`. A row with no match score is outside either. */
  matchMin?: number;
  matchBelow?: number;
  /** True for rows with questions, false for rows without. */
  questions?: boolean;
  starred?: boolean;
  /** Rows whose follow-up date is today or past. */
  followUpDue?: boolean;
  /** The least and the most AI score (`Row.match`), 0 to 100: a row with no score is outside either. */
  aiMin?: number;
  aiMax?: number;
  /** True for rows the AI scored, false for rows it did not. */
  aiScored?: boolean;
}

function questionTexts(dataset: Dataset, row: Row): string {
  const entry = dataset.byId.get(row.id);
  const record = entry?.record;
  if (record === undefined || row.kind === 'site_only') return '';
  return (dataset.qaByApplication.get(record.id) ?? [])
    .filter((answer) => answer.runId === record.runId)
    .map((answer) => answer.question.text)
    .join('\n')
    .toLowerCase();
}

/**
 * Whether an AI score passes a score filter, on Applications and Skipped alike: at least `min` and at most `max` (a job with no
 * score passes neither), and scored or not as `scored` asks. Nothing asked passes everything.
 */
function scoreFits(match: Row['match'], min: number | undefined, max: number | undefined, scored: boolean | undefined): boolean {
  if (scored !== undefined && (match !== null) !== scored) return false;
  if (min !== undefined && (match === null || match.score < min)) return false;
  if (max !== undefined && (match === null || match.score > max)) return false;
  return true;
}

function matchesFilter(dataset: Dataset, row: Row, filter: RowFilter): boolean {
  if (filter.portals && !filter.portals.has(row.portal)) return false;
  if (!filter.kinds.has(row.kind)) return false;
  if (filter.stages && !filter.stages.has(row.stage)) return false;
  if (filter.statuses && !filter.statuses.has((row.status?.text ?? '').trim().toLowerCase())) return false;
  if (filter.companies && !filter.companies.has(row.company.trim().toLowerCase())) return false;
  if (!row.appliedDateKnown) {
    // A row with no date is in no period with a start; All time holds it.
    if (filter.from !== undefined) return false;
  } else if (filter.from !== undefined || filter.to !== undefined) {
    const day = dataset.dayKey(row.appliedAt);
    if (filter.from !== undefined && day < filter.from) return false;
    if (filter.to !== undefined && day > filter.to) return false;
  }
  if (filter.runs && (row.runId === null || !filter.runs.has(row.runId))) return false;
  if (filter.sources && ![...filter.sources].some((source) => row.sources[source] > 0)) return false;
  const matchScore = row.naukri?.arsScore ?? null;
  if (filter.matchMin !== undefined && (matchScore === null || matchScore < filter.matchMin)) return false;
  if (filter.matchBelow !== undefined && (matchScore === null || matchScore >= filter.matchBelow)) return false;
  if (!scoreFits(row.match, filter.aiMin, filter.aiMax, filter.aiScored)) return false;
  if (filter.questions !== undefined && row.questionsAsked > 0 !== filter.questions) return false;
  if (filter.starred !== undefined && (row.annotation?.starred === true) !== filter.starred) return false;
  if (filter.followUpDue) {
    const due = row.annotation?.followUpAt;
    if (due === null || due === undefined || due > dataset.today || row.annotation?.discardedAt != null) return false;
  }
  if (filter.search) {
    const haystack = `${row.title}\n${row.company}\n${row.location ?? ''}`.toLowerCase();
    if (!haystack.includes(filter.search) && !questionTexts(dataset, row).includes(filter.search)) return false;
  }
  return true;
}

export const filterRows = (dataset: Dataset, filter: RowFilter): Row[] => dataset.rows.filter((row) => matchesFilter(dataset, row, filter));

/**
 * The dataset as it reads for some sites only: the rows, entries, records, and answers of those sites, everything else as it
 * was. With no sites named, the dataset itself.
 */
export function narrowDataset(dataset: Dataset, portals: ReadonlySet<PortalId> | undefined): Dataset {
  if (portals === undefined) return dataset;
  const byId = new Map([...dataset.byId].filter(([, entry]) => portals.has(entry.row.portal)));
  return {
    ...dataset,
    rows: dataset.rows.filter((row) => portals.has(row.portal)),
    byId,
    records: dataset.records.filter((record) => portals.has(record.portal)),
    qa: dataset.qa.filter((record) => byId.has(record.applicationId)),
    qaByApplication: new Map([...dataset.qaByApplication].filter(([id]) => byId.has(id))),
  };
}

/** The sites with their application counts for all time (the tracked rows), for the site switch. */
export function siteCounts(dataset: Dataset): Array<{ id: PortalId; name: string; short: string; syncs: boolean; applications: number }> {
  return SITES.map((site) => ({
    id: site.id,
    name: site.name,
    short: site.short,
    syncs: site.syncs,
    applications: dataset.rows.filter((row) => row.portal === site.id && TRACKED.has(row.kind)).length,
  }));
}

export const SORT_KEYS = ['appliedAt', 'title', 'company', 'location', 'stage', 'match', 'questions', 'followUp', 'statusAt', 'aiScore'] as const;
export type SortKey = (typeof SORT_KEYS)[number];

function sortValue(row: Row, key: SortKey): number | string | null {
  switch (key) {
    case 'appliedAt':
      return timeOf(row.appliedAt) || null;
    case 'title':
      return row.title.toLowerCase();
    case 'company':
      return row.company.toLowerCase();
    case 'location':
      return row.location?.toLowerCase() ?? null;
    case 'stage':
      return STAGE_ORDER.indexOf(row.stage);
    case 'match':
      return row.naukri?.arsScore ?? null;
    case 'questions':
      return row.questionsAsked;
    case 'followUp':
      return row.annotation?.followUpAt ?? null;
    case 'statusAt': {
      const time = timeOf(row.status?.at ?? '');
      return Number.isNaN(time) ? null : time;
    }
    case 'aiScore':
      return row.match?.score ?? null;
  }
}

/** Sorts rows by one column. A row with no value for it comes last whichever way the column runs; ties go to the newer application. */
export function sortRows(rows: Row[], key: SortKey, direction: 'asc' | 'desc'): Row[] {
  const sign = direction === 'asc' ? 1 : -1;
  return rows
    .map((row) => ({ row, value: sortValue(row, key) }))
    .sort((a, b) => {
      if (a.value === null || b.value === null) {
        if (a.value !== b.value) return a.value === null ? 1 : -1;
      } else if (a.value !== b.value) {
        return (a.value < b.value ? -1 : 1) * sign;
      }
      return timeOf(b.row.appliedAt) - timeOf(a.row.appliedAt) || a.row.id.localeCompare(b.row.id);
    })
    .map(({ row }) => row);
}

export interface Facet {
  value: string;
  count: number;
}

export interface Facets {
  stages: Facet[];
  statuses: Facet[];
  companies: Facet[];
}

function facetOf(values: Iterable<string | null>): Facet[] {
  const counts = new Map<string, Facet>();
  for (const value of values) {
    if (value === null || value.trim() === '') continue;
    const key = value.trim().toLowerCase();
    const facet = counts.get(key) ?? { value: value.trim(), count: 0 };
    facet.count += 1;
    counts.set(key, facet);
  }
  return [...counts.values()].sort((a, b) => b.count - a.count || a.value.localeCompare(b.value));
}

/** The values a row can be filtered by, with how many rows have each, over the rows given. */
export function facetsOf(rows: readonly Row[]): Facets {
  const stages = new Map<Stage, number>();
  for (const row of rows) stages.set(row.stage, (stages.get(row.stage) ?? 0) + 1);
  return {
    stages: STAGE_ORDER.filter((stage) => stages.has(stage)).map((stage) => ({ value: stage, count: stages.get(stage) ?? 0 })),
    statuses: facetOf(rows.map((row) => row.status?.text ?? null)),
    companies: facetOf(rows.map((row) => row.company)),
  };
}

// ---------------------------------------------------------------------------------------------------------------------
// One application in full

export interface JobView {
  portal: PortalId;
  id: string;
  title: string;
  company: string;
  location: string | null;
  url: string | null;
  postedAt: string | null;
  experience: string | null;
  salary: string | null;
  applyType: string | null;
  skills: { preferred: string[]; other: string[] } | null;
  tags: string[];
  salaryText: string | null;
  experienceText: string | null;
  vacancy: number | null;
  applyCount: number | null;
  viewCount: number | null;
  employmentType: string | null;
  workMode: string | null;
  role: string | null;
  industry: string | null;
  functionalArea: string | null;
  descriptionExcerpt: string | null;
  logoUrl: string | null;
}

export interface NaukriView {
  syncedAt: string;
  title: string;
  company: string;
  location: string | null;
  isOpen: boolean | null;
  arsScore: number | null;
  jobActivity: string | null;
  logoUrl: string | null;
  statuses: Array<{ id: number; value: string; at: string }>;
  totalApplicants: number | null;
  matchScore: string | null;
  /** Which parts of the profile matched the job. A part Naukri did not report is null. */
  matching: Record<'industry' | 'experience' | 'functionalArea' | 'keySkills' | 'earlyApplicant' | 'location', boolean | null> | null;
}

export interface QaView {
  questionKey: string;
  text: string;
  type: string;
  options: string[] | null;
  answer: { text: string | null; optionIndexes: number[] | null; labels: string[] };
  source: string;
  /** The AI provider and model that answered; null for the other sources. */
  provider: string | null;
  model: string | null;
  confidence: number | null;
  at: string | null;
  rejected: boolean;
  flaggedWrong: boolean;
}

export interface TimelineItem {
  at: string;
  kind: 'bot' | 'site';
  label: string;
  detail: string;
}

export interface RunInfo {
  runId: string;
  startedAt: string;
  finishedAt: string | null;
  dryRun: boolean;
  /** Null for a run from before runs were recorded. */
  filters: RunFilters | null;
}

export interface Detail {
  row: Row;
  job: JobView;
  naukri: NaukriView | null;
  /**
   * The AI's match in full, with what the resume meets and misses (at most 5 each) and who scored it, all from one score, with
   * when it was made and whether it came from an earlier resume text. It is the job's own (`row.match`) when it has one. A job
   * with none that the Skipped page lists with other postings of its opening takes the newest score among them, the one its row
   * shows, and `from` names the posting it was made for; `from` is null for the job's own score. Null when neither has one.
   */
  match: {
    score: number;
    summary: string;
    at: string | null;
    stale: boolean;
    met: string[];
    gaps: string[];
    provider: string | null;
    model: string | null;
    from: { applicationId: string } | null;
  } | null;
  qa: QaView[];
  timeline: TimelineItem[];
  run: RunInfo | null;
  /** The path of the failure screenshot, when the job's record has one. */
  screenshotUrl: string | null;
}

function jobView(entry: JobEntry): JobView {
  const { row, record, snapshots } = entry;
  const job = record?.job;
  const snapshot = snapshots.at(-1);
  const compact = rowJob(job, snapshot?.logoUrl);
  return {
    portal: row.portal,
    id: row.jobId,
    title: row.title,
    company: row.company,
    location: row.location,
    url: row.url,
    postedAt: textOrNull(job?.postedAt),
    experience: textOrNull(job?.experience),
    salary: textOrNull(job?.salary),
    applyType: textOrNull(job?.applyType),
    skills: compact.skills,
    tags: compact.tags,
    salaryText: compact.salaryText,
    experienceText: compact.experienceText,
    vacancy: compact.vacancy,
    applyCount: compact.applyCount,
    viewCount: compact.viewCount,
    employmentType: compact.employmentType,
    workMode: compact.workMode,
    role: textOrNull(job?.role),
    industry: textOrNull(job?.industry),
    functionalArea: textOrNull(job?.functionalArea),
    descriptionExcerpt: redactedOrNull(job?.descriptionExcerpt),
    logoUrl: compact.logoUrl,
  };
}

function matchView(dataset: Dataset, entry: JobEntry): Detail['match'] {
  const source = scoredPostingOf(dataset, entry);
  if (source === undefined) return null;
  // A row's match is made from the scores file's line when the entry keeps one, else from its record's usable match
  // (rowMatch), so the rest is taken from the same one.
  const match = source.matchLine ?? source.record?.match;
  if (source.row.match === null || match === undefined) return null;
  return {
    ...source.row.match,
    met: stringList(match.met, 5).map(redactContacts),
    gaps: stringList(match.gaps, 5).map(redactContacts),
    provider: textOrNull(match.provider),
    model: textOrNull(match.model),
    from: source === entry ? null : { applicationId: source.row.id },
  };
}

const MATCHING_FIELDS = ['industry', 'experience', 'functionalArea', 'keySkills', 'earlyApplicant', 'location'] as const;

function naukriView(entry: JobEntry): NaukriView | null {
  // Naukri's own figures; another site's snapshots carry none of them.
  if (entry.row.portal !== 'naukri') return null;
  const snapshot = entry.snapshots.at(-1);
  if (snapshot === undefined) return null;
  const matching = snapshot.matching;
  return {
    syncedAt: snapshot.syncedAt,
    title: snapshot.title,
    company: snapshot.company,
    location: textOrNull(snapshot.location),
    isOpen: booleanOrNull(snapshot.isOpen),
    arsScore: numberOrNull(snapshot.arsScore),
    jobActivity: textOrNull(snapshot.jobActivity),
    logoUrl: httpsUrl(snapshot.logoUrl),
    statuses: entry.row.status?.history ?? [],
    totalApplicants: numberOrNull(snapshot.totalApplicants),
    matchScore: textOrNull(snapshot.matchScore),
    matching: matching
      ? (Object.fromEntries(MATCHING_FIELDS.map((field) => [field, booleanOrNull(matching[field])])) as NaukriView['matching'])
      : null,
  };
}

/** The text of the options an answer picked, as recorded, for an answer to a choice question. */
function pickedOptions(record: QaRecord): string[] {
  const options = Array.isArray(record.question.options) ? record.question.options : [];
  const picked = Array.isArray(record.answer.optionIndexes) ? record.answer.optionIndexes : [];
  return picked.flatMap((index) => (typeof options[index] === 'string' ? [options[index]] : []));
}

/** The text of the options an answer picked, with contact details replaced. */
const answerLabels = (record: QaRecord): string[] => pickedOptions(record).map(redactContacts);

function qaView(dataset: Dataset, record: QaRecord): QaView {
  const options = stringList(record.question.options, 100).map(redactContacts);
  return {
    questionKey: record.question.key,
    text: redactContacts(record.question.text),
    type: typeof record.question.type === 'string' ? record.question.type : 'text',
    options: options.length > 0 ? options : null,
    answer: {
      text: redactedOrNull(record.answer.text),
      optionIndexes: Array.isArray(record.answer.optionIndexes)
        ? record.answer.optionIndexes.filter((index) => Number.isInteger(index))
        : null,
      labels: answerLabels(record),
    },
    source: record.answer.source,
    provider: textOrNull(record.answer.provider),
    model: textOrNull(record.answer.model),
    confidence: numberOrNull(record.answer.confidence),
    at: textOrNull(record.at),
    rejected: record.rejected === true,
    flaggedWrong: dataset.flagged.has(flaggedAnswerKey(record.applicationId, record.question.key)),
  };
}

function botLabel(record: ApplicationRecord): string {
  const kind = kindOfRecord(record);
  const label =
    kind === 'application' ? 'Applied' : kind === 'unknown' ? 'Outcome unknown' : kind === 'failed' ? 'Failed' : 'Skipped';
  return record.dryRun ? `${label} (dry run)` : label;
}

function botDetail(record: ApplicationRecord): string {
  const parts: string[] = [];
  if (record.reason) parts.push(record.reason);
  parts.push(`run ${record.runId}`);
  if (record.questionsAsked > 0) parts.push(`${record.questionsAsked} question${record.questionsAsked === 1 ? '' : 's'}`);
  return parts.join(', ');
}

/** What a run was started with and when it ran: from its lines in the run log, else from the records it wrote. */
export function runInfoOf(runId: string, runs: readonly RunEvent[], records: readonly ApplicationRecord[]): RunInfo | null {
  const lines = runs.filter((line) => line.runId === runId);
  const started = lines.find((line) => line.event === 'started');
  const finished = lines.filter((line) => line.event === 'finished').at(-1);
  if (started || finished) {
    const first = started ?? finished;
    return {
      runId,
      startedAt: started?.at ?? finished?.at ?? '',
      finishedAt: finished?.at ?? null,
      dryRun: first?.dryRun ?? false,
      filters: (started ?? finished)?.filters ?? null,
    };
  }
  const mine = records.filter((record) => record.runId === runId);
  if (mine.length === 0) return null;
  const starts = mine.map((record) => record.startedAt).sort();
  const ends = mine.map((record) => record.finishedAt).sort();
  return { runId, startedAt: starts[0], finishedAt: ends[ends.length - 1], dryRun: mine.some((record) => record.dryRun), filters: null };
}

const SCREENSHOT_PATH = /^screenshots\/([A-Za-z0-9_.-]+)$/;

/** The file name of a record's failure screenshot, when it is a plain name inside the screenshots folder. */
export function screenshotNameOf(record: Pick<ApplicationRecord, 'screenshot'>): string | undefined {
  return typeof record.screenshot === 'string' ? SCREENSHOT_PATH.exec(record.screenshot)?.[1] : undefined;
}

export function buildDetail(dataset: Dataset, id: string, runs: readonly RunEvent[]): Detail | undefined {
  const entry = dataset.byId.get(id);
  if (entry === undefined) return undefined;
  const { row, record } = entry;

  const timeline: TimelineItem[] = [
    ...entry.attempts.map((attempt): TimelineItem => ({ at: attempt.finishedAt, kind: 'bot', label: botLabel(attempt), detail: botDetail(attempt) })),
    ...(row.status?.history ?? []).map((status): TimelineItem => ({ at: status.at, kind: 'site', label: status.value, detail: '' })),
  ];
  // Newest first. An entry whose date cannot be read goes last.
  const ordered = timeline
    .map((item, index) => ({ item, index, time: timeOf(item.at) }))
    .sort((a, b) => {
      const aKnown = !Number.isNaN(a.time);
      const bKnown = !Number.isNaN(b.time);
      if (aKnown && bKnown) return b.time - a.time || b.index - a.index;
      if (aKnown !== bKnown) return aKnown ? -1 : 1;
      return a.index - b.index;
    })
    .map(({ item }) => item);

  const answers = record && row.kind !== 'site_only' ? (dataset.qaByApplication.get(record.id) ?? []).filter((answer) => answer.runId === record.runId) : [];
  const screenshot = record ? screenshotNameOf(record) : undefined;
  return {
    row,
    job: jobView(entry),
    naukri: naukriView(entry),
    match: matchView(dataset, entry),
    qa: answers.map((answer) => qaView(dataset, answer)),
    timeline: ordered,
    run: row.runId === null ? null : runInfoOf(row.runId, runs, dataset.records),
    screenshotUrl: screenshot === undefined ? null : `/screenshots/${screenshot}`,
  };
}

// ---------------------------------------------------------------------------------------------------------------------
// The overview

export interface Kpi {
  value: number;
  /** The same figure for the period just before, as long as the range; null when there is no such period or the figure is not a period's. */
  previous: number | null;
  /** One point per day over the range, at most 30 (days are added up in groups when the range is longer). */
  spark: number[];
}

export interface ResponseRate {
  /** A fraction between 0 and 1; null when no application counts yet. */
  value: number | null;
  numerator: number;
  denominator: number;
  definition: string;
}

export const RESPONSE_RATE_DEFINITION =
  'Applications that reached viewed or further (viewed, shortlisted, interview, offer, even when rejected later) divided by ' +
  'applications made by the tool or listed by Naukri. Unknown outcomes are left out.';

export interface FunnelStep {
  stage: (typeof FUNNEL_STAGES)[number];
  count: number;
  /** The share of the step before it that got this far, from 0 to 1. Null for the first step, and when the step before has none. */
  rate: number | null;
}

export type AttentionKind = 'question' | 'unknown_outcome' | 'follow_up' | 'provider_cooling' | 'sync_overdue' | 'profile_refresh';

export interface AttentionItem {
  kind: AttentionKind;
  applicationId: string | null;
  /** The site of the application the item is about; null for an item about no application (a provider, the sync). */
  site: PortalId | null;
  title: string;
  company: string | null;
  detail: string;
  at: string | null;
  /** The job's page on its site, for an item about an application whose row has one; null otherwise. */
  url: string | null;
}

export interface ActivityItem {
  at: string;
  kind: 'application' | 'site_status' | 'run';
  title: string;
  company: string | null;
  detail: string;
  applicationId: string | null;
}

export interface LastSync {
  at: string;
  /** Applications Naukri lists. */
  applications: number;
  /** Of those, the ones with a status beyond Applied or Application Sent. */
  recruiterActions: number;
}

export interface RunInProgress {
  runId: string;
  startedAt: string;
  lastHeartbeat: string;
  /** Applications the run has submitted so far. */
  applied: number;
}

export interface Overview {
  range: { from: string; to: string };
  kpis: {
    applications: Kpi;
    /** Applications whose first recruiter action fell in the period: one per application, however many statuses it has. */
    recruiterActions: Kpi;
    responseRate: ResponseRate;
    shortlisted: Kpi;
    attention: Kpi;
    followUpsDue: Kpi;
  };
  series: {
    /**
     * Per day: `applied` counts applications made and Naukri-only ones; skipped and failed are attempts. `bySite` splits the
     * applied and unknown ones of the day by site, for the Overview's columns stacked by site; a site with none is left out.
     */
    applicationsByDay: Array<{ day: string; applied: number; unknown: number; skipped: number; failed: number; bySite: Partial<Record<PortalId, number>> }>;
    /** Per day: the applications whose first recruiter action fell on it. An application counts once, as in the KPI. */
    recruiterActionsByDay: Array<{ day: string; count: number }>;
  };
  funnel: FunnelStep[];
  stages: Array<{ stage: Stage; count: number }>;
  attention: AttentionItem[];
  activity: ActivityItem[];
  lastSync: LastSync | null;
  /** Naukri's run in progress (the field from before the sites), counted over every site's records whatever site is shown. */
  runInProgress: RunInProgress | null;
  /** Each site's run in progress, from its own run-in-progress file. `runInProgress` stays Naukri's. */
  runsInProgress: Array<RunInProgress & { site: PortalId }>;
  /**
   * Today's count against each site's daily cap, by India's calendar, whatever the range or the site shown: live applications,
   * unknown outcomes, and the company-site jobs the site took as applications when the tool pressed its button (`marked`, also
   * counted in `made`), as a run counts toward its daily limit (see todayBySite).
   */
  today: Array<{ site: PortalId; made: number; marked: number; cap: number }>;
  /**
   * Skipped jobs still left for the owner to apply to, all time, counted as the Skipped page lists them, one per opening: the
   * number beside Skipped in the sidebar.
   */
  skippedPending: number;
  /**
   * The hunt calendar: every day from `from` (the Monday 25 weeks before the Monday of today's week) to today, oldest first,
   * with the applications of the day counted as `applicationsByDay`'s `bySite` counts them, over all the dataset's rows
   * whatever the range.
   */
  calendar: { from: string; days: Array<{ day: string; count: number }> };
  /**
   * What gets replies, all time, over the rows the response rate counts (made by the tool or listed by a site): by site and by
   * AI score band (`row.match.score`, each band including its lower edge), and the ones with no AI score. `replied` is the
   * response rate's: viewed or further. `aiMinScore` is AI_MATCH_MIN_SCORE as the route passes it, or null.
   */
  replies: {
    bySite: Array<{ site: PortalId; applications: number; replied: number }>;
    byScore: Array<{ band: ReplyBand; applications: number; replied: number }>;
    unscored: { applications: number; replied: number };
    aiMinScore: number | null;
  };
  /** What changed after the moment the request gave as `since`; absent when it gave none. */
  since?: { at: string; applications: number; recruiterActions: number; runs: number };
}

export type ReplyBand = '85-100' | '70-84' | '50-69' | '0-49';

export interface Range {
  from: string;
  to: string;
  /** Whether `from` was asked for. Without it the range is all the days there is data for, and there is no earlier period to compare. */
  fromGiven: boolean;
}

/** The longest range one request may cover, in days. */
export const MAX_RANGE_DAYS = 3660;

/** Settles the date range of a request: `to` is today unless given, `from` is the first day with data unless given. */
export function resolveRange(dataset: Dataset, from: string | undefined, to: string | undefined): Range | { error: string } {
  const last = to ?? dataset.today;
  let first = from;
  if (first === undefined) {
    const days = dataset.rows.filter((row) => TRACKED.has(row.kind) && row.appliedDateKnown).map((row) => dataset.dayKey(row.appliedAt)).sort();
    first = days[0] !== undefined && days[0] < last ? days[0] : last;
    // The first day with data, but never further back than a request may reach: one very old row must not make the default
    // range an error. (A range asked for with `from` that is too long is still refused.)
    const oldest = addDays(last, 1 - MAX_RANGE_DAYS);
    if (first < oldest) first = oldest;
  }
  if (first > last) return { error: 'from is after to' };
  if (daysBetween(first, last) + 1 > MAX_RANGE_DAYS) return { error: 'the range is too long' };
  return { from: first, to: last, fromGiven: from !== undefined };
}

const MAX_SPARK_POINTS = 30;

/** A share between 0 and 1, to four decimals. */
const ratio = (part: number, whole: number): number => Math.round((part / whole) * 10000) / 10000;

/** Adds consecutive days together until there are at most 30 points. */
function compress(perDay: readonly number[]): number[] {
  const size = Math.max(1, Math.ceil(perDay.length / MAX_SPARK_POINTS));
  const points: number[] = [];
  for (let start = 0; start < perDay.length; start += size) {
    points.push(perDay.slice(start, start + size).reduce((sum, value) => sum + value, 0));
  }
  return points;
}

const sumOver = (counts: ReadonlyMap<string, number>, days: readonly string[]): number =>
  days.reduce((sum, day) => sum + (counts.get(day) ?? 0), 0);

function tally(days: Iterable<string | null>): Map<string, number> {
  const counts = new Map<string, number>();
  for (const day of days) if (day !== null) counts.set(day, (counts.get(day) ?? 0) + 1);
  return counts;
}

/**
 * A KPI whose figure is a count per day: this period, the one before it, and a point per day. `undated` counts what has no
 * day (see Row.appliedDateKnown): it is in the figure for All time only, and on no day of the trend.
 */
function periodKpi(counts: ReadonlyMap<string, number>, range: Range, undated = 0): Kpi {
  const days = listDays(range.from, range.to);
  const length = days.length;
  const previousDays = listDays(addDays(range.from, -length), addDays(range.from, -1));
  return {
    value: sumOver(counts, days) + (range.fromGiven ? 0 : undated),
    previous: range.fromGiven ? sumOver(counts, previousDays) : null,
    spark: compress(days.map((day) => counts.get(day) ?? 0)),
  };
}

/**
 * Every recruiter action on an application as an event: each status beyond Applied or Application Sent, with the day it is
 * dated. Only the kinds the figures count are read, so a company-site job the tool pressed the button of, which its site lists
 * but which is a skip (see buildDataset), is not among them.
 */
function recruiterActionDays(dataset: Dataset): Array<{ day: string; row: Row; value: string; at: string }> {
  const actions: Array<{ day: string; row: Row; value: string; at: string }> = [];
  for (const row of dataset.rows) {
    if (!TRACKED.has(row.kind)) continue;
    for (const status of row.status?.history ?? []) {
      if (!hasRecruiterAction([status as NaukriStatusEntry]) || Number.isNaN(timeOf(status.at))) continue;
      actions.push({ day: dataset.dayKey(status.at), row, value: status.value, at: status.at });
    }
  }
  return actions;
}

/**
 * The day each application first drew a recruiter action: the day of its earliest status beyond Applied or Application Sent.
 * An application counts once. Naukri can date all of an application's statuses to the same second, so counting every status
 * says nothing; counting applications agrees with Naukri's own figure and with the last sync's. On a row with no date of its
 * own, a first action dated with its first status was there when a sync first listed it, so it has no day either: it is
 * counted in `undated`. Only applications count: a company-site job whose button for the company's site the tool pressed is
 * listed by its site, and so has statuses, but it is a skip (see buildDataset).
 */
function firstRecruiterActionDays(dataset: Dataset): { days: string[]; undated: number } {
  const days: string[] = [];
  let undated = 0;
  for (const row of dataset.rows) {
    if (!TRACKED.has(row.kind)) continue;
    let first: string | undefined;
    for (const status of row.status?.history ?? []) {
      if (!hasRecruiterAction([status as NaukriStatusEntry]) || Number.isNaN(timeOf(status.at))) continue;
      if (first === undefined || timeOf(status.at) < timeOf(first)) first = status.at;
    }
    if (first === undefined) continue;
    if (!row.appliedDateKnown && timeOf(first) <= timeOf(row.appliedAt)) undated += 1;
    else days.push(dataset.dayKey(first));
  }
  return { days, undated };
}

const SYNC_OVERDUE_HOURS = 24;
const HOUR_MS = 3_600_000;

/**
 * When each site last synced. Naukri's sync writes a performance line every time; a status line is written only when
 * something changed, so a site without performance figures also names its last sync in a file of its own (`extra`, such as
 * Indeed's `indeed-last-sync.json`). The newest time of each wins; a site that never synced is left out.
 */
export function lastSyncBySite(
  snapshots: readonly StatusSnapshot[],
  performance: readonly PerformanceSnapshot[],
  extra: Partial<Record<PortalId, string>> = {},
): Partial<Record<PortalId, string>> {
  const newest = new Map<PortalId, { at: string; time: number }>();
  const note = (site: PortalId, at: string): void => {
    const time = timeOf(at);
    if (Number.isNaN(time)) return;
    const current = newest.get(site);
    if (current === undefined || time > current.time) newest.set(site, { at, time });
  };
  for (const snapshot of snapshots) note(snapshot.portal, snapshot.syncedAt);
  // A profile refresh's daily figures are not a sync: they read no application's status.
  for (const line of performance) if (line.source !== 'refresh') note('naukri', line.syncedAt);
  for (const [site, at] of Object.entries(extra) as Array<[PortalId, string | undefined]>) if (at !== undefined) note(site, at);
  return Object.fromEntries([...newest].map(([site, { at }]) => [site, at]));
}

/** The newest sync recorded: a performance snapshot is written on every sync, a status line only when something changed. */
export function lastSyncOf(
  snapshots: readonly StatusSnapshot[],
  performance: readonly PerformanceSnapshot[],
  extra: Partial<Record<PortalId, string>> = {},
): LastSync | null {
  let latest: string | undefined;
  let latestTime = Number.NEGATIVE_INFINITY;
  // A site whose status lines are written only on a change names its last sync in a file of its own (`extra`).
  const extraTimes = Object.values(extra).filter((at): at is string => typeof at === 'string').map((syncedAt) => ({ syncedAt }));
  // A profile refresh's daily figures are not a sync: they read no application's status.
  const synced = performance.filter((line) => line.source !== 'refresh');
  for (const { syncedAt } of [...snapshots, ...synced, ...extraTimes]) {
    const time = timeOf(syncedAt);
    if (!Number.isNaN(time) && time > latestTime) {
      latest = syncedAt;
      latestTime = time;
    }
  }
  if (latest === undefined) return null;
  const newest = new Map<string, StatusSnapshot>();
  for (const snapshot of snapshots) newest.set(jobKey(snapshot.portal, snapshot.jobId), snapshot);
  const listed = [...newest.values()];
  return { at: latest, applications: listed.length, recruiterActions: listed.filter((snapshot) => hasRecruiterAction(snapshot.statuses)).length };
}

/**
 * The run the tool is making now, if any: the run state file is fresh (a run rewrites it every 30 seconds, so one older than
 * three beats belongs to a run that died) and the run has no end line. A file dated ahead of the clock by more than that is not
 * fresh either: a run that died and a clock set back since would otherwise look alive until the clock caught up.
 */
export function runInProgressOf(
  runs: readonly RunEvent[],
  heartbeat: RunState | null,
  records: readonly ApplicationRecord[],
  now: Date,
): RunInProgress | null {
  if (heartbeat === null) return null;
  const beat = timeOf(heartbeat.at);
  if (Number.isNaN(beat) || Math.abs(now.getTime() - beat) > HEARTBEAT_INTERVAL_MS * 3) return null;
  if (runs.some((line) => line.runId === heartbeat.runId && line.event === 'finished')) return null;
  const started = runs.find((line) => line.runId === heartbeat.runId && line.event === 'started');
  const mine = records.filter((record) => record.runId === heartbeat.runId);
  const earliest = mine.map((record) => record.startedAt).sort()[0];
  return {
    runId: heartbeat.runId,
    startedAt: started?.at ?? earliest ?? heartbeat.at,
    lastHeartbeat: heartbeat.at,
    applied: mine.filter((record) => record.status === 'applied').length,
  };
}

/** Each site's run in progress, from its own run-in-progress file, read as `runInProgressOf` reads one. */
export function runsInProgressOf(
  runs: readonly RunEvent[],
  states: ReadonlyArray<{ site: PortalId; heartbeat: RunState | null }>,
  records: readonly ApplicationRecord[],
  now: Date,
): Array<RunInProgress & { site: PortalId }> {
  return states.flatMap(({ site, heartbeat }) => {
    const run = runInProgressOf(runs, heartbeat, records, now);
    return run === null ? [] : [{ ...run, site }];
  });
}

/**
 * Today's count against each site's daily cap, by India's calendar, made as a run makes the count it starts its daily limit
 * from: the live applications and unknown outcomes (`countAppliedByDay`: the newest record of each job, an application or a
 * failure after the Apply click, outside a dry run), and every open of that site's company-site jobs that the site took as an
 * application (`marked`: Naukri counts each press of its button toward its 50 a day). So the "today" shown is the count the
 * next run starts from. `marked` says how many of `made` are such opens.
 */
export function todayBySite(
  records: readonly ApplicationRecord[],
  opens: readonly CompanySiteOpen[],
  caps: ReadonlyArray<{ site: PortalId; cap: number }>,
  now: Date,
): Array<{ site: PortalId; made: number; marked: number; cap: number }> {
  const today = indiaDay(now.toISOString());
  return caps.map(({ site, cap }) => {
    const marked = opens.filter((open) => open.portal === site && open.result === 'marked' && indiaDay(open.at) === today).length;
    return { site, made: (countAppliedByDay(records, site, indiaDay).get(today) ?? 0) + marked, marked, cap };
  });
}

/** A site's name for a line of text; an id no site backs is shown as it is. */
const siteNameOf = (portal: string): string => SITES.find((site) => site.id === portal)?.name ?? portal;

const unknownOutcomeDetail = (portal: string): string =>
  `Apply was clicked but no confirmation was seen. Check the application on ${siteNameOf(portal)}.`;

/** Cuts text to one short line for a list. */
function shorten(text: string, limit = 160): string {
  const line = text.replace(/\s+/g, ' ').trim();
  return line.length > limit ? `${line.slice(0, limit - 3)}...` : line;
}

/**
 * What a site's profile refresh needs from the owner, as Needs attention items: the newest refresh that ran (one left for
 * later aside) found the saved login expired, failed, stopped at a check, or saved the headline without Naukri counting it;
 * Indeed's Sourcing status hides the resume from employers; or Wellfound's job-search status hides the profile from
 * recruiters. A stale Naukri profile and Wellfound's pending profile steps are left to the Health page.
 */
function refreshAttention(refreshes: readonly SiteRefresh[]): AttentionItem[] {
  const items: AttentionItem[] = [];
  for (const { site, judged, visibility, warnings } of refreshes) {
    const name = siteNameOf(site);
    const item = (title: string, detail: string, at: string | null): AttentionItem => ({ kind: 'profile_refresh', applicationId: null, site, title, company: null, detail, at, url: null });
    if (warnings.includes('login_needed') && judged !== null) {
      items.push(item(`${name} login`, `The profile refresh found the saved login expired. Run ${checkLoginCommand(site)}, then run npm run refresh:${site}.`, judged.at));
    }
    if (warnings.includes('refresh_problem') && judged !== null) {
      items.push(item(`${name} profile refresh`, refreshProblemText(site, judged), judged.at));
    }
    if (warnings.includes('employers_cannot_find')) {
      items.push(item(`${name} profile`, 'Employers cannot find your resume. Turn on \u201cEmployers can find you\u201d in the Sourcing status on profile.indeed.com.', visibility.employersCanFindYou?.at ?? null));
    }
    if (warnings.includes('hidden_from_recruiters')) {
      const status = visibility.jobSearchStatus?.value;
      items.push(item(`${name} profile`, `Your job-search status${status ? `, ${status},` : ''} hides your profile from recruiters. Change it on wellfound.com.`, visibility.visibleToRecruiters?.at ?? null));
    }
  }
  return items;
}

/**
 * What needs the owner: stopped questions, unknown outcomes, follow-ups, cooling providers, a sync that is old or missing, and a
 * site whose profile refresh needs a login or did not work, or whose profile is hidden from recruiters (`refreshes`, the sites
 * shown; see refreshAttention).
 */
export function attentionItems(
  dataset: Dataset,
  context: { providers: ProviderStateFile; lastSync: LastSync | null; refreshes?: readonly SiteRefresh[] },
): AttentionItem[] {
  const questions: AttentionItem[] = [];
  const unknown: AttentionItem[] = [];
  const followUps: AttentionItem[] = [];
  for (const entry of dataset.byId.values()) {
    const { row, record } = entry;
    // Naukri listing the application, or the owner setting a stage, settles what the tool could not.
    const settled = (row.status?.history.length ?? 0) > 0 || row.annotation?.stage != null;
    // A job the owner discarded needs nothing from them: no question to answer, no outcome to check, no follow-up.
    if (row.annotation?.discardedAt != null) continue;
    if (record !== undefined && row.kind !== 'site_only' && !settled && record.status !== 'applied') {
      const rejected = (dataset.qaByApplication.get(record.id) ?? []).find((answer) => answer.runId === record.runId && answer.rejected === true);
      if (record.reason === 'unanswered_question' || rejected !== undefined) {
        const text = row.blockedBy?.text ?? (rejected === undefined ? undefined : redactContacts(rejected.question.text));
        questions.push({
          kind: 'question',
          applicationId: row.id,
          site: row.portal,
          title: row.title,
          company: row.company,
          detail: text
            ? shorten(row.blockedBy ? `Stopped at: ${text}` : `${siteNameOf(row.portal)} did not accept the answer to: ${text}`)
            : 'A question could not be answered.',
          at: record.finishedAt,
          url: row.url ?? null,
        });
      } else if (row.kind === 'unknown') {
        unknown.push({ kind: 'unknown_outcome', applicationId: row.id, site: row.portal, title: row.title, company: row.company, detail: unknownOutcomeDetail(row.portal), at: record.finishedAt, url: row.url ?? null });
      }
    }
    const due = row.annotation?.followUpAt;
    if (due != null && due <= dataset.today) {
      const late = daysBetween(due, dataset.today);
      followUps.push({
        kind: 'follow_up',
        applicationId: row.id,
        site: row.portal,
        title: row.title,
        company: row.company,
        detail: late === 0 ? 'Follow-up due today' : `Follow-up overdue by ${late} day${late === 1 ? '' : 's'}`,
        at: due,
        url: row.url ?? null,
      });
    }
  }
  const newestFirst = (a: AttentionItem, b: AttentionItem) => (b.at ?? '').localeCompare(a.at ?? '');
  questions.sort(newestFirst);
  unknown.sort(newestFirst);
  followUps.sort(newestFirst);

  const cooling: AttentionItem[] = [];
  for (const [name, entry] of Object.entries(context.providers.providers)) {
    const until = typeof entry?.cooldownUntil === 'string' ? entry.cooldownUntil : null;
    if (until !== null && timeOf(until) > dataset.now.getTime()) {
      cooling.push({ kind: 'provider_cooling', applicationId: null, site: null, title: name, company: null, detail: `Cooling down until ${until}`, at: until, url: null });
    }
  }

  const overdue: AttentionItem[] = [];
  const sync = context.lastSync;
  if (sync === null) {
    overdue.push({ kind: 'sync_overdue', applicationId: null, site: null, title: 'Naukri sync', company: null, detail: 'Never synced. Run npm run sync or use the Sync button.', at: null, url: null });
  } else {
    const hours = Math.floor((dataset.now.getTime() - timeOf(sync.at)) / HOUR_MS);
    if (hours >= SYNC_OVERDUE_HOURS) {
      overdue.push({ kind: 'sync_overdue', applicationId: null, site: null, title: 'Naukri sync', company: null, detail: `Last synced ${hours} hours ago`, at: sync.at, url: null });
    }
  }
  return [...questions, ...unknown, ...followUps, ...cooling, ...overdue, ...refreshAttention(context.refreshes ?? [])];
}

const ACTIVITY_LIMIT = 30;

/** The newest 30 happenings: applications made, the sites' status changes of applications, and runs finished. */
export function activityItems(dataset: Dataset, runs: readonly RunEvent[]): ActivityItem[] {
  const items: ActivityItem[] = [];
  for (const row of dataset.rows) {
    if (row.kind === 'application' || row.kind === 'unknown') {
      items.push({
        at: row.appliedAt,
        kind: 'application',
        title: row.title,
        company: row.company,
        detail: row.kind === 'unknown' ? 'Applied, outcome not confirmed' : row.dryRun ? 'Applied (dry run)' : 'Applied',
        applicationId: row.id,
      });
    }
  }
  for (const action of recruiterActionDays(dataset)) {
    items.push({ at: action.at, kind: 'site_status', title: action.row.title, company: action.row.company, detail: action.value, applicationId: action.row.id });
  }
  for (const line of runs) {
    if (line.event !== 'finished') continue;
    const counts = line.counts;
    const skipped = counts ? Object.values(counts.skipped).reduce((sum, value) => sum + value, 0) : 0;
    items.push({
      at: line.at,
      kind: 'run',
      title: `Run ${line.runId} finished`,
      company: null,
      detail: counts ? `applied ${counts.applied}, skipped ${skipped}, failed ${counts.failed}` : '',
      applicationId: null,
    });
  }
  return items
    .filter((item) => !Number.isNaN(timeOf(item.at)))
    .sort((a, b) => timeOf(b.at) - timeOf(a.at))
    .slice(0, ACTIVITY_LIMIT);
}

export interface OverviewInput {
  range: Range;
  runs: readonly RunEvent[];
  providers: ProviderStateFile;
  lastSync: LastSync | null;
  /**
   * Each site's run in progress and today's count against its cap, worked out over every site's records and company-site opens
   * (see `runsInProgressOf`, `todayBySite`). The legacy `runInProgress` is Naukri's entry here, so it too is the same whatever
   * site the dataset was narrowed to.
   */
  runsInProgress: Array<RunInProgress & { site: PortalId }>;
  today: Array<{ site: PortalId; made: number; marked: number; cap: number }>;
  /** The profile refresh of each site shown (see buildRefreshes), for the Needs attention list. */
  refreshes?: readonly SiteRefresh[];
  /** A moment (ISO time): the answer then carries `since`, what changed after it. */
  since?: string;
  /** The sites shown (the dataset's own narrowing): `since.runs` counts only their runs. Every site when left out. */
  portals?: ReadonlySet<PortalId>;
  /** AI_MATCH_MIN_SCORE, for `replies.aiMinScore`; null or left out when not known. */
  aiMinScore?: number | null;
}

/** Weeks the hunt calendar reaches back before the week of today. */
const CALENDAR_WEEKS_BEFORE = 25;

/** The hunt calendar (see Overview.calendar): the day counts are those of the chart's `bySite`, over all the dataset's rows. */
function calendarOf(dataset: Dataset): Overview['calendar'] {
  const [year, month, date] = dataset.today.split('-').map(Number);
  const sinceMonday = (new Date(Date.UTC(year, month - 1, date)).getUTCDay() + 6) % 7;
  const from = addDays(dataset.today, -sinceMonday - CALENDAR_WEEKS_BEFORE * 7);
  const counts = new Map<string, number>();
  for (const row of dataset.rows) {
    if (!row.appliedDateKnown || row.kind === 'skipped' || row.kind === 'failed') continue;
    const day = dataset.dayKey(row.appliedAt);
    counts.set(day, (counts.get(day) ?? 0) + 1);
  }
  return { from, days: listDays(from, dataset.today).map((day) => ({ day, count: counts.get(day) ?? 0 })) };
}

/** The AI score bands of `replies.byScore`, the highest first; each includes its lower edge. */
const REPLY_BANDS: ReadonlyArray<{ band: ReplyBand; min: number }> = [
  { band: '85-100', min: 85 },
  { band: '70-84', min: 70 },
  { band: '50-69', min: 50 },
  { band: '0-49', min: 0 },
];

/** What gets replies (see Overview.replies), over the rows the response rate counts, all time. */
function repliesOf(dataset: Dataset, aiMinScore: number | null): Overview['replies'] {
  const made = dataset.rows.filter((row) => row.kind === 'application' || row.kind === 'site_only');
  const replied = (row: Row) => RANK[row.reached] >= RANK.viewed;
  const countOf = (rows: readonly Row[]) => ({ applications: rows.length, replied: rows.filter(replied).length });
  return {
    bySite: SITES.filter((site) => made.some((row) => row.portal === site.id)).map((site) => ({
      site: site.id,
      ...countOf(made.filter((row) => row.portal === site.id)),
    })),
    byScore: REPLY_BANDS.map(({ band, min }, index) => {
      const max = index === 0 ? Infinity : REPLY_BANDS[index - 1].min;
      return { band, ...countOf(made.filter((row) => row.match !== null && row.match.score >= min && row.match.score < max)) };
    }),
    unscored: countOf(made.filter((row) => row.match === null)),
    aiMinScore,
  };
}

/** What changed after `sinceMs` (see Overview.since): live applications, applications with a recruiter action, live runs finished on the sites shown. */
function sinceOf(
  dataset: Dataset,
  runs: readonly RunEvent[],
  at: string,
  sinceMs: number,
  portals: ReadonlySet<PortalId> | undefined,
): NonNullable<Overview['since']> {
  const after = (iso: string) => timeOf(iso) > sinceMs;
  const applications = dataset.rows.filter((row) => (row.kind === 'application' || row.kind === 'unknown') && row.dryRun !== true && after(row.appliedAt)).length;
  const acted = new Set<Row>();
  for (const action of recruiterActionDays(dataset)) if (after(action.at)) acted.add(action.row);
  return { at, applications, recruiterActions: acted.size, runs: runs.filter((line) => line.event === 'finished' && !line.dryRun && (portals === undefined || portals.has(line.portal)) && after(line.at)).length };
}

/** Naukri's run in progress, without its site: what `Overview.runInProgress` has always held. */
function naukriRunOf(runs: ReadonlyArray<RunInProgress & { site: PortalId }>): RunInProgress | null {
  const run = runs.find((candidate) => candidate.site === 'naukri');
  return run === undefined ? null : { runId: run.runId, startedAt: run.startedAt, lastHeartbeat: run.lastHeartbeat, applied: run.applied };
}

export function buildOverview(dataset: Dataset, input: OverviewInput): Overview {
  const { range } = input;
  const sinceMs = input.since === undefined ? undefined : Date.parse(input.since);
  if (sinceMs !== undefined && Number.isNaN(sinceMs)) throw new Error('since is not a time');
  const days = listDays(range.from, range.to);
  // A row with no date of its own (Row.appliedDateKnown) is in All time only, and on no day of a chart.
  const inRange = (row: Row) => {
    if (!row.appliedDateKnown) return !range.fromGiven;
    const day = dataset.dayKey(row.appliedAt);
    return day >= range.from && day <= range.to;
  };
  const tracked = dataset.rows.filter((row) => TRACKED.has(row.kind));
  const dated = tracked.filter((row) => row.appliedDateKnown);
  const undated = tracked.filter((row) => !row.appliedDateKnown);
  const dayOf = (row: Row) => dataset.dayKey(row.appliedAt);

  type DayCounts = { applied: number; unknown: number; skipped: number; failed: number; bySite: Partial<Record<PortalId, number>> };
  const emptyDay = (): DayCounts => ({ applied: 0, unknown: 0, skipped: 0, failed: 0, bySite: {} });
  const perDay = new Map<string, DayCounts>();
  for (const row of dataset.rows) {
    if (!row.appliedDateKnown) continue;
    const day = dayOf(row);
    if (day < range.from || day > range.to) continue;
    const bucket = perDay.get(day) ?? emptyDay();
    if (row.kind === 'unknown') bucket.unknown += 1;
    else if (row.kind === 'skipped') bucket.skipped += 1;
    else if (row.kind === 'failed') bucket.failed += 1;
    else bucket.applied += 1;
    if (row.kind !== 'skipped' && row.kind !== 'failed') bucket.bySite[row.portal] = (bucket.bySite[row.portal] ?? 0) + 1;
    perDay.set(day, bucket);
  }

  const actions = firstRecruiterActionDays(dataset);
  const actionCounts = tally(actions.days);
  const reachedShortlist = (row: Row) => RANK[row.reached] >= RANK.shortlisted;

  const attention = attentionItems(dataset, { providers: input.providers, lastSync: input.lastSync, refreshes: input.refreshes });
  const followUps = dataset.rows.filter((row) => {
    const due = row.annotation?.followUpAt;
    return due != null && due <= dataset.today && row.annotation?.discardedAt == null;
  });
  // The day of each item is worked out once, not once for every day of the range times every item. A follow-up already is a
  // calendar day, so it is counted on that day as it stands.
  const attentionByDay = tally(
    attention.map((item) => (item.at === null ? null : item.kind === 'follow_up' ? item.at : dataset.dayKey(item.at))),
  );
  const followUpsByDay = tally(followUps.map((row) => row.annotation?.followUpAt ?? null));

  const scoped = tracked.filter(inRange);
  const responders = scoped.filter((row) => (row.kind === 'application' || row.kind === 'site_only') && RANK[row.reached] >= RANK.viewed);
  const madeByAnyone = scoped.filter((row) => row.kind === 'application' || row.kind === 'site_only');

  // Each step counts the applications that got that far, and its rate is the share of the step before that went on to it.
  const funnel: FunnelStep[] = FUNNEL_STAGES.map((stage) => ({
    stage,
    count: scoped.filter((row) => RANK[row.reached] >= RANK[stage]).length,
    rate: null,
  }));
  funnel.forEach((step, index) => {
    const before = funnel[index - 1];
    step.rate = before !== undefined && before.count > 0 ? ratio(step.count, before.count) : null;
  });

  const stageCounts = new Map<Stage, number>();
  for (const row of scoped) stageCounts.set(row.stage, (stageCounts.get(row.stage) ?? 0) + 1);

  return {
    range: { from: range.from, to: range.to },
    kpis: {
      applications: periodKpi(tally(dated.map(dayOf)), range, undated.length),
      recruiterActions: periodKpi(actionCounts, range, actions.undated),
      responseRate: {
        value: madeByAnyone.length > 0 ? ratio(responders.length, madeByAnyone.length) : null,
        numerator: responders.length,
        denominator: madeByAnyone.length,
        definition: RESPONSE_RATE_DEFINITION,
      },
      shortlisted: periodKpi(tally(dated.filter(reachedShortlist).map(dayOf)), range, undated.filter(reachedShortlist).length),
      attention: {
        value: attention.length,
        previous: null,
        spark: compress(days.map((day) => attentionByDay.get(day) ?? 0)),
      },
      followUpsDue: {
        value: followUps.length,
        previous: null,
        spark: compress(days.map((day) => followUpsByDay.get(day) ?? 0)),
      },
    },
    series: {
      applicationsByDay: days.map((day) => ({ day, ...(perDay.get(day) ?? emptyDay()) })),
      recruiterActionsByDay: days.map((day) => ({ day, count: actionCounts.get(day) ?? 0 })),
    },
    funnel,
    stages: STAGE_ORDER.filter((stage) => stageCounts.has(stage)).map((stage) => ({ stage, count: stageCounts.get(stage) ?? 0 })),
    attention,
    activity: activityItems(dataset, input.runs),
    lastSync: input.lastSync,
    runInProgress: naukriRunOf(input.runsInProgress),
    runsInProgress: input.runsInProgress,
    today: input.today,
    skippedPending: skippedJobs(dataset).filter((job) => job.applied === null && job.discardedAt === null).length,
    calendar: calendarOf(dataset),
    replies: repliesOf(dataset, input.aiMinScore ?? null),
    ...(sinceMs === undefined || input.since === undefined ? {} : { since: sinceOf(dataset, input.runs, input.since, sinceMs, input.portals) }),
  };
}

// ---------------------------------------------------------------------------------------------------------------------
// The jobs the tool skipped, for the Skipped page: what each job is, why it was skipped, its link, and whether the owner has
// marked it applied by hand. Everything here comes from the tool's own files, never from what Naukri says.
//
// A site may list one opening many times over, once per city or experience band, each under an id of its own (Naukri listed
// Accenture's "Custom Software Engineer" 78 times in two days). So the page shows one row per opening: the postings of one
// site, title, and company (core/job-group) skipped for the same reason are one row, which stands for the newest of them.

/** Skips the page leaves out: a dry run submits nothing on purpose, and a live run applies to such a job itself. */
const UNLISTED_SKIPS: ReadonlySet<string> = new Set(['dry_run']);

/** The most places a row lists; its `placeCount` says how many its postings have in all. */
const MAX_SKIPPED_PLACES = 10;

/** A time the tool opened a job's company site through the job site's own button, as the Skipped page shows it. */
export interface CompanySiteOpenView {
  /** The row id of the posting opened: on a row of several postings, not always the one the row stands for. */
  id: string;
  /**
   * What came of it (see CompanySiteResult): the site now lists the job as applied (`marked`), or does not (`opened`), or
   * already did, so nothing was pressed (`already_applied`); or the open did not work (`no_button`, `failed`).
   */
  result: CompanySiteResult;
  at: string;
  /** What went wrong, for `failed`, or what the page showed, for `no_button`: one short line, contact details replaced. */
  detail: string | null;
}

export interface SkippedJob {
  /** The row id of the posting the row stands for: the newest of its postings, by when it was skipped. */
  id: string;
  portal: PortalId;
  jobId: string;
  title: string;
  company: string;
  location: string | null;
  experience: string | null;
  salary: string | null;
  /** When the newest of its postings was posted. */
  postedAt: string | null;
  tags: string[];
  /** The job's page on Naukri, an https address, or null when the record holds none. */
  url: string | null;
  /** The reason as recorded (`excluded_title:senior`), the key before its colon, and the detail after it. */
  reason: string;
  reasonKey: string;
  reasonDetail: string | null;
  /**
   * The AI's score and its one-line reason, when a run scored the job (`low_match` among them, and the company-site jobs it
   * scored), as on the job's row; on a row of several postings, the newest score among them. Null when none was scored.
   */
  match: Row['match'];
  /** When the job was last skipped, how many runs skipped its postings, all together, and in which run last. */
  skippedAt: string;
  timesSkipped: number;
  runId: string;
  /**
   * When the owner marked the job applied on the dashboard, or null while it is pending. A row is applied once any of its
   * postings is marked, and shows the newest mark, so a later repost of an opening the owner applied to is not pending again.
   */
  applied: { by: 'you'; at: string } | null;
  /**
   * When the owner discarded the job, or null. A row is discarded once any of its postings is, and shows the newest time. A row
   * is never both: when postings carry both a mark and a discard, the newer one stands and the other is null.
   */
  discardedAt: string | null;
  /** How many postings the row stands for: 1 for a job its site lists once. */
  postings: number;
  /** The row id of every posting, the newest first. Mark applied and Undo mark or clear each of them. */
  postingIds: string[];
  /** The postings' places, each once, the newest posting's first, at most 10; `placeCount` counts them all. */
  places: string[];
  placeCount: number;
  /** The newest time the tool opened the company site of any of the postings (company-site-opens.jsonl), or null. */
  companySiteOpen: CompanySiteOpenView | null;
  /**
   * The company's own page for the job, an https address, as it opened when the tool pressed the job site's button, and when:
   * the newest such page among the postings' opens, or null when none was kept. Once Naukri lists the job as applied, its page
   * has no button for the company's site any more, so this is the way there.
   */
  companyPage: { url: string; at: string } | null;
}

export type SkippedState = 'pending' | 'applied' | 'discarded';
export const SKIPPED_SORT_KEYS = ['skippedAt', 'title', 'company', 'postedAt', 'score'] as const;
export type SkippedSortKey = (typeof SKIPPED_SORT_KEYS)[number];

export interface SkippedQuery {
  /** The sites to list; every site when left out. */
  portals?: ReadonlySet<PortalId>;
  state: SkippedState;
  reasons?: ReadonlySet<string>;
  search?: string;
  from?: string;
  to?: string;
  /** The least and the most AI score of a row, 0 to 100: a row with no score is outside either. */
  scoreMin?: number;
  scoreMax?: number;
  /** True for rows the AI scored, false for rows it did not. */
  scored?: boolean;
  sort: SkippedSortKey;
  dir: 'asc' | 'desc';
  page: number;
  pageSize: number;
}

/** A page of the Skipped page's rows. Every number counts rows, one per opening, not postings. */
export interface SkippedList {
  rows: SkippedJob[];
  total: number;
  page: number;
  pageSize: number;
  /** Jobs still to apply to, jobs applied to, and jobs discarded, under the range, the search, and the reasons asked for. */
  counts: { pending: number; applied: number; discarded: number };
  /** Each reason with how many jobs of the state asked for it has, under the range and the search: the reason filter's counts. */
  reasons: Array<{ key: string; count: number }>;
}

/** ISO text that reads as a time, or null. */
function isoOrNull(value: unknown): string | null {
  const text = textOrNull(value);
  return text !== null && !Number.isNaN(timeOf(text)) ? text : null;
}

/** A company-site open as the page shows it, or null for none. */
function openView(open: CompanySiteOpen | undefined): CompanySiteOpenView | null {
  if (open === undefined) return null;
  const detail = redactedOrNull(open.detail);
  return { id: open.applicationId, result: open.result, at: open.at, detail: detail === null ? null : shorten(detail) };
}

/**
 * The company's page of the newest of some opens (oldest first) that kept one. Only an https address is passed on: a line written
 * before the page was kept has none, and anything else is treated as none.
 */
function companyPageOf(opens: readonly CompanySiteOpen[]): SkippedJob['companyPage'] {
  for (let index = opens.length - 1; index >= 0; index -= 1) {
    const url = httpsUrl(opens[index].companyUrl);
    if (url !== null) return { url, at: opens[index].at };
  }
  return null;
}

/**
 * How many runs skipped a posting: the distinct run ids of its skipped records. A run that left a company-site job out and then
 * scored it writes a second record for it, and that is still one skip; a record with no run id counts as its own.
 */
function runsSkipped(attempts: readonly ApplicationRecord[]): number {
  const runs = new Set<string>();
  let unnamed = 0;
  for (const attempt of attempts) {
    if (attempt.status !== 'skipped') continue;
    const runId = textOrNull(attempt.runId);
    if (runId === null) unnamed += 1;
    else runs.add(runId);
  }
  return runs.size + unnamed;
}

/** One posting as the Skipped page lists it, alone, or undefined when its newest record is not a skip the page lists. */
function skippedPostingOf(entry: JobEntry): SkippedJob | undefined {
  const record = entry.record;
  if (record === undefined || record.status !== 'skipped') return undefined;
  const reason = textOrNull(record.reason) ?? 'unknown';
  const colon = reason.indexOf(':');
  const reasonKey = (colon === -1 ? reason : reason.slice(0, colon)).trim();
  if (UNLISTED_SKIPS.has(reasonKey)) return undefined;
  const job = record.job;
  const location = textOrNull(job.location);
  const handAt = isoOrNull(entry.annotation?.appliedByHandAt);
  // Only the owner's own mark counts. The owner may apply elsewhere (LinkedIn, the company's site), which Naukri cannot know,
  // so nothing Naukri says, in its list of applications or on the job page, moves a job out of Pending. Not even after the tool
  // pressed Naukri's button for the company's site, which makes Naukri list the job as applied: the owner still applies there.
  // A posting recorded with the reason `discarded` (an earlier build wrote one when a run met a discarded job) is never pending:
  // it belongs to the Discarded view, from the owner's own time when it has one, else the record's.
  const discardedAt = isoOrNull(entry.annotation?.discardedAt) ?? (reasonKey === 'discarded' ? (isoOrNull(record.finishedAt) ?? isoOrNull(record.startedAt)) : null);
  // A job is one or the other: the owner's actions clear each other, and if an old file holds both, the newer stands.
  const discardWins = discardedAt !== null && (handAt === null || timeOf(discardedAt) > timeOf(handAt));
  const applied: SkippedJob['applied'] = handAt === null || discardWins ? null : { by: 'you', at: handAt };
  return {
    id: entry.row.id,
    portal: entry.row.portal,
    jobId: entry.row.jobId,
    title: textOrNull(job.title) ?? '',
    company: textOrNull(job.company) ?? '',
    location,
    experience: textOrNull(job.experienceText) ?? textOrNull(job.experience),
    salary: textOrNull(job.salaryText) ?? textOrNull(job.salary),
    postedAt: isoOrNull(job.postedAt),
    tags: stringList(job.tags, 12),
    url: httpsUrl(job.url),
    reason,
    reasonKey,
    reasonDetail: colon === -1 ? null : textOrNull(reason.slice(colon + 1)),
    match: entry.row.match,
    skippedAt: textOrNull(record.finishedAt) ?? textOrNull(record.startedAt) ?? '',
    timesSkipped: runsSkipped(entry.attempts),
    runId: record.runId,
    applied,
    discardedAt: discardWins ? discardedAt : null,
    postings: 1,
    postingIds: [entry.row.id],
    places: location === null ? [] : [location],
    placeCount: location === null ? 0 : 1,
    companySiteOpen: openView(entry.companySiteOpens.at(-1)),
    companyPage: companyPageOf(entry.companySiteOpens),
  };
}

/**
 * The opening a posting is one of, with the reason it was skipped for. A posting with no title or no company stands alone:
 * nothing then says which opening it is, and Mark applied on a row marks every posting of it.
 */
function openingKeyOf(posting: SkippedJob): string {
  if (posting.title === '' || posting.company === '') return `posting:${posting.id}`;
  return `${jobGroupKey(posting.portal, posting.title, posting.company)}|${posting.reasonKey}`;
}

/** The values that are there, in order. */
const present = <T>(values: ReadonlyArray<T | null>): T[] => values.filter((value): value is T => value !== null);

/** The item whose time is the newest, the first of them on a tie; null when there are none. */
function newestOf<T>(items: readonly T[], at: (item: T) => string): T | null {
  let newest: T | null = null;
  for (const item of items) if (newest === null || timeOrLowest(at(item)) > timeOrLowest(at(newest))) newest = item;
  return newest;
}

/** The postings of one opening, the newest skipped first, by id on a tie: the order its row takes them in. */
const newestSkippedFirst = (postings: readonly SkippedJob[]): SkippedJob[] =>
  [...postings].sort((a, b) => byNumber(timeOrLowest(b.skippedAt), timeOrLowest(a.skippedAt)) || a.id.localeCompare(b.id));

/**
 * The posting of an opening whose score is the newest, among postings in their row's order, the first of them on a tie; null when
 * none has a score. One read from a record has no time, and gives way to any that has.
 */
const newestScoredOf = (ordered: readonly SkippedJob[]): SkippedJob | null =>
  newestOf(
    ordered.filter((posting) => posting.match !== null),
    (posting) => posting.match?.at ?? '',
  );

/** The postings of one opening as one row: the newest posting's own fields, with what the postings add up to. */
function openingRow(postings: readonly SkippedJob[]): SkippedJob {
  const ordered = newestSkippedFirst(postings);
  // Each place once, compared without case, as the newest posting that has it writes it.
  const places = new Map<string, string>();
  for (const place of ordered.flatMap((posting) => posting.places)) {
    if (!places.has(place.toLowerCase())) places.set(place.toLowerCase(), place);
  }
  // The newest mark among the postings and the newest discard: a row is one or the other, the newer standing (a mark on a tie).
  const applied = newestOf(present(ordered.map((posting) => posting.applied)), (mark) => mark.at);
  const discarded = newestOf(present(ordered.map((posting) => posting.discardedAt)), (at) => at);
  const discardWins = discarded !== null && (applied === null || timeOf(discarded) > timeOf(applied.at));
  return {
    ...ordered[0],
    postedAt: newestOf(present(ordered.map((posting) => posting.postedAt)), (at) => at),
    timesSkipped: ordered.reduce((sum, posting) => sum + posting.timesSkipped, 0),
    applied: discardWins ? null : applied,
    discardedAt: discardWins ? discarded : null,
    // The newest score among the postings, which the detail of any posting with none of its own shows too (scoredPostingOf).
    match: newestScoredOf(ordered)?.match ?? null,
    postings: ordered.length,
    postingIds: ordered.map((posting) => posting.id),
    places: [...places.values()].slice(0, MAX_SKIPPED_PLACES),
    placeCount: places.size,
    companySiteOpen: newestOf(present(ordered.map((posting) => posting.companySiteOpen)), (open) => open.at),
    companyPage: newestOf(present(ordered.map((posting) => posting.companyPage)), (page) => page.at),
  };
}

/** The postings of one opening, and the row the page shows for them. */
interface SkippedOpening {
  row: SkippedJob;
  postings: SkippedJob[];
}

/** Every opening the page lists, with its postings, in no particular order. */
function skippedOpenings(dataset: Dataset): SkippedOpening[] {
  const openings = new Map<string, SkippedJob[]>();
  for (const entry of dataset.byId.values()) {
    const posting = skippedPostingOf(entry);
    if (posting === undefined) continue;
    const key = openingKeyOf(posting);
    const postings = openings.get(key);
    if (postings === undefined) openings.set(key, [posting]);
    else postings.push(posting);
  }
  return [...openings.values()].map((postings) => ({ row: openingRow(postings), postings }));
}

/** Every skipped job the page lists, one row per opening, in no particular order. */
export function skippedJobs(dataset: Dataset): SkippedJob[] {
  return skippedOpenings(dataset).map((opening) => opening.row);
}

/**
 * The job whose score a job's detail shows, and whose kept description stands in for the job's own when it has none: the job
 * itself when it has a score, however old, else, for a job the Skipped page lists, the posting of its opening (the page's own
 * grouping: site, title, company, and reason) whose score is the newest, the one the opening's row shows. A run scores one
 * posting per opening, so a newer posting of a scored opening has none of its own. Undefined when no posting has a score.
 */
export function scoredPostingOf(dataset: Dataset, entry: JobEntry): JobEntry | undefined {
  if (entry.row.match !== null) return entry;
  const own = skippedPostingOf(entry);
  if (own === undefined) return undefined;
  const key = openingKeyOf(own);
  const scored: SkippedJob[] = [];
  for (const other of dataset.byId.values()) {
    if (other.row.match === null || other.row.portal !== entry.row.portal) continue;
    const posting = skippedPostingOf(other);
    if (posting !== undefined && openingKeyOf(posting) === key) scored.push(posting);
  }
  const newest = newestScoredOf(newestSkippedFirst(scored));
  return newest === null ? undefined : dataset.byId.get(newest.id);
}

const SKIPPED_COMPARE: Record<SkippedSortKey, (a: SkippedJob, b: SkippedJob) => number> = {
  skippedAt: (a, b) => byNumber(timeOrLowest(a.skippedAt), timeOrLowest(b.skippedAt)),
  title: (a, b) => a.title.localeCompare(b.title),
  company: (a, b) => a.company.localeCompare(b.company),
  postedAt: (a, b) => byNumber(timeOrLowest(a.postedAt), timeOrLowest(b.postedAt)),
  // Two rows with no score are equal here; buildSkipped puts a row with none after every row with one.
  score: (a, b) => byNumber(a.match?.score ?? 0, b.match?.score ?? 0),
};

/**
 * The page of skipped jobs the query asks for, with the counts its tabs and reason filter show. A row is in the date range when
 * its newest skip is, matches the search when any of its postings' title, company, or place does, and passes the score filter
 * by its own score (the newest among its postings).
 */
export function buildSkipped(dataset: Dataset, query: SkippedQuery): SkippedList {
  const needle = query.search?.toLowerCase();
  const inScope = skippedOpenings(dataset)
    .filter(({ row, postings }) => {
      if (query.from !== undefined || query.to !== undefined) {
        const day = row.skippedAt === '' ? '' : dataset.dayKey(row.skippedAt);
        if (query.from !== undefined && day < query.from) return false;
        if (query.to !== undefined && day > query.to) return false;
      }
      if (!scoreFits(row.match, query.scoreMin, query.scoreMax, query.scored)) return false;
      if (needle === undefined) return true;
      return postings.some((job) => `${job.title} ${job.company} ${job.location ?? ''}`.toLowerCase().includes(needle));
    })
    .map(({ row }) => row);
  const stateOf = (job: SkippedJob): SkippedState => (job.discardedAt !== null ? 'discarded' : job.applied === null ? 'pending' : 'applied');
  const reasonFits = (job: SkippedJob): boolean => query.reasons === undefined || query.reasons.has(job.reasonKey);
  const counts = { pending: 0, applied: 0, discarded: 0 };
  const reasons = new Map<string, number>();
  for (const job of inScope) {
    if (reasonFits(job)) counts[stateOf(job)] += 1;
    if (stateOf(job) === query.state) reasons.set(job.reasonKey, (reasons.get(job.reasonKey) ?? 0) + 1);
  }
  const sign = query.dir === 'asc' ? 1 : -1;
  // By score, a row with no score comes last whichever way the column runs, as on the Applications table.
  const unscoredLast = (a: SkippedJob, b: SkippedJob): number =>
    query.sort !== 'score' || (a.match === null) === (b.match === null) ? 0 : a.match === null ? 1 : -1;
  const matched = inScope
    .filter((job) => stateOf(job) === query.state && reasonFits(job))
    .sort(
      (a, b) =>
        unscoredLast(a, b) ||
        sign * SKIPPED_COMPARE[query.sort](a, b) ||
        byNumber(timeOrLowest(b.skippedAt), timeOrLowest(a.skippedAt)) ||
        a.id.localeCompare(b.id),
    );
  return {
    rows: matched.slice((query.page - 1) * query.pageSize, query.page * query.pageSize),
    total: matched.length,
    page: query.page,
    pageSize: query.pageSize,
    counts,
    reasons: [...reasons.entries()].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0])).map(([key, count]) => ({ key, count })),
  };
}

// ---------------------------------------------------------------------------------------------------------------------
// Companies

export interface CompanyRow {
  company: string;
  applications: number;
  unknown: number;
  newestStatus: string | null;
  newestAt: string | null;
  stages: Array<{ stage: Stage; count: number }>;
  avgMatch: number | null;
  /** The tool has applied to as many jobs at this company as the per-company limit allows, on at least one site. */
  capReached: boolean;
  /** The applications by site, and on which sites the limit is reached: it counts each site on its own. */
  bySite: Partial<Record<PortalId, number>>;
  capReachedBySite: Partial<Record<PortalId, boolean>>;
  /** The unknown outcomes by site, so the page can say where to check each. */
  unknownBySite: Partial<Record<PortalId, number>>;
  /** Applications per day over the last 30 days, oldest first. */
  spark: number[];
}

const COMPANY_SPARK_DAYS = 30;

export function buildCompanies(dataset: Dataset, perCompanyLimit: number): CompanyRow[] {
  const sparkDays = listDays(addDays(dataset.today, -(COMPANY_SPARK_DAYS - 1)), dataset.today);
  interface Acc {
    names: Map<string, number>;
    rows: Row[];
  }
  const groups = new Map<string, Acc>();
  for (const row of dataset.rows) {
    if (!TRACKED.has(row.kind)) continue;
    const key = row.company.trim().toLowerCase();
    const group: Acc = groups.get(key) ?? { names: new Map<string, number>(), rows: [] };
    group.names.set(row.company.trim(), (group.names.get(row.company.trim()) ?? 0) + 1);
    group.rows.push(row);
    groups.set(key, group);
  }
  const companies: CompanyRow[] = [];
  for (const group of groups.values()) {
    const name = [...group.names.entries()].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))[0]?.[0] ?? '';
    let newest: { value: string; at: string; time: number } | undefined;
    const stages = new Map<Stage, number>();
    const scores: number[] = [];
    for (const row of group.rows) {
      stages.set(row.stage, (stages.get(row.stage) ?? 0) + 1);
      if (row.naukri?.arsScore != null) scores.push(row.naukri.arsScore);
      const at = row.status?.at;
      const time = at == null ? Number.NaN : timeOf(at);
      if (row.status?.text && !Number.isNaN(time) && (newest === undefined || time > newest.time)) {
        newest = { value: row.status.text, at: at as string, time };
      }
    }
    // The limit counts each site on its own (the owner's decision): a company that is full on Naukri is still open on Indeed.
    const bySite: Partial<Record<PortalId, number>> = {};
    const botMadeBySite: Partial<Record<PortalId, number>> = {};
    const unknownBySite: Partial<Record<PortalId, number>> = {};
    for (const row of group.rows) {
      bySite[row.portal] = (bySite[row.portal] ?? 0) + 1;
      if (row.kind === 'application' || row.kind === 'unknown') botMadeBySite[row.portal] = (botMadeBySite[row.portal] ?? 0) + 1;
      if (row.kind === 'unknown') unknownBySite[row.portal] = (unknownBySite[row.portal] ?? 0) + 1;
    }
    const capReachedBySite: Partial<Record<PortalId, boolean>> = {};
    for (const site of SITES) capReachedBySite[site.id] = perCompanyLimit > 0 && (botMadeBySite[site.id] ?? 0) >= perCompanyLimit;
    // The trend leaves out a row with no date of its own (Row.appliedDateKnown); the count above takes it.
    const perDay = tally(group.rows.filter((row) => row.appliedDateKnown).map((row) => dataset.dayKey(row.appliedAt)));
    companies.push({
      company: name,
      applications: group.rows.length,
      unknown: group.rows.filter((row) => row.kind === 'unknown').length,
      newestStatus: newest?.value ?? null,
      newestAt: newest?.at ?? null,
      stages: STAGE_ORDER.filter((stage) => stages.has(stage)).map((stage) => ({ stage, count: stages.get(stage) ?? 0 })),
      avgMatch: scores.length > 0 ? Math.round((scores.reduce((sum, score) => sum + score, 0) / scores.length) * 10) / 10 : null,
      capReached: Object.values(capReachedBySite).some(Boolean),
      bySite,
      capReachedBySite,
      unknownBySite,
      spark: sparkDays.map((day) => perDay.get(day) ?? 0),
    });
  }
  return companies.sort((a, b) => b.applications - a.applications || a.company.localeCompare(b.company));
}

// ---------------------------------------------------------------------------------------------------------------------
// Answers

export interface AnswerGroup {
  key: string;
  text: string;
  type: string;
  options: string[] | null;
  /** Times the question was put: answered, plus stopped at. */
  timesAsked: number;
  /** Times an application stopped at the question because no tier could answer it. */
  blocked: number;
  /** The distribution of answers given, most common first. `flagged` is how many of them the owner flagged as wrong. */
  answers: Array<{ label: string; count: number; flagged: number }>;
  sources: Record<AnswerSource, number>;
  /** The sites of the applications the question was asked in. */
  sites: PortalId[];
  avgConfidence: number | null;
  flaggedWrong: number;
  /**
   * Nothing usable answers the question yet: it stopped an application, or was last guessed, and was not answered since, or
   * every answer was flagged.
   */
  needsRule: boolean;
  /**
   * Two lines for `defaultAnswers` in the profile: a match line, a single-quoted string that holds the pattern as it is, and the
   * answer line, a double-quoted one. Null when no answer fit to be written exists: none was given (the question only stopped
   * applications), the most common one is flagged, was cut, or held a contact detail, or there is no wording to match on. An
   * answer is never changed to make it fit, and never a placeholder.
   */
  suggestedRule: string | null;
  /**
   * The pattern of the match line, as it goes between the single quotes of `- match: '...'`: the regular expression itself,
   * since a backslash means nothing special in a single-quoted YAML string. Null when the question has no wording to match on.
   * Given also when `suggestedRule` is null, so the page can show the pattern and ask the owner to write the answer.
   */
  suggestedMatch: string | null;
  lastAskedAt: string | null;
  applications: Array<{ id: string; title: string; company: string }>;
  applicationCount: number;
}

const STOP_WORDS = new Set(
  (
    'a an the and or of in on at to for from with by as is are was were be been am do does did have has had will would can could ' +
    'should shall may might you your yours we our us i my me it its this that these those what which who whom when where why how ' +
    'many much any please kindly enter select choose provide mention specify tell state give if not no yes than then there their ' +
    'they them so such just also all some per etc'
  ).split(' '),
);

const MAX_RULE_WORDS = 4;
/** A straight or curly apostrophe, with a possessive "s" after it or alone. */
const APOSTROPHE_S = new RegExp(`['${String.fromCharCode(0x2019)}]s\\b`, 'g');
const APOSTROPHE = new RegExp(`['${String.fromCharCode(0x2019)}]`, 'g');
/** The most an answer in a suggested rule may hold: the limit of a note. A longer answer is not suggested, since cutting it would change it. */
const MAX_RULE_ANSWER_CHARS = 4000;
/** The longest an answer is shown as one line in the distribution. */
const MAX_LABEL_CHARS = 160;

const escapeRegex = (text: string): string => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/** The characters a double-quoted YAML string must have written as escapes: a backslash, a quote, controls, and the line and paragraph separators. */
const YAML_ESCAPED = new RegExp(`[\\\\"\\u0000-\\u001f\\u007f-\\u009f${String.fromCharCode(0x2028, 0x2029)}]`, 'g');

/**
 * Text for inside a double-quoted YAML string, exactly as it is: a backslash and a quote are escaped, and a line break, a tab,
 * and any other control character are written as escapes, so the string reads back as the text it came from.
 */
function yamlQuoted(text: string): string {
  return text.replace(YAML_ESCAPED, (char) => {
    if (char === '\\') return '\\\\';
    if (char === '"') return '\\"';
    if (char === '\n') return '\\n';
    if (char === '\r') return '\\r';
    if (char === '\t') return '\\t';
    return `\\u${char.charCodeAt(0).toString(16).padStart(4, '0')}`;
  });
}

/**
 * The distinctive words of a question: no filler words and no numbers, the first few, in the order asked. A word of one letter
 * counts (c, r) unless it is filler. An apostrophe is dropped with a possessive "s" ("manager's" is "manager"), so it never
 * leaves a stray letter behind.
 */
function distinctiveWords(text: string): string[] {
  const words = text
    .toLowerCase()
    .replace(/\[(?:email|phone)\]/g, ' ')
    .replace(APOSTROPHE_S, '')
    .replace(APOSTROPHE, '')
    .replace(/[^a-z0-9+#.]+/g, ' ')
    .split(' ')
    .map((word) => word.replace(/^\.+|\.+$/g, ''))
    .filter((word) => /[a-z]/.test(word));
  const distinctive = words.filter((word) => !STOP_WORDS.has(word) && !/^\d/.test(word));
  return (distinctive.length > 0 ? distinctive : words).slice(0, MAX_RULE_WORDS);
}

/** Text for inside a single-quoted YAML string: nothing is escaped there except the quote itself, which is written twice. */
const yamlSingleQuoted = (text: string): string => text.replace(/'/g, "''");

/**
 * The pattern for one word of a suggested rule. `\b` says whole word and is plain to read: `\bgo\b` is not in "Google" and
 * `\bsql\b` not in "NoSQL". A one-letter word (c, r) is also refused before a plus or a hash, so `c` is not in "C++" or "C#". A
 * word that holds a plus or a hash (c++, c#, f#) is escaped and kept between lookarounds, since `\b` needs a letter or a digit
 * beside it.
 */
function wordPattern(word: string): string {
  const escaped = escapeRegex(word);
  if (/[+#]/.test(word)) return `(?<![a-z0-9])${escaped}(?![a-z0-9+#])`;
  const whole = String.raw`\b${escaped}\b`;
  return word.length === 1 ? `${whole}(?![+#])` : whole;
}

/**
 * The pattern of a suggested rule's match line: the question's distinctive words in order, each as a whole word (see
 * `wordPattern`), so it does not match inside a longer one. It is written for a single-quoted YAML string, where a backslash
 * stays as it is, so it is the regular expression itself. Null when the question has no words to match on.
 */
export function suggestMatch(questionText: string): string | null {
  const words = distinctiveWords(questionText);
  if (words.length === 0) return null;
  return yamlSingleQuoted(words.map(wordPattern).join('.*'));
}

/**
 * Whether an answer can go into a rule as it is: it is there, no longer than a rule answer may be, does not end in "..." (the
 * mark of text cut short), and holds no email address or phone number, which a response replaces.
 */
function fitForRule(text: string): boolean {
  return text !== '' && text.length <= MAX_RULE_ANSWER_CHARS && !text.endsWith('...') && redactContacts(text) === text;
}

/**
 * A rule for `defaultAnswers` in the profile, as two lines of YAML: the match line, single-quoted so its backslashes mean what
 * they say, and the answer line, double-quoted with a quote and a backslash escaped. Null when there is no pattern, or no
 * answer, or the answer is not fit to be written as it is (see `fitForRule`): a rule never carries a changed answer or a
 * placeholder.
 */
export function suggestRule(questionText: string, answer: string | null): string | null {
  const match = suggestMatch(questionText);
  if (match === null || answer === null || !fitForRule(answer)) return null;
  return `- match: '${match}'\n  answer: "${yamlQuoted(answer)}"`;
}

/** What an answer picked or said, as recorded: the option texts joined for a choice question, the text otherwise. */
function rawAnswer(record: QaRecord): string {
  const picked = pickedOptions(record);
  if (picked.length > 0) return picked.join('; ');
  return typeof record.answer.text === 'string' ? record.answer.text.trim() : '';
}

/** An answer shown as one line: contact details replaced, and cut when long. */
function answerLabel(raw: string): string {
  const label = redactContacts(raw);
  return label.length > MAX_LABEL_CHARS ? `${label.slice(0, MAX_LABEL_CHARS - 3)}...` : label;
}

/**
 * What a rule would answer with: the one option picked (the first, when the answer picked several, since a rule picks one), or
 * the text said, whole. Null when it is not fit to be written as it is.
 */
function ruleAnswer(record: QaRecord, raw: string): string | null {
  const [first] = pickedOptions(record);
  const text = (first ?? raw).trim();
  return fitForRule(text) ? text : null;
}

const MAX_ANSWER_LABELS = 25;
const MAX_GROUP_APPLICATIONS = 200;

export function buildAnswers(dataset: Dataset): AnswerGroup[] {
  interface Label {
    label: string;
    /** What a rule would answer with, or null when this answer is not fit to be written into one. */
    ruleText: string | null;
    count: number;
    flagged: number;
    /** How many of the answers with this text came from a source other than a guess. */
    answered: number;
  }
  interface Acc {
    key: string;
    text: string;
    type: string;
    options: string[] | null;
    newest: number;
    lastAskedAt: string | null;
    asked: number;
    blocked: number;
    flagged: number;
    labels: Map<string, Label>;
    sources: Record<AnswerSource, number>;
    confidences: number[];
    lastAnswered: number;
    lastBlocked: number;
    /** When the question was last guessed; a guess is not an answer, so it never moves `lastAnswered`. */
    lastGuessed: number;
    applications: Map<string, number>;
  }
  const groups = new Map<string, Acc>();
  const groupFor = (key: string, text: string, type: string, options: string[] | null): Acc => {
    const existing = groups.get(key);
    if (existing) return existing;
    const created: Acc = {
      key,
      text,
      type,
      options,
      newest: Number.NEGATIVE_INFINITY,
      lastAskedAt: null,
      asked: 0,
      blocked: 0,
      flagged: 0,
      labels: new Map(),
      sources: { ai: 0, rule: 0, cache: 0, human: 0, guess: 0, note: 0 },
      confidences: [],
      lastAnswered: Number.NEGATIVE_INFINITY,
      lastBlocked: Number.NEGATIVE_INFINITY,
      lastGuessed: Number.NEGATIVE_INFINITY,
      applications: new Map(),
    };
    groups.set(key, created);
    return created;
  };
  const touch = (group: Acc, at: unknown, text: string, type: string, options: string[] | null) => {
    const when = typeof at === 'string' && !Number.isNaN(timeOf(at)) ? timeOf(at) : Number.NEGATIVE_INFINITY;
    // The wording of the newest asking is the one shown.
    if (when >= group.newest) {
      group.newest = when;
      group.text = text;
      group.type = type;
      group.options = options;
      if (typeof at === 'string' && when !== Number.NEGATIVE_INFINITY) group.lastAskedAt = at;
    }
    return when;
  };

  for (const record of dataset.qa) {
    const options = stringList(record.question.options, 100);
    const group = groupFor(record.question.key, record.question.text, String(record.question.type ?? 'text'), options.length > 0 ? options : null);
    const when = touch(group, record.at, record.question.text, String(record.question.type ?? 'text'), options.length > 0 ? options : null);
    group.asked += 1;
    const guessed = record.answer.source === 'guess';
    if (guessed) group.lastGuessed = Math.max(group.lastGuessed, when);
    else group.lastAnswered = Math.max(group.lastAnswered, when);
    if (Object.hasOwn(group.sources, record.answer.source)) group.sources[record.answer.source as AnswerSource] += 1;
    if (typeof record.answer.confidence === 'number' && Number.isFinite(record.answer.confidence)) group.confidences.push(record.answer.confidence);
    const flagged = dataset.flagged.has(flaggedAnswerKey(record.applicationId, record.question.key));
    if (flagged) group.flagged += 1;
    // Answers are told apart by what they say in full, not by the cut line that is shown.
    const raw = rawAnswer(record);
    const labelKey = normalizeText(raw);
    const entry = group.labels.get(labelKey) ?? { label: answerLabel(raw), ruleText: ruleAnswer(record, raw), count: 0, flagged: 0, answered: 0 };
    entry.count += 1;
    // A guess is no answer, and a note is written for one job: neither is ever offered as a rule.
    if (!guessed && record.answer.source !== 'note') entry.answered += 1;
    if (flagged) entry.flagged += 1;
    group.labels.set(labelKey, entry);
    group.applications.set(record.applicationId, Math.max(group.applications.get(record.applicationId) ?? Number.NEGATIVE_INFINITY, when));
  }

  for (const record of dataset.records) {
    const blocked = record.blockedBy;
    if (blocked === undefined || blocked === null || typeof blocked.text !== 'string' || typeof blocked.type !== 'string') continue;
    const options = stringList(blocked.options, 100);
    const key = questionKey(blocked.text, blocked.type as Parameters<typeof questionKey>[1], options.length > 0 ? options : undefined);
    const group = groupFor(key, blocked.text, blocked.type, options.length > 0 ? options : null);
    const when = touch(group, record.finishedAt, blocked.text, blocked.type, options.length > 0 ? options : null);
    group.asked += 1;
    group.blocked += 1;
    group.lastBlocked = Math.max(group.lastBlocked, when);
    group.applications.set(record.id, Math.max(group.applications.get(record.id) ?? Number.NEGATIVE_INFINITY, when));
  }

  const titles = new Map<string, { title: string; company: string }>();
  for (const row of dataset.rows) titles.set(row.id, { title: row.title, company: row.company });

  const answers: AnswerGroup[] = [];
  for (const group of groups.values()) {
    // The question's own words and options go out with contact details replaced too; the key was made from the original.
    const text = redactContacts(group.text);
    const options = group.options === null ? null : group.options.map(redactContacts);
    const labels = [...group.labels.values()].sort((a, b) => b.count - a.count || a.label.localeCompare(b.label));
    // A flagged answer is never suggested, nor is one that says the same as a flagged one: the bot's cache refuses both.
    // A guess is never suggested either: only an answer some source gave counts.
    const usable = labels.filter((label) => label.label !== '');
    const best = usable.find((label) => label.flagged === 0 && label.answered > 0);
    const allFlagged = usable.length > 0 && usable.every((label) => label.flagged > 0);
    const guessedSince = group.lastGuessed !== Number.NEGATIVE_INFINITY && group.lastGuessed >= group.lastAnswered;
    const needsRule = allFlagged || (group.blocked > 0 && group.lastBlocked >= group.lastAnswered) || guessedSince;
    const applications = [...group.applications.entries()]
      .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
      .map(([id]) => ({ id, ...(titles.get(id) ?? { title: 'Unknown job', company: '' }) }));
    answers.push({
      key: group.key,
      text,
      type: group.type,
      options,
      timesAsked: group.asked,
      blocked: group.blocked,
      answers: labels.slice(0, MAX_ANSWER_LABELS).map(({ label, count, flagged }) => ({ label, count, flagged })),
      sources: group.sources,
      // An application id is `<site>:<jobId>`, so the sites come from the ids.
      sites: [...new Set([...group.applications.keys()].map((id) => id.split(':', 1)[0]))].filter(isSiteId),
      avgConfidence:
        group.confidences.length > 0
          ? Math.round((group.confidences.reduce((sum, value) => sum + value, 0) / group.confidences.length) * 100) / 100
          : null,
      flaggedWrong: group.flagged,
      needsRule,
      suggestedRule: suggestRule(text, best?.ruleText ?? null),
      suggestedMatch: suggestMatch(text),
      lastAskedAt: group.lastAskedAt,
      applications: applications.slice(0, MAX_GROUP_APPLICATIONS),
      applicationCount: applications.length,
    });
  }
  return answers.sort((a, b) => b.timesAsked - a.timesAsked || (b.lastAskedAt ?? '').localeCompare(a.lastAskedAt ?? '') || a.text.localeCompare(b.text));
}

// ---------------------------------------------------------------------------------------------------------------------
// Runs

export interface RunRow {
  runId: string;
  portal: PortalId;
  startedAt: string;
  finishedAt: string | null;
  durationMs: number | null;
  dryRun: boolean;
  /** Null for a run from before runs were recorded. */
  filters: RunFilters | null;
  /** `perDay` is null for a run from before the daily limit. */
  caps: { perRun: number; perCompany: number; perDay: number | null; consecutiveFailures: number } | null;
  counts: {
    applied: number;
    skipped: Record<string, number>;
    failed: number;
    leftOutCompanySite: number | null;
    leftOutUntrusted: number | null;
  };
  stoppedBecause: string | null;
  inProgress: boolean;
}

/** What a run did, counted from the records it wrote. The left-out counts are not in the records. */
function countRecords(records: readonly ApplicationRecord[]): RunRow['counts'] {
  const skipped: Record<string, number> = {};
  let applied = 0;
  let failed = 0;
  for (const record of records) {
    if (record.status === 'applied') applied += 1;
    else if (record.status === 'failed') failed += 1;
    else {
      const key = reasonKey(record.reason);
      skipped[key] = (skipped[key] ?? 0) + 1;
    }
  }
  return { applied, skipped, failed, leftOutCompanySite: null, leftOutUntrusted: null };
}

const DIED_REASON = 'no end was recorded; the run may have stopped abruptly';

/**
 * Every run, newest first: those in the run log, and those only the records show (from before runs were logged, whose
 * settings are unknown). A run with a start and no end is in progress while its state file is fresh, and one that died after.
 */
export function buildRuns(
  runs: readonly RunEvent[],
  records: readonly ApplicationRecord[],
  inProgress: readonly RunInProgress[],
): RunRow[] {
  const byRun = new Map<string, ApplicationRecord[]>();
  for (const record of records) {
    const list = byRun.get(record.runId) ?? [];
    list.push(record);
    byRun.set(record.runId, list);
  }
  const ids = new Set<string>([...runs.map((line) => line.runId), ...byRun.keys()]);
  const rows: RunRow[] = [];
  for (const runId of ids) {
    const mine = byRun.get(runId) ?? [];
    const info = runInfoOf(runId, runs, records);
    if (info === null) continue;
    const lines = runs.filter((line) => line.runId === runId);
    const started = lines.find((line) => line.event === 'started');
    const finished = lines.filter((line) => line.event === 'finished').at(-1);
    const caps = (started ?? finished)?.caps ?? null;
    const live = inProgress.some((run) => run.runId === runId);
    const start = timeOf(info.startedAt);
    const end = info.finishedAt === null ? Number.NaN : timeOf(info.finishedAt);
    const counts =
      finished?.counts !== undefined
        ? {
            applied: finished.counts.applied,
            skipped: { ...finished.counts.skipped },
            failed: finished.counts.failed,
            leftOutCompanySite: finished.counts.leftOutCompanySite,
            leftOutUntrusted: finished.counts.leftOutUntrusted,
          }
        : countRecords(mine);
    const logged = lines.length > 0;
    rows.push({
      runId,
      // The site from the run's own line; a run from before runs were logged is Naukri's, as its records say.
      portal: (started ?? finished)?.portal ?? mine[0]?.portal ?? 'naukri',
      startedAt: info.startedAt,
      finishedAt: info.finishedAt,
      durationMs: !Number.isNaN(start) && !Number.isNaN(end) && end >= start ? end - start : null,
      dryRun: info.dryRun,
      filters: info.filters,
      caps: caps
        ? { perRun: caps.perRun, perCompany: caps.perCompany, perDay: caps.perDay ?? null, consecutiveFailures: caps.consecutiveFailures }
        : null,
      counts,
      stoppedBecause: finished?.stoppedBecause ?? (logged && finished === undefined && !live ? DIED_REASON : null),
      inProgress: live,
    });
  }
  return rows.sort((a, b) => timeOf(b.startedAt) - timeOf(a.startedAt) || b.runId.localeCompare(a.runId));
}

// ---------------------------------------------------------------------------------------------------------------------
// Profile refreshes: `npm run refresh` keeps each site's profile fresh for recruiters and writes one line per site per refresh
// (profile-refresh.jsonl). The Health page shows each site's newest refresh and what it read of the profile's visibility, the
// Overview lists a site that needs the owner, and the Visibility page shows Naukri's.

/** The refreshes that did their work: Naukri recorded the profile as changed, or the site was opened while logged in. */
const REFRESH_WORKED: ReadonlySet<RefreshResult> = new Set<RefreshResult>(['refreshed', 'visited']);

/**
 * The refreshes that ran and did not work, other than an expired login: the site showed a check, something failed, or Naukri
 * did not count the saved headline as a change. The refresh's own line says what happened, and often what to do about it.
 */
const REFRESH_PROBLEMS: ReadonlySet<RefreshResult> = new Set<RefreshResult>(['check_shown', 'failed', 'unchanged']);

/** A Naukri profile that last changed more than this many days ago is shown as needing a refresh. */
export const PROFILE_STALE_DAYS = 2;

/** The window the refreshes are counted over, up to now. */
const REFRESH_WINDOW_MS = 7 * DAY_MS;

/** The Naukri refreshes the Visibility page lists. */
const RECENT_REFRESHES = 10;

/** A refresh as the pages show it: when it ended, what came of it, and its one line (contact details replaced, cut short). */
export interface RefreshView {
  at: string;
  result: RefreshResult;
  detail: string | null;
}

/** A fact a refresh read, with when that refresh ended. */
export interface RefreshFact<T> {
  value: T;
  at: string;
}

/**
 * A site's profile as its refreshes read it, each fact from the newest refresh that read it: Naukri's last change to the
 * profile (as ISO text), Indeed's Sourcing status, and Wellfound's job-search status, the profile steps it still asks for, and
 * when it last recorded the owner as active. A fact no refresh has read, or another site's, is null.
 */
export interface RefreshVisibility {
  profileChangedAt: RefreshFact<string> | null;
  sourcingStatus: RefreshFact<string> | null;
  employersCanFindYou: RefreshFact<boolean> | null;
  jobSearchStatus: RefreshFact<string> | null;
  visibleToRecruiters: RefreshFact<boolean> | null;
  pendingProfileSteps: RefreshFact<number> | null;
  lastActive: RefreshFact<string> | null;
}

/**
 * What about a site's refresh needs the owner. On the newest refresh that ran (SiteRefresh.judged): it found the saved login
 * expired (`login_needed`), or it showed a check, failed, or saved the headline without Naukri counting it (`refresh_problem`;
 * its own line says what happened). On the newest reading of each fact: Naukri's profile last changed more than
 * PROFILE_STALE_DAYS days ago (`profile_stale`); Indeed's Sourcing status hides the resume from employers
 * (`employers_cannot_find`); Wellfound's job-search status hides the profile (`hidden_from_recruiters`), or Wellfound still
 * asks for profile steps (`profile_steps`).
 */
export type RefreshWarning = 'login_needed' | 'refresh_problem' | 'profile_stale' | 'employers_cannot_find' | 'hidden_from_recruiters' | 'profile_steps';

export interface SiteRefresh {
  site: PortalId;
  /** The newest refresh, whatever came of it, one left for later (`busy`) too; null when the site has none. */
  last: RefreshView | null;
  /**
   * The newest refresh that was not left for later, which the warnings go by: a refresh left for later learned nothing, so it
   * neither raises a warning nor clears one. Null when there is none.
   */
  judged: RefreshView | null;
  /** When the newest refresh that worked (refreshed or visited) ended; null when none has. */
  lastWorkedAt: string | null;
  /** The refreshes that ended in the last 7 days: all of them, those that worked, and those left for later. */
  lastWeek: { all: number; worked: number; busy: number };
  visibility: RefreshVisibility;
  /**
   * Naukri: the newest refresh that dealt with the headline only visited the profile, as with NAUKRI_REFRESH_HEADLINE=false, so
   * the refreshes do not move the profile's last-change time. False on the other sites.
   */
  headlineOff: boolean;
  warnings: RefreshWarning[];
}

/** One site's refreshes, oldest first: by when each ended, then in the order written. A line whose time does not read is left out. */
function refreshesOf(records: readonly ProfileRefreshRecord[], site: PortalId): ProfileRefreshRecord[] {
  return records
    .map((record, index) => ({ record, index, time: timeOf(record.at) }))
    .filter(({ record, time }) => record.site === site && !Number.isNaN(time))
    .sort((a, b) => a.time - b.time || a.index - b.index)
    .map(({ record }) => record);
}

function refreshView(record: ProfileRefreshRecord): RefreshView {
  const detail = redactedOrNull(record.detail);
  return { at: record.at, result: record.result, detail: detail === null ? null : shorten(detail) };
}

/** A refresh's own line as a sentence: a capital first and a full stop last. */
function asSentence(text: string): string {
  const line = text.trim();
  return line.charAt(0).toUpperCase() + line.slice(1) + (/[.!?]$/.test(line) ? '' : '.');
}

/**
 * What a refresh that ran and did not work (REFRESH_PROBLEMS) came to, for the Needs attention list, with its own line, which
 * may be the only place that says what to do (a headline at Naukri's length limit, say).
 */
function refreshProblemText(site: PortalId, judged: RefreshView): string {
  const own = judged.detail === null ? '' : ` ${asSentence(judged.detail)}`;
  switch (judged.result) {
    case 'check_shown':
      return `The refresh stopped at a check.${own} Run ${checkLoginCommand(site)}, pass the check in the window, then run npm run refresh:${site}.`;
    case 'unchanged':
      return `The refresh did not count.${own}`;
    default:
      return `The refresh failed.${own === '' ? ` Run npm run refresh:${site} to try again.` : own}`;
  }
}

/** The newest value `read` finds in some refreshes (oldest first), with when its refresh ended; null when none has one. */
function newestFact<T>(refreshes: readonly ProfileRefreshRecord[], read: (record: ProfileRefreshRecord) => T | null): RefreshFact<T> | null {
  for (let index = refreshes.length - 1; index >= 0; index -= 1) {
    const value = read(refreshes[index]);
    if (value !== null) return { value, at: refreshes[index].at };
  }
  return null;
}

// A site's facts are read from a refresh of that site only, so nothing another site's part of a line holds goes further.
const naukriFacts = (record: ProfileRefreshRecord) => (record.site === 'naukri' ? record.naukri : undefined);
const indeedFacts = (record: ProfileRefreshRecord) => (record.site === 'indeed' ? record.indeed : undefined);
const wellfoundFacts = (record: ProfileRefreshRecord) => (record.site === 'wellfound' ? record.wellfound : undefined);

/** A status as a refresh read it, cut short, or null. */
const statusOrNull = (value: unknown): string | null => {
  const text = textOrNull(value);
  return text === null ? null : shorten(text, 80);
};

/**
 * A site's profile from its refreshes (oldest first), each fact from the newest refresh that read it and checked for its type.
 * Naukri's last change is the one after the headline was saved, or the one before when the page gave none after; Naukri words
 * it in India time.
 */
function visibilityOf(refreshes: readonly ProfileRefreshRecord[]): RefreshVisibility {
  return {
    profileChangedAt: newestFact(refreshes, (record) => {
      const naukri = naukriFacts(record);
      return textOrNull(isoTime(naukri?.modifiedAfter)) ?? textOrNull(isoTime(naukri?.modifiedBefore));
    }),
    sourcingStatus: newestFact(refreshes, (record) => statusOrNull(indeedFacts(record)?.sourcingStatus)),
    employersCanFindYou: newestFact(refreshes, (record) => booleanOrNull(indeedFacts(record)?.employersCanFindYou)),
    jobSearchStatus: newestFact(refreshes, (record) => statusOrNull(wellfoundFacts(record)?.status)),
    visibleToRecruiters: newestFact(refreshes, (record) => booleanOrNull(wellfoundFacts(record)?.visibleToRecruiters)),
    pendingProfileSteps: newestFact(refreshes, (record) => {
      const steps = numberOrNull(wellfoundFacts(record)?.pendingProfileSteps);
      return steps === null ? null : Math.max(0, Math.round(steps));
    }),
    lastActive: newestFact(refreshes, (record) => isoOrNull(wellfoundFacts(record)?.lastActive)),
  };
}

/**
 * Whether the newest Naukri refresh that dealt with the headline only visited the profile, as NAUKRI_REFRESH_HEADLINE=false
 * makes it do: its result is `visited` and its headline `not_changed` (a failed save also says `not_changed`, but failed).
 */
function headlineOffOf(refreshes: readonly ProfileRefreshRecord[]): boolean {
  const newest = newestFact(refreshes, (record) => (textOrNull(naukriFacts(record)?.headline) === null ? null : record));
  return newest !== null && newest.value.result === 'visited' && newest.value.naukri?.headline === 'not_changed';
}

/**
 * One site's refreshes as the Health page shows them, with what needs the owner. The warnings about the refresh itself go by
 * the newest one that was not left for later; `now` decides the last 7 days and a stale profile.
 */
export function siteRefreshOf(records: readonly ProfileRefreshRecord[], site: PortalId, now: Date): SiteRefresh {
  const mine = refreshesOf(records, site);
  const newest = mine.at(-1);
  const judged = [...mine].reverse().find((record) => record.result !== 'busy');
  const recent = mine.filter((record) => timeOf(record.at) >= now.getTime() - REFRESH_WINDOW_MS);
  const worked = (record: ProfileRefreshRecord) => REFRESH_WORKED.has(record.result);
  const visibility = visibilityOf(mine);
  const changed = visibility.profileChangedAt;
  const warnings: RefreshWarning[] = [];
  if (judged?.result === 'login_needed') warnings.push('login_needed');
  if (judged !== undefined && REFRESH_PROBLEMS.has(judged.result)) warnings.push('refresh_problem');
  if (changed !== null && now.getTime() - timeOf(changed.value) > PROFILE_STALE_DAYS * DAY_MS) warnings.push('profile_stale');
  if (visibility.employersCanFindYou?.value === false) warnings.push('employers_cannot_find');
  if (visibility.visibleToRecruiters?.value === false) warnings.push('hidden_from_recruiters');
  if ((visibility.pendingProfileSteps?.value ?? 0) > 0) warnings.push('profile_steps');
  return {
    site,
    last: newest === undefined ? null : refreshView(newest),
    judged: judged === undefined ? null : refreshView(judged),
    lastWorkedAt: mine.filter(worked).at(-1)?.at ?? null,
    lastWeek: { all: recent.length, worked: recent.filter(worked).length, busy: recent.filter((record) => record.result === 'busy').length },
    visibility,
    headlineOff: site === 'naukri' && headlineOffOf(mine),
    warnings,
  };
}

/** The sites whose profile `npm run refresh` visits. LinkedIn is not one: the tool applies there but keeps no profile of yours fresh. */
const REFRESHED_SITES: ReadonlySet<PortalId> = new Set<PortalId>(['naukri', 'indeed', 'wellfound']);

/** The refreshes of each site that has any, in the order of the site list. */
export function buildRefreshes(records: readonly ProfileRefreshRecord[], now: Date): SiteRefresh[] {
  return SITES.filter((site) => REFRESHED_SITES.has(site.id)).map((site) => siteRefreshOf(records, site.id, now));
}

type HeadlineChange = NonNullable<NaukriRefreshFacts['headline']>;
const HEADLINE_CHANGES: ReadonlySet<string> = new Set<HeadlineChange>(['added_full_stop', 'removed_full_stop', 'saved_as_is', 'not_changed']);

/** A Naukri refresh as the Visibility page lists it: what was done to the resume headline, and the search appearances the profile page showed. */
export interface NaukriRefreshRow extends RefreshView {
  headline: HeadlineChange | null;
  searchAppearances: number | null;
}

/** Naukri's refreshes as the Health page has them, with the newest 10, newest first, for the Visibility page's table. */
export interface NaukriRefreshes extends SiteRefresh {
  recent: NaukriRefreshRow[];
}

export function naukriRefreshesOf(records: readonly ProfileRefreshRecord[], now: Date): NaukriRefreshes {
  const recent = refreshesOf(records, 'naukri')
    .slice(-RECENT_REFRESHES)
    .reverse()
    .map((record): NaukriRefreshRow => {
      const headline = textOrNull(record.naukri?.headline);
      const shown = numberOrNull(record.naukri?.searchAppearances);
      return {
        ...refreshView(record),
        headline: headline !== null && HEADLINE_CHANGES.has(headline) ? (headline as HeadlineChange) : null,
        searchAppearances: shown === null ? null : Math.max(0, shown),
      };
    });
  return { ...siteRefreshOf(records, 'naukri', now), recent };
}

/** Days before the first refresh that the comparison looks back over, and the fewest days on each side it compares. */
const DAYS_BEFORE_REFRESH = 7;
export const MIN_COMPARED_DAYS = 3;

/** Some days of Naukri's daily figures: how many there are, the first and the last, their sum, and the mean a day to one decimal. */
export interface DaySpan {
  days: number;
  from: string | null;
  to: string | null;
  total: number;
  average: number | null;
}

/**
 * Naukri's daily search appearances before the first Naukri refresh that worked and after it. `before` holds up to 7 days
 * before the day of that refresh (India's calendar, as Naukri's days are), and `after` every day after it. The day of the refresh
 * is on neither side: Naukri's figures are whole days, and the refresh came partway through it. Each side counts only the days
 * Naukri gave a figure for. `enough` says whether each side has at least MIN_COMPARED_DAYS days.
 */
export interface BeforeAfter {
  firstAt: string;
  firstDay: string;
  before: DaySpan;
  after: DaySpan;
  enough: boolean;
}

/** The day a label of Naukri's daily timeline stands for: a calendar day as it is, a time (from a timestamp) as its day in India, anything else none. */
function dayOfLabel(label: string): string | null {
  const text = label.trim();
  if (isCalendarDay(text)) return text;
  return /^\d{4}-\d{2}-\d{2}T/.test(text) && !Number.isNaN(timeOf(text)) ? indiaDay(text) : null;
}

/**
 * Naukri's search appearances on each day, over every snapshot: a snapshot lists the 7 days before it, and a day that several
 * list takes the figure of the newest snapshot that has it.
 */
export function dailySearchAppearances(performance: readonly PerformanceSnapshot[]): Map<string, number> {
  const ordered = performance
    .map((snapshot, index) => ({ snapshot, index, time: timeOrLowest(snapshot.syncedAt) }))
    .sort((a, b) => byNumber(a.time, b.time) || a.index - b.index);
  const days = new Map<string, number>();
  for (const { snapshot } of ordered) {
    for (const { day, count } of snapshot.searchAppearances7d.byDay) {
      const key = dayOfLabel(day);
      if (key !== null && Number.isFinite(count)) days.set(key, count);
    }
  }
  return days;
}

function daySpan(days: readonly string[], counts: ReadonlyMap<string, number>): DaySpan {
  const sorted = [...days].sort();
  const total = sorted.reduce((sum, day) => sum + (counts.get(day) ?? 0), 0);
  return {
    days: sorted.length,
    from: sorted[0] ?? null,
    to: sorted.at(-1) ?? null,
    total,
    average: sorted.length > 0 ? Math.round((total / sorted.length) * 10) / 10 : null,
  };
}

/** The search appearances before the first Naukri refresh that worked and after it (see BeforeAfter); null until one has worked. */
export function buildBeforeAfter(records: readonly ProfileRefreshRecord[], performance: readonly PerformanceSnapshot[]): BeforeAfter | null {
  const first = refreshesOf(records, 'naukri').find((record) => REFRESH_WORKED.has(record.result));
  if (first === undefined) return null;
  const firstDay = indiaDay(first.at);
  const counts = dailySearchAppearances(performance);
  const days = [...counts.keys()];
  const before = daySpan(days.filter((day) => day < firstDay && day >= addDays(firstDay, -DAYS_BEFORE_REFRESH)), counts);
  const after = daySpan(days.filter((day) => day > firstDay), counts);
  return { firstAt: first.at, firstDay, before, after, enough: before.days >= MIN_COMPARED_DAYS && after.days >= MIN_COMPARED_DAYS };
}

/** The skills the Visibility page lists. */
const TOP_JOB_SKILLS = 20;

/**
 * The skills the jobs ask for: over the job openings of the records, how many list each skill. An opening is a site, title, and
 * company (core/job-group): a site lists one opening many times over, once per city or experience band, and it counts once.
 * Each posting is its newest record, whatever its status, dry runs included, since the jobs are real.
 */
export interface JobSkills {
  /** The openings, and how many of them list any skill. */
  openings: number;
  openingsWithSkills: number;
  /** The skills the most openings list, most first, each as most postings spelled it, with whether the profile covers it. */
  top: Array<{ skill: string; openings: number; inProfile: boolean }>;
}

/**
 * The skills a posting lists: the job page's preferred and other skills (Naukri fills these), and on Naukri the search's tags,
 * which there are skills too. Indeed's tags are job types, such as Full-time, so another site's tags are left out.
 */
function postingSkills(record: ApplicationRecord): string[] {
  const job: Partial<ApplicationRecord['job']> = record.job;
  const tags = record.portal === 'naukri' ? stringList(job.tags, 30) : [];
  return [...stringList(job.skills?.preferred, 60), ...stringList(job.skills?.other, 60), ...tags];
}

/** The text most of the postings wrote a skill as; the first written so on a tie. */
function commonSpelling(spellings: ReadonlyMap<string, number>): string {
  let best = '';
  let most = 0;
  for (const [spelling, count] of spellings) {
    if (count > most) {
      best = spelling;
      most = count;
    }
  }
  return best;
}

/**
 * Counts the skills of each job opening. A posting's newest record stands for it (by when it finished, the later in the file on
 * a tie), and an opening lists the skills of all its postings. The spellings of a skill are taken together by keywordForm, the
 * form the page checks the searched keywords against the profile with ("React.js", "ReactJS", and "react" are one skill), and a
 * skill counts once per opening. It shows as most postings spelled it.
 */
export function buildJobSkills(records: readonly ApplicationRecord[], covers: (word: string) => boolean): JobSkills {
  const newest = new Map<string, { record: ApplicationRecord; time: number }>();
  for (const record of records) {
    const key = jobKey(record.portal, record.job.id);
    const time = timeOrLowest(record.finishedAt);
    const current = newest.get(key);
    if (current === undefined || time >= current.time) newest.set(key, { record, time });
  }
  // The skills of each opening, by form, and how the postings spelled each form.
  const openings = new Map<string, Set<string>>();
  const spellings = new Map<string, Map<string, number>>();
  for (const { record } of newest.values()) {
    const title = textOrNull(record.job.title);
    const company = textOrNull(record.job.company);
    // A posting with no title or no company stands alone, as on the Skipped page: nothing says which opening it is.
    const opening = title === null || company === null ? `posting:${jobKey(record.portal, record.job.id)}` : jobGroupKey(record.portal, title, company);
    const forms = openings.get(opening) ?? new Set<string>();
    openings.set(opening, forms);
    const seen = new Set<string>();
    for (const skill of postingSkills(record)) {
      const spelling = shorten(skill, 60);
      const form = keywordForm(spelling);
      if (form === '' || seen.has(form)) continue;
      seen.add(form);
      forms.add(form);
      const spelled = spellings.get(form) ?? new Map<string, number>();
      spelled.set(spelling, (spelled.get(spelling) ?? 0) + 1);
      spellings.set(form, spelled);
    }
  }
  const counts = new Map<string, number>();
  let openingsWithSkills = 0;
  for (const forms of openings.values()) {
    if (forms.size > 0) openingsWithSkills += 1;
    for (const form of forms) counts.set(form, (counts.get(form) ?? 0) + 1);
  }
  const top = [...counts]
    .sort(([aForm, a], [bForm, b]) => b - a || aForm.localeCompare(bForm))
    .slice(0, TOP_JOB_SKILLS)
    .map(([form, count]) => {
      const skill = commonSpelling(spellings.get(form) ?? new Map<string, number>());
      return { skill, openings: count, inProfile: covers(skill) };
    });
  return { openings: openings.size, openingsWithSkills, top };
}

// ---------------------------------------------------------------------------------------------------------------------
// Visibility and health

export interface Visibility {
  latest: PerformanceSnapshot | null;
  previous: PerformanceSnapshot | null;
  profileSkills: string[];
  /** The most searched keywords that none of the profile's skills match. */
  missingKeywords: Array<{ keyword: string; count: number }>;
  /** Naukri's profile refreshes (`npm run refresh`), with the newest 10 for a table. */
  refresh: NaukriRefreshes;
  /** Naukri's daily search appearances before its first refresh that worked and since; null until one has worked. */
  beforeAfter: BeforeAfter | null;
  /** The skills the job openings the tool met ask for most, each marked by whether the profile covers it, as the searched keywords are. */
  jobSkills: JobSkills;
}

/** What the Visibility page reads besides Naukri's figures and the profile: the refreshes, the tool's records, and the time now. */
export interface VisibilityContext {
  refreshes: readonly ProfileRefreshRecord[];
  records: readonly ApplicationRecord[];
  now: Date;
}

/** What the profile says about itself, for telling which searched keywords it already covers. */
export interface ProfileTerms {
  /** The skills the profile lists. These, and only these, go out in the response. */
  skills: string[];
  /**
   * The profile's own title and the first sentence of its summary. Their words count as covered (a full stack developer
   * is not missing "full stack developer"); none of it goes out in the response.
   */
  headlines: string[];
}

/**
 * A skill or keyword with its spelling variants folded together: lower case, everything but letters and digits dropped, then
 * trailing digits, a trailing "js", and a trailing "s" dropped. So "React.js", "ReactJS", and "react" agree, and so do "Node.js"
 * and "node", "REST APIs" and "Rest Api", "HTML5" and "Html", "CSS3" and "Css". C++ and C# are told apart from C first, and a
 * form that would come out empty ("js") stays as it was.
 */
export function keywordForm(text: string): string {
  const letters = text.toLowerCase().replace(/c\+\+/g, 'cpp').replace(/c#/g, 'csharp').replace(/[^a-z0-9]/g, '');
  const folded = letters.replace(/\d+$/, '').replace(/js$/, '').replace(/s$/, '');
  return folded === '' ? letters : folded;
}

const MAX_PHRASE_WORDS = 5;
const MAX_HEADLINE_WORDS = 40;

/** The form of every run of up to five consecutive words of a phrase, the run joined into one word: "full", "fullstack", ... */
function phraseForms(phrase: string): string[] {
  const words = phrase
    .split(/[^A-Za-z0-9+#]+/)
    .filter((word) => word !== '')
    .slice(0, MAX_HEADLINE_WORDS);
  const forms: string[] = [];
  for (let start = 0; start < words.length; start += 1) {
    for (let end = start + 1; end <= Math.min(words.length, start + MAX_PHRASE_WORDS); end += 1) {
      forms.push(keywordForm(words.slice(start, end).join('')));
    }
  }
  return forms;
}

const TOP_KEYWORDS = 25;

const numberOrZero = (value: unknown): number => (typeof value === 'number' && Number.isFinite(value) ? value : 0);

/** The parts of a record of numbers that are named after a part of the profile, and nothing else. */
const profilePartNumbers = (record: Record<string, number> | undefined): Record<string, number> =>
  Object.fromEntries(MATCHING_FIELDS.flatMap((part) => (typeof record?.[part] === 'number' ? [[part, record[part]]] : [])));

/**
 * A performance snapshot as the page gets it: the fields the sync writes, copied one by one, so whatever else a line of the
 * file holds goes no further. (The record guard checks the types of these fields; it does not strip the rest.)
 */
function performanceView(snapshot: PerformanceSnapshot): PerformanceSnapshot {
  const week = snapshot.searchAppearances7d;
  const quarter = snapshot.searchAppearances90d;
  const scores = snapshot.matchScore90d;
  return {
    syncedAt: snapshot.syncedAt,
    searchAppearances7d: {
      total: week.total,
      ...(typeof week.changePercent === 'number' ? { changePercent: week.changePercent } : {}),
      byDay: week.byDay.map(({ day, count }) => ({ day, count })),
    },
    searchAppearances90d: {
      total: quarter.total,
      ...(typeof quarter.changePercent === 'number' ? { changePercent: quarter.changePercent } : {}),
      byMonth: quarter.byMonth.map(({ month, count }) => ({ month, count })),
    },
    ...(typeof snapshot.recruiterActions90d === 'number' ? { recruiterActions90d: snapshot.recruiterActions90d } : {}),
    searchedKeywords: snapshot.searchedKeywords.map(({ keyword, count }) => ({ keyword, count })),
    ...(scores === undefined
      ? {}
      : {
          matchScore90d: {
            total: scores.total,
            complete: scores.complete,
            high: scores.high,
            medium: scores.medium,
            low: scores.low,
            fields: profilePartNumbers(scores.fields),
            ...(scores.counts === undefined
              ? {}
              : {
                  counts: {
                    complete: numberOrZero(scores.counts.complete),
                    high: numberOrZero(scores.counts.high),
                    medium: numberOrZero(scores.counts.medium),
                    low: numberOrZero(scores.counts.low),
                  },
                }),
            ...(scores.fieldCounts === undefined ? {} : { fieldCounts: profilePartNumbers(scores.fieldCounts) }),
          },
        }),
  };
}

/**
 * Whether the profile covers a word: the word's form (see `keywordForm`) is the form of a skill, or of a run of words in the
 * profile's title or headline, so "React" and "REST API" match "React.js" and "REST APIs", and "full stack" matches a "Full
 * Stack Developer" title.
 */
function profileCovers(profile: ProfileTerms): (word: string) => boolean {
  const known = new Set(profile.skills.map(keywordForm));
  for (const headline of profile.headlines) for (const form of phraseForms(headline)) known.add(form);
  return (word) => known.has(keywordForm(word));
}

/**
 * The newest performance snapshot and the one before it, the profile's skills, which of the most searched keywords the profile
 * does not cover (see `profileCovers`), Naukri's profile refreshes, the search appearances before the first refresh and since,
 * and the skills the jobs ask for most, checked against the profile the same way as the keywords.
 */
export function buildVisibility(performance: readonly PerformanceSnapshot[], profile: ProfileTerms, context: VisibilityContext): Visibility {
  const latest = performance.at(-1) ?? null;
  const covers = profileCovers(profile);
  const newest = latest === null ? null : performanceView(latest);
  const top = [...(newest?.searchedKeywords ?? [])].sort((a, b) => b.count - a.count).slice(0, TOP_KEYWORDS);
  const previous = performance.at(-2);
  return {
    latest: newest,
    previous: previous === undefined ? null : performanceView(previous),
    profileSkills: [...profile.skills],
    missingKeywords: top.filter(({ keyword }) => !covers(keyword)),
    refresh: naukriRefreshesOf(context.refreshes, context.now),
    beforeAfter: buildBeforeAfter(context.refreshes, performance),
    jobSkills: buildJobSkills(context.records, covers),
  };
}

export interface ProviderRow {
  provider: string;
  model: string | null;
  /** Whether the provider is in the AI_PROVIDERS list now. A provider only the state file remembers is not. */
  configured: boolean;
  calls: number;
  successes: number;
  rateLimits: number;
  failures: number;
  cooldownUntil: string | null;
  lastSuccessAt: string | null;
  /** The tokens the provider's calls used, all time, from ai-usage.jsonl (0 when the log has none). */
  tokens: number;
}

const finiteOrZero = (value: unknown): number => (typeof value === 'number' && Number.isFinite(value) ? value : 0);

/** The providers the settings list and the ones the state file remembers, with what the state file counted for each. */
export function buildProviders(
  state: ProviderStateFile,
  configured: ReadonlyArray<{ name: string; model: string | null }>,
  tokens: ReadonlyMap<string, number> = new Map(),
): ProviderRow[] {
  const models = new Map(configured.map(({ name, model }) => [name, model]));
  const names = [...new Set([...configured.map(({ name }) => name), ...Object.keys(state.providers)])];
  return names.map((provider) => {
    const entry = Object.hasOwn(state.providers, provider) ? state.providers[provider] : undefined;
    const totals = entry && typeof entry.totals === 'object' && entry.totals !== null ? entry.totals : undefined;
    return {
      provider,
      model: models.get(provider) ?? null,
      configured: models.has(provider),
      calls: finiteOrZero(totals?.calls),
      successes: finiteOrZero(totals?.successes),
      rateLimits: finiteOrZero(totals?.rateLimits),
      failures: finiteOrZero(totals?.failures),
      cooldownUntil: textOrNull(entry?.cooldownUntil),
      lastSuccessAt: textOrNull(entry?.lastSuccessAt),
      tokens: tokens.get(provider) ?? 0,
    };
  });
}

// ---------------------------------------------------------------------------------------------------------------------
// The AI match on the health page

/** The AI match settings the dashboard shows (AI_MATCH_* in .env). */
export interface AiMatchSettings {
  /** AI_MATCH_JOBS: whether a job scoring below `minScore` is skipped instead of applied to. */
  on: boolean;
  minScore: number;
  /** AI_MATCH_COMPANY_SITE_JOBS: the sites whose company-site jobs are scored. */
  companySiteSites: PortalId[];
  /** AI_MATCH_COMPANY_SITE_MAX_PER_RUN: the most company-site jobs a run scores; 0 for no limit. */
  companySiteMaxPerRun: number;
  /** AI_MATCH_KEEP_DESCRIPTIONS: whether each scored job's description is kept for the detail panel. */
  keepDescriptions: boolean;
}

/** The health page's AI match block. It holds no hash of the resume text, only what the hashes say. */
export interface AiMatchHealth {
  on: boolean;
  minScore: number;
  /** Every site, and whether its company-site jobs are scored. */
  companySiteSites: Array<{ id: PortalId; on: boolean }>;
  companySiteMaxPerRun: number;
  keepDescriptions: boolean;
  /** When a run first read the resume text the last run read (resume-state.json), or null when no run has recorded one. */
  resumeSince: string | null;
  /** The resume text the AI reads now is not the one the last run read: the owner changed it since. */
  resumeChangedSinceLastRun: boolean;
  /**
   * The jobs on the dashboard whose score, from the scores file, was made from the resume text the AI reads now, and from an
   * earlier one.
   */
  scores: { current: number; earlier: number };
}

/**
 * The AI match block: the settings, when the resume text last changed, whether it changed since the last run, and how many jobs'
 * newest scores came from the text the AI reads now and how many from an earlier one. The jobs counted are the dataset's, one per
 * row with a score from the scores file, by the mark its row shows, so the counts agree with the rows: a line of the file for a
 * job no row stands for is not counted. While the text the AI reads now is unknown (`resumeHash` null), no row is marked as from
 * an earlier resume, so every score counts as current.
 */
export function buildAiMatchHealth(
  settings: AiMatchSettings,
  input: { dataset: Pick<Dataset, 'byId'>; resumeHash: string | null; state: Pick<ResumeState, 'hash' | 'since'> | null },
): AiMatchHealth {
  const scores = { current: 0, earlier: 0 };
  for (const entry of input.dataset.byId.values()) {
    // An entry keeps the scores file's line only when its row's match was made from it.
    if (entry.matchLine === undefined || entry.row.match === null) continue;
    scores[entry.row.match.stale ? 'earlier' : 'current'] += 1;
  }
  return {
    on: settings.on,
    minScore: settings.minScore,
    // LinkedIn has no company-site jobs (its search asks for Easy Apply only), so it is not listed as scored or not.
    companySiteSites: SITES.filter((site) => site.id !== 'linkedin').map((site) => ({ id: site.id, on: settings.companySiteSites.includes(site.id) })),
    companySiteMaxPerRun: settings.companySiteMaxPerRun,
    keepDescriptions: settings.keepDescriptions,
    resumeSince: isoOrNull(input.state?.since),
    resumeChangedSinceLastRun: input.resumeHash !== null && input.state !== null && input.state.hash !== input.resumeHash,
    scores,
  };
}
