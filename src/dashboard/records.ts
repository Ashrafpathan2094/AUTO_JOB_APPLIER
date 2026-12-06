import { readFile, stat } from 'node:fs/promises';
import { basename, join } from 'node:path';
import type { Logger } from '../core/logger';
import {
  ANNOTATION_STAGES,
  type Annotation,
  type ApplicationRecord,
  type ApplicationStatus,
  type PerformanceSnapshot,
  type PortalId,
  type QaRecord,
  type RunEvent,
  type StatusSnapshot,
} from '../core/types';
import { isSiteId, SITES } from '../portals/sites';
import { isFresh, linkedinPostsStatePath, readHeartbeat, runStatePath } from '../runner/heartbeat';
import { ADDED_EMAILS_FILE } from '../storage/added-emails-store';
import { AI_USAGE_FILE } from '../storage/ai-usage-store';
import { LINKEDIN_COMMENTS_FILE } from '../storage/linkedin-comments-store';
import { LINKEDIN_POSTS_FILE } from '../storage/linkedin-posts-store';
import type { AnnotationStore } from '../storage/annotation-store';
import type { ApplicationStore } from '../storage/application-store';
import { COMPANY_SITE_FILE, CompanySiteStore, type CompanySiteOpen } from '../storage/company-site-store';
import { JOB_MATCH_FILE } from '../storage/job-match-store';
import type { JdContactLine, JdContactsStore } from '../storage/jd-contacts-store';
import type { StatusStore } from '../storage/naukri-status-store';
import type { PerformanceStore } from '../storage/performance-store';
import { POST_RUNS_FILE } from '../storage/post-runs-store';
import { createProfileRefreshStore, PROFILE_REFRESH_FILE, type ProfileRefreshRecord } from '../storage/profile-refresh-store';
import type { QaStore } from '../storage/qa-store';
import type { RunStore } from '../storage/run-store';

// Record<ApplicationStatus, true> makes a new status a compile error here, instead of a silently dropped record.
const STATUS_FLAGS: Record<ApplicationStatus, true> = { applied: true, skipped: true, failed: true };
const APPLICATION_STATUSES: ReadonlySet<string> = new Set(Object.keys(STATUS_FLAGS));

export function isApplicationStatus(value: string): value is ApplicationStatus {
  return APPLICATION_STATUSES.has(value);
}

export function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function isDateString(value: unknown): boolean {
  return typeof value === 'string' && !Number.isNaN(Date.parse(value));
}

const isFiniteNumber = (value: unknown): value is number => typeof value === 'number' && Number.isFinite(value);
const isStringList = (value: unknown): value is string[] => Array.isArray(value) && value.every((item) => typeof item === 'string');
const isOptional = (value: unknown, test: (value: unknown) => boolean): boolean => value === undefined || test(value);

// Keeps only records the dashboard can compute with. Sorting, de-duplication, totals, and run grouping all assume
// these fields, so a record without them would throw or be miscounted. The page prints reason and questionsAsked as
// they are, so a value of another type there would show as undefined or [object Object].
export function isApplicationRecord(value: unknown): value is ApplicationRecord {
  return (
    isObject(value) &&
    typeof value.id === 'string' &&
    typeof value.runId === 'string' &&
    typeof value.dryRun === 'boolean' &&
    typeof value.status === 'string' &&
    isApplicationStatus(value.status) &&
    isDateString(value.startedAt) &&
    isDateString(value.finishedAt) &&
    isObject(value.job) &&
    typeof value.job.id === 'string' &&
    typeof value.job.title === 'string' &&
    typeof value.job.company === 'string' &&
    (value.reason === undefined || typeof value.reason === 'string') &&
    typeof value.questionsAsked === 'number'
  );
}

// A question the answers page groups by key and shows by text, so both must be text.
export function isQaRecord(value: unknown): value is QaRecord {
  return (
    isObject(value) &&
    typeof value.applicationId === 'string' &&
    isObject(value.question) &&
    typeof value.question.key === 'string' &&
    typeof value.question.text === 'string' &&
    isObject(value.answer) &&
    typeof value.answer.source === 'string'
  );
}

function isStatusEntry(value: unknown): boolean {
  return isObject(value) && typeof value.value === 'string' && typeof value.at === 'string' && isOptional(value.id, isFiniteNumber);
}

// One line of a site's status change log. The stage rules read every status text, so each entry must carry one. A line
// with no site is read as Naukri's (see readStatuses).
export function isStatusSnapshot(value: unknown): value is StatusSnapshot {
  return (
    isObject(value) &&
    isOptional(value.portal, (portal) => typeof portal === 'string' && portal !== '') &&
    typeof value.jobId === 'string' &&
    value.jobId !== '' &&
    isDateString(value.syncedAt) &&
    typeof value.title === 'string' &&
    typeof value.company === 'string' &&
    Array.isArray(value.statuses) &&
    value.statuses.every(isStatusEntry)
  );
}

/** A list of { <label>: text, count: number } entries, such as a day with its appearances or a keyword with its searches. */
const isCountedList =
  (label: string) =>
  (value: unknown): boolean =>
    Array.isArray(value) && value.every((item) => isObject(item) && typeof item[label] === 'string' && isFiniteNumber(item.count));

function isNumberRecord(value: unknown): boolean {
  return isObject(value) && Object.values(value).every(isFiniteNumber);
}

function isMatchScore(value: unknown): boolean {
  return (
    isObject(value) &&
    ['total', 'complete', 'high', 'medium', 'low'].every((name) => isFiniteNumber(value[name])) &&
    isNumberRecord(value.fields) &&
    isOptional(value.fieldCounts, isNumberRecord) &&
    isOptional(value.counts, isNumberRecord)
  );
}

// The visibility page draws these numbers and lists, so a snapshot with a part of the wrong type is skipped as a whole.
export function isPerformanceSnapshot(value: unknown): value is PerformanceSnapshot {
  return (
    isObject(value) &&
    isDateString(value.syncedAt) &&
    isObject(value.searchAppearances7d) &&
    isFiniteNumber(value.searchAppearances7d.total) &&
    isOptional(value.searchAppearances7d.changePercent, isFiniteNumber) &&
    isCountedList('day')(value.searchAppearances7d.byDay) &&
    isObject(value.searchAppearances90d) &&
    isFiniteNumber(value.searchAppearances90d.total) &&
    isOptional(value.searchAppearances90d.changePercent, isFiniteNumber) &&
    isCountedList('month')(value.searchAppearances90d.byMonth) &&
    isOptional(value.recruiterActions90d, isFiniteNumber) &&
    isCountedList('keyword')(value.searchedKeywords) &&
    isOptional(value.matchScore90d, isMatchScore)
  );
}

const RUN_FILTER_LISTS = ['keywords', 'locations', 'excludeTitleKeywords', 'requireTitleKeywords', 'excludeCompanies'] as const;

function isRunFilters(value: unknown): boolean {
  return (
    isObject(value) &&
    RUN_FILTER_LISTS.every((name) => isStringList(value[name])) &&
    isFiniteNumber(value.maxPages) &&
    isOptional(value.experienceYears, isFiniteNumber) &&
    isOptional(value.jobAgeDays, isFiniteNumber)
  );
}

function isRunCounts(value: unknown): boolean {
  return (
    isObject(value) &&
    isFiniteNumber(value.applied) &&
    isFiniteNumber(value.failed) &&
    isNumberRecord(value.skipped) &&
    isFiniteNumber(value.leftOutCompanySite) &&
    isFiniteNumber(value.leftOutUntrusted)
  );
}

// One start or end line of a run. The settings a run lists are what the runs page shows as they are. The site picks the run's
// label and which site's list it is in, so it must be one of the sites; a line written before the sites names none (Naukri's).
export function isRunEvent(value: unknown): value is RunEvent {
  return (
    isObject(value) &&
    typeof value.runId === 'string' &&
    value.runId !== '' &&
    isOptional(value.portal, (portal) => typeof portal === 'string' && isSiteId(portal)) &&
    (value.event === 'started' || value.event === 'finished') &&
    isDateString(value.at) &&
    typeof value.dryRun === 'boolean' &&
    isRunFilters(value.filters) &&
    isObject(value.caps) &&
    isFiniteNumber(value.caps.perRun) &&
    isFiniteNumber(value.caps.perCompany) &&
    isOptional(value.caps.perDay, isFiniteNumber) &&
    isFiniteNumber(value.caps.consecutiveFailures) &&
    isOptional(value.counts, isRunCounts) &&
    isOptional(value.stoppedBecause, (reason) => typeof reason === 'string')
  );
}

const ANNOTATION_STAGE_SET: ReadonlySet<string> = new Set(ANNOTATION_STAGES);

// A line the owner's notes are merged from. A field of the wrong type is a malformed line; null clears a field.
export function isAnnotation(value: unknown): value is Annotation {
  return (
    isObject(value) &&
    typeof value.jobId === 'string' &&
    value.jobId !== '' &&
    isOptional(value.portal, (portal) => typeof portal === 'string') &&
    isOptional(value.at, (at) => typeof at === 'string') &&
    isOptional(value.stage, (stage) => stage === null || (typeof stage === 'string' && ANNOTATION_STAGE_SET.has(stage))) &&
    isOptional(value.note, (note) => note === null || typeof note === 'string') &&
    isOptional(value.tags, (tags) => tags === null || isStringList(tags)) &&
    isOptional(value.followUpAt, (day) => day === null || typeof day === 'string') &&
    isOptional(value.starred, (starred) => starred === null || typeof starred === 'boolean') &&
    isOptional(value.wrongQa, (keys) => keys === null || isStringList(keys))
  );
}

/** The file a run in progress rewrites every 30 seconds: its id and when it last wrote. */
export interface RunState {
  runId: string;
  at: string;
}

export function isRunState(value: unknown): value is RunState {
  return isObject(value) && typeof value.runId === 'string' && value.runId !== '' && isDateString(value.at);
}

type RecordKind = 'application' | 'qa' | 'status' | 'performance' | 'run' | 'annotation' | 'contact';

// Warns with the kind and the count only. The dropped records' own text must never reach the log.
function reportSkipped(logger: Logger | undefined, kind: RecordKind, skipped: number): void {
  if (skipped === 0) return;
  logger?.warn(`dashboard: skipped ${skipped} malformed ${kind} record${skipped === 1 ? '' : 's'}`);
}

async function readGuarded<T>(
  load: () => Promise<unknown[]>,
  guard: (value: unknown) => value is T,
  kind: RecordKind,
  logger?: Logger,
): Promise<T[]> {
  const all = await load();
  const valid = all.filter(guard);
  reportSkipped(logger, kind, all.length - valid.length);
  return valid;
}

/** A line of jd-contacts.jsonl the pages can show: a link, an address, or a phone number, with the job it came from. */
export function isJdContactLine(value: unknown): value is JdContactLine {
  return (
    isObject(value) &&
    (value.kind === 'link' || value.kind === 'email' || value.kind === 'phone') &&
    typeof value.value === 'string' &&
    value.value !== '' &&
    value.value.length <= 4000 &&
    typeof value.site === 'string' &&
    typeof value.jobId === 'string' &&
    typeof value.title === 'string' &&
    typeof value.company === 'string' &&
    typeof value.applicationId === 'string' &&
    isDateString(value.at) &&
    isOptional(value.text, (text) => typeof text === 'string')
  );
}

export function readJdContacts(store: Pick<JdContactsStore, 'readAll'>, logger?: Logger): Promise<JdContactLine[]> {
  return readGuarded(() => store.readAll(), isJdContactLine, 'contact', logger);
}

export function readApplications(store: Pick<ApplicationStore, 'readAll'>, logger?: Logger): Promise<ApplicationRecord[]> {
  return readGuarded(() => store.readAll(), isApplicationRecord, 'application', logger);
}

export function readQa(store: Pick<QaStore, 'readAll'>, logger?: Logger): Promise<QaRecord[]> {
  return readGuarded(() => store.readAll(), isQaRecord, 'qa', logger);
}

/** Every site's status lines. A line with no site comes from before the sites were named, when only Naukri's sync wrote any. */
export async function readStatuses(store: Pick<StatusStore, 'readAll'>, logger?: Logger): Promise<StatusSnapshot[]> {
  const snapshots = await readGuarded(() => store.readAll(), isStatusSnapshot, 'status', logger);
  return snapshots.map((snapshot) => {
    const site: unknown = snapshot.portal;
    return typeof site === 'string' && site !== '' ? snapshot : { ...snapshot, portal: 'naukri' };
  });
}

export function readPerformance(store: Pick<PerformanceStore, 'readAll'>, logger?: Logger): Promise<PerformanceSnapshot[]> {
  return readGuarded(() => store.readAll(), isPerformanceSnapshot, 'performance', logger);
}

export function readRuns(store: Pick<RunStore, 'readAll'>, logger?: Logger): Promise<RunEvent[]> {
  return readGuarded(() => store.readAll(), isRunEvent, 'run', logger);
}

export function readAnnotations(store: Pick<AnnotationStore, 'readAll'>, logger?: Logger): Promise<Annotation[]> {
  return readGuarded(() => store.readAll(), isAnnotation, 'annotation', logger);
}

/** A logger that keeps nothing, for a store read when the dashboard was given no logger. */
const QUIET: Logger = { level: 'error', debug: () => undefined, info: () => undefined, warn: () => undefined, error: () => undefined };

/**
 * Every time a run opened a company-site job on its own site, and what came of it, in the order made: the data folder's
 * `company-site-opens.jsonl`, which the runner writes. A file that is not there reads as none. A line that does not parse or
 * does not fit is left out, with a warning that names only its line number.
 */
export function readCompanySiteOpens(dataDir: string, logger?: Logger): Promise<CompanySiteOpen[]> {
  return new CompanySiteStore(join(dataDir, COMPANY_SITE_FILE), logger ?? QUIET).readAll();
}

/**
 * Every profile refresh (`npm run refresh`), in the order written: the data folder's `profile-refresh.jsonl`, one line per site
 * per refresh. A file that is not there reads as none. A line that does not parse is left out with a warning that names only
 * its line number, and one with no time, site, or result the store knows is left out.
 */
export function readProfileRefreshes(dataDir: string, logger?: Logger): Promise<ProfileRefreshRecord[]> {
  return createProfileRefreshStore(dataDir, logger ?? QUIET).readAll();
}

async function readRunStateFile(path: string): Promise<RunState | null> {
  try {
    const parsed: unknown = JSON.parse(await readFile(path, 'utf8'));
    return isRunState(parsed) ? parsed : null;
  } catch {
    return null;
  }
}

/**
 * The state file of a site's run in progress, or null when there is none or it cannot be read. For Naukri, a missing
 * run-state-naukri.json falls back to run-state.json, which a run started before the per-site files still writes.
 */
export async function readRunState(dataDir: string, site: PortalId = 'naukri'): Promise<RunState | null> {
  const state = await readRunStateFile(runStatePath(dataDir, site));
  if (state !== null || site !== 'naukri') return state;
  return readRunStateFile(join(dataDir, 'run-state.json'));
}

/**
 * Whether a LinkedIn posts run (`npm run posts`) is going: its own run-in-progress file, `run-state-linkedin-posts.json`, holds a
 * fresh beat. It is not LinkedIn's apply run, which keeps `run-state-linkedin.json` like any site's run (see readRunState).
 */
export async function postsRunGoing(dataDir: string, now: Date): Promise<boolean> {
  const beat = await readHeartbeat(linkedinPostsStatePath(dataDir));
  return beat !== null && isFresh(beat, now);
}

/** The data files the health page lists, in the order it lists them: the shared files, then each site's run-in-progress file. */
export const DATA_FILES: readonly string[] = [
  'applications.jsonl',
  'qa-log.jsonl',
  'naukri-status.jsonl',
  'indeed-status.jsonl',
  'indeed-last-sync.json',
  'wellfound-status.jsonl',
  'wellfound-last-sync.json',
  'naukri-performance.jsonl',
  PROFILE_REFRESH_FILE,
  'runs.jsonl',
  'annotations.jsonl',
  'jd-contacts.jsonl',
  'jd-texts.jsonl',
  JOB_MATCH_FILE,
  COMPANY_SITE_FILE,
  'email-outbox.jsonl',
  'whatsapp-outbox.jsonl',
  ADDED_EMAILS_FILE,
  LINKEDIN_POSTS_FILE,
  LINKEDIN_COMMENTS_FILE,
  POST_RUNS_FILE,
  'run-state-linkedin-posts.json',
  'ai-state.json',
  AI_USAGE_FILE,
  // Named as the runner names them, one for every site, so a site added later is listed too.
  ...SITES.map((site) => basename(runStatePath('', site.id))),
];

export interface DataFileInfo {
  name: string;
  bytes: number;
  /** Lines with text, for a `.jsonl` file; null for any other. */
  lines: number | null;
}

/** The size, and for a `.jsonl` file the line count, of each data file. A file that is not there counts as empty. */
export async function readDataFiles(dataDir: string): Promise<DataFileInfo[]> {
  return Promise.all(
    DATA_FILES.map(async (name): Promise<DataFileInfo> => {
      const path = join(dataDir, name);
      try {
        const { size } = await stat(path);
        if (!name.endsWith('.jsonl')) return { name, bytes: size, lines: null };
        const text = await readFile(path, 'utf8');
        return { name, bytes: size, lines: text.split('\n').filter((line) => line.trim() !== '').length };
      } catch {
        return { name, bytes: 0, lines: name.endsWith('.jsonl') ? 0 : null };
      }
    }),
  );
}

/**
 * When a site's sync last finished, from its own `<site>-last-sync.json` (Indeed's sync writes one, since its status lines are
 * written only when something changed). Null when the file is not there or holds no usable time.
 */
export async function readLastSyncFile(dataDir: string, site: PortalId): Promise<string | null> {
  try {
    const parsed: unknown = JSON.parse(await readFile(join(dataDir, `${site}-last-sync.json`), 'utf8'));
    return isObject(parsed) && typeof parsed.syncedAt === 'string' && isDateString(parsed.syncedAt) ? parsed.syncedAt : null;
  } catch {
    return null;
  }
}
