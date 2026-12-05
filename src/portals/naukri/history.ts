import type { Page } from 'playwright';
import { describeFailure } from '../../core/failure-text';
import { describeKeys, describeShape } from '../../core/json-fields';
import type { Logger } from '../../core/logger';
import type { NaukriStatusSnapshot, PerformanceSnapshot } from '../../core/types';
import type { ApplicationStore } from '../../storage/application-store';
import { sameStatuses, type NaukriStatusStore } from '../../storage/naukri-status-store';
import type { PerformanceStore } from '../../storage/performance-store';
import { randomDelayMs } from '../../runner/delays';
import type { SyncSummary } from '../portal';
import {
  hasRecruiterAction,
  newestStatus,
  parseHistoryDescription,
  parseHistoryPage,
  parseImpressions,
  parseMatchScore,
  positive,
  rankKeywords,
  sumOf,
  type HistoryDescription,
} from './history-parse';
import { AccessDeniedError, isAccessDenied, isLoginRedirect, SessionLostError } from './page-state';
import { NAUKRI_API, NAUKRI_API_HEADERS, NAUKRI_URLS } from './selectors';

export interface SyncDeps {
  statuses: Pick<NaukriStatusStore, 'append' | 'latestByJob'>;
  performance: Pick<PerformanceStore, 'append'>;
  /** Only the applications the bot made have their details read, so the sync needs to know which those are. */
  applications: Pick<ApplicationStore, 'appliedIds'>;
  log: Logger;
  now?: () => Date;
  /** The least time between one call to Naukri ending and the next one starting. Defaults to one second. */
  minGapMs?: number;
}

const HISTORY_PAGE_SIZE = 200;
const HISTORY_DAYS = 1000;
/** A stop for a reply that never runs out of pages: 50 pages of 200 is 10,000 applications. */
const MAX_HISTORY_PAGES = 50;
const DEFAULT_MIN_GAP_MS = 1000;
/** Up to this much is added to the gap before each call, so the calls are not spaced the same every time. */
const GAP_JITTER_MS = 2000;
/** The longest one call may take in the page. */
const CALL_TIMEOUT_MS = 20000;
/** The longest reply text that is parsed. A real reply is a few hundred kilobytes at most. */
const MAX_REPLY_CHARS = 8_000_000;

const delay = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

/**
 * Calls an API path with a query from inside the page and resolves with the parsed JSON, or with undefined when the call
 * fails, answers with anything but 200, or does not answer with JSON; the reason is logged, and `what` says which call.
 */
type ApiCall = (path: string, query: Record<string, string>, what: string) => Promise<unknown>;

/**
 * The calls run as `fetch` in the page, so they carry the browser's own cookies and come from Naukri's own origin; the
 * headers are the ones the site's pages send (NAUKRI_API_HEADERS). The reply is read as text in the page and parsed here.
 * Calls are never closer together than `minGapMs`, counted from the end of one to the start of the next, plus a random extra
 * of up to GAP_JITTER_MS.
 */
function createCaller(page: Page, log: Logger, minGapMs: number): ApiCall {
  let lastEndedAt = 0;
  // The first reply to each kind of call (a path, and the window it asks for) is described at debug level, to show what a
  // reply looks like when the readers miss it.
  const described = new Set<string>();
  return async (path, query, what) => {
    const wait = lastEndedAt + minGapMs + randomDelayMs(0, GAP_JITTER_MS) - Date.now();
    if (wait > 0) await delay(wait);
    const url = `${NAUKRI_URLS.origin}${path}?${new URLSearchParams(query).toString()}`;
    let reply: { status: number; text: string };
    try {
      // The callback below runs in the browser. Keep named functions out of it: tsx rewrites them with a helper the page lacks.
      reply = await page.evaluate(
        async (request) => {
          const response = await fetch(request.url, {
            headers: request.headers,
            credentials: 'include',
            signal: AbortSignal.timeout(request.timeoutMs),
          });
          return { status: response.status, text: await response.text() };
        },
        { url, headers: { ...NAUKRI_API_HEADERS }, timeoutMs: CALL_TIMEOUT_MS },
      );
    } catch (err) {
      // A page that is gone ends the sync. Any other failure costs only this call.
      if (page.isClosed()) throw err;
      log.warn(`naukri sync: could not fetch ${what} (${describeFailure(err)}), skipping it`);
      return undefined;
    } finally {
      lastEndedAt = Date.now();
    }
    if (reply.status !== 200) {
      log.warn(`naukri sync: ${what} answered with status ${reply.status}, skipping it`);
      return undefined;
    }
    if (reply.text.length > MAX_REPLY_CHARS) {
      log.warn(`naukri sync: the reply for ${what} is too large to read, skipping it`);
      return undefined;
    }
    let body: unknown;
    try {
      body = JSON.parse(reply.text);
    } catch {
      log.warn(`naukri sync: the reply for ${what} is not JSON, skipping it`);
      return undefined;
    }
    const kind = `${path}|${query.days ?? ''}`;
    if (!described.has(kind)) {
      described.add(kind);
      log.debug(`naukri sync: the reply for ${what} has the shape ${describeShape(body)}`);
    }
    return body;
  };
}

interface History {
  rows: NaukriStatusSnapshot[];
  total?: number;
  recruiterActivity?: number;
  /** False when not even the first page could be read. */
  ok: boolean;
}

/** Every application Naukri lists, a page of 200 at a time while Naukri says there are more. */
async function readHistory(call: ApiCall, syncedAt: string, log: Logger): Promise<History> {
  const rows = new Map<string, NaukriStatusSnapshot>();
  const history: History = { rows: [], ok: false };
  for (let pageNumber = 1; pageNumber <= MAX_HISTORY_PAGES; pageNumber += 1) {
    const body = await call(
      NAUKRI_API.history,
      { pageSize: String(HISTORY_PAGE_SIZE), days: String(HISTORY_DAYS), filterInfo: '1', pageNumber: String(pageNumber) },
      `the applications, page ${pageNumber}`,
    );
    if (body === undefined) break;
    const page = parseHistoryPage(body, syncedAt);
    if (page === undefined) {
      log.warn(`naukri sync: the applications reply held no list of applications (${describeKeys(body)}), skipping it`);
      break;
    }
    history.ok = true;
    history.total ??= page.total;
    history.recruiterActivity ??= page.recruiterActivity;
    let added = 0;
    for (const row of page.rows) {
      if (rows.has(row.jobId)) continue;
      rows.set(row.jobId, row);
      added += 1;
    }
    // Without a total in the reply, a full page is the sign that there may be another.
    const more = history.total !== undefined ? rows.size < history.total : page.listed >= HISTORY_PAGE_SIZE;
    if (added === 0 || !more) break;
  }
  history.rows = [...rows.values()];
  return history;
}

/**
 * The applications whose details are read: the bot's own, with no snapshot yet, with no match details stored, or with statuses
 * that changed. Reading the details always stores the match details (empty when the reply reports none), so an application is
 * read once, and again only when its statuses change; an application stored before the match details were kept is read once
 * more to fill them in. The applicant count is not a reason to read again: a reply that lacks it would be read at every sync.
 */
function needsDetails(
  row: NaukriStatusSnapshot,
  before: NaukriStatusSnapshot | undefined,
  botIds: ReadonlySet<string>,
): boolean {
  if (!botIds.has(row.jobId)) return false;
  return before === undefined || before.matching === undefined || !sameStatuses(before.statuses, row.statuses);
}

/** The details an earlier snapshot holds, so a new one that does not read them again does not lose them. */
function withKnownDetails(row: NaukriStatusSnapshot, before: NaukriStatusSnapshot | undefined): NaukriStatusSnapshot {
  if (before === undefined) return row;
  return { ...row, totalApplicants: before.totalApplicants, matchScore: before.matchScore, matching: before.matching };
}

function withDetails(snapshot: NaukriStatusSnapshot, details: HistoryDescription): NaukriStatusSnapshot {
  return {
    ...snapshot,
    totalApplicants: details.totalApplicants ?? snapshot.totalApplicants,
    matchScore: details.matchScore ?? snapshot.matchScore,
    // Once the details were read the match details are on record, even when the reply reported no part of them (an empty
    // object), so such an application is not read again (see needsDetails).
    matching: { ...snapshot.matching, ...details.matching },
  };
}

const holdsNothing = (details: HistoryDescription): boolean =>
  details.totalApplicants === undefined && details.matchScore === undefined && details.matching === undefined;

/**
 * Records one snapshot of how the profile is doing: appearances in recruiters' searches over 7 and 90 days, and how the
 * applications of the last 90 days match their jobs. Resolves with whether a snapshot was written. One is written only when
 * both appearance replies could be read; a part of the profile data that could not be read is left out of it, not zeroed.
 */
async function recordPerformance(
  call: ApiCall,
  syncedAt: string,
  deps: Pick<SyncDeps, 'performance' | 'log'>,
  source?: PerformanceSnapshot['source'],
): Promise<boolean> {
  const { log } = deps;
  // Both calls pass totalAppearances=1: without it Naukri leaves totalSearchAppearances and recruiterActions at 0.
  const week = await call(
    NAUKRI_API.searchImpressions,
    { days: '7', totalAppearances: '1' },
    'the search appearances of 7 days',
  );
  const quarter = await call(
    NAUKRI_API.searchImpressions,
    { days: '90', totalAppearances: '1' },
    'the search appearances of 90 days',
  );
  const scores = await call(NAUKRI_API.applyMatchScore, { days: '90' }, 'the match scores of 90 days');
  const unreadable = (what: string, body: unknown) =>
    log.warn(`naukri sync: the reply with ${what} held nothing that could be read (${describeKeys(body)})`);
  const weekly = week === undefined ? undefined : parseImpressions(week);
  const quarterly = quarter === undefined ? undefined : parseImpressions(quarter);
  if (week !== undefined && weekly === undefined) unreadable('the search appearances of 7 days', week);
  if (quarter !== undefined && quarterly === undefined) unreadable('the search appearances of 90 days', quarter);
  if (weekly === undefined || quarterly === undefined) {
    log.warn('naukri sync: recording no profile performance this time');
    return false;
  }
  const matchScore90d = scores === undefined ? undefined : parseMatchScore(scores);
  if (scores !== undefined && matchScore90d === undefined) unreadable('the match scores', scores);

  // What the search-impressions reply holds (seen live on 2026-10-30, for 7 and for 90 days):
  // - dayWiseSearchAppearance is the window's own total, and equals the sum of its timeline. 7 days gave 67, 90 days 2919.
  // - totalSearchAppearances and recruiterActions are 90-day figures (2919 and 61) whatever `days` says, and Naukri fills them
  //   only when the call passes totalAppearances=1; without it both come back 0. So both calls pass it.
  // - percentageChange is not a comparison of the window with the one before it: on 2026-10-31 it was 172 for 7, 30 and 90
  //   days alike, with or without totalAppearances, so it is one figure whatever `days` says. It is recorded as changePercent
  //   on both windows for the record only, and must not be shown as a comparison of periods.
  // Each window's total is therefore its own dayWiseSearchAppearance, and never totalSearchAppearances, which would give the
  // 7 days the 90-day figure. Where a reply lacks its dayWiseSearchAppearance the total comes from the timeline's sum, and for
  // the 90 days from a totalSearchAppearances above zero first.
  const searches7d = weekly.windowTotal ?? sumOf(weekly.timeline);
  const searches90d =
    quarterly.windowTotal ?? positive(quarterly.total90d) ?? positive(weekly.total90d) ?? sumOf(quarterly.timeline);
  const recruiterActions90d =
    positive(quarterly.recruiterActions) ?? positive(weekly.recruiterActions) ?? quarterly.recruiterActions ?? weekly.recruiterActions;
  if (weekly.windowTotal === undefined || quarterly.windowTotal === undefined) {
    log.debug('naukri sync: a search-impressions reply had no dayWiseSearchAppearance, so its total comes from other fields');
  }
  const snapshot: PerformanceSnapshot = {
    syncedAt,
    ...(source ? { source } : {}),
    searchAppearances7d: {
      total: searches7d,
      changePercent: weekly.changePercent,
      byDay: weekly.timeline.map(({ label, count }) => ({ day: label, count })),
    },
    searchAppearances90d: {
      total: searches90d,
      changePercent: quarterly.changePercent,
      byMonth: quarterly.timeline.map(({ label, count }) => ({ month: label, count })),
    },
    recruiterActions90d,
    // The 90 days is the bigger sample; the 7 days stands in when it lists no keywords.
    searchedKeywords: rankKeywords(quarterly.keywords.length > 0 ? quarterly.keywords : weekly.keywords),
    matchScore90d,
  };
  await deps.performance.append(snapshot);
  return true;
}

/**
 * Records one snapshot of how the profile is doing, as a sync does at its end, without reading the applications: the profile
 * refresh calls it on its first Naukri refresh of a day, so the Visibility page keeps a daily figure between syncs. Resolves
 * with whether a snapshot was written. Throws SessionLostError when Naukri redirects to its login page, and AccessDeniedError
 * when it refuses the browser.
 */
export async function recordNaukriPerformance(page: Page, deps: Pick<SyncDeps, 'performance' | 'log' | 'now' | 'minGapMs'>): Promise<boolean> {
  const syncedAt = (deps.now ?? (() => new Date()))().toISOString();
  await page.goto(NAUKRI_URLS.historyPage, { waitUntil: 'domcontentloaded' });
  if (isLoginRedirect(page.url())) throw new SessionLostError('login');
  if (await isAccessDenied(page)) throw new AccessDeniedError();
  return recordPerformance(createCaller(page, deps.log, deps.minGapMs ?? DEFAULT_MIN_GAP_MS), syncedAt, deps, 'refresh');
}

/**
 * Pulls what Naukri says about the account and records it: the status of every application (views, shortlists, rejections),
 * the details of the applications the bot made, and how the profile is doing. It runs through the page, so the browser's own
 * login is the only credential used, and it never sends more than one request in `minGapMs`.
 *
 * Throws SessionLostError when Naukri redirects to its login page, AccessDeniedError when it refuses the browser, and an
 * Error when the list of applications could not be read at all. A call that fails otherwise is logged and skipped, and what
 * was written before an error stays written.
 */
export async function syncNaukri(page: Page, deps: SyncDeps): Promise<SyncSummary> {
  const { log } = deps;
  const syncedAt = (deps.now ?? (() => new Date()))().toISOString();

  await page.goto(NAUKRI_URLS.historyPage, { waitUntil: 'domcontentloaded' });
  if (isLoginRedirect(page.url())) throw new SessionLostError('login');
  if (await isAccessDenied(page)) throw new AccessDeniedError();

  const call = createCaller(page, log, deps.minGapMs ?? DEFAULT_MIN_GAP_MS);
  const previous = await deps.statuses.latestByJob();
  const botIds = await deps.applications.appliedIds('naukri');
  const history = await readHistory(call, syncedAt, log);
  const toRead = history.rows.filter((row) => needsDetails(row, previous.get(row.jobId), botIds)).length;
  log.info(`naukri sync: ${history.rows.length} applications listed, reading the details of ${toRead}`);

  const changed: SyncSummary['changed'] = [];
  let unreadable = 0;
  let unreadableSample: unknown;
  for (const row of history.rows) {
    const before = previous.get(row.jobId);
    let snapshot = withKnownDetails(row, before);
    if (needsDetails(row, before, botIds)) {
      const body = await call(
        NAUKRI_API.historyDescription,
        { jobId: row.jobId, applyType: 'normal' },
        `the details of job ${row.jobId}`,
      );
      if (body !== undefined) {
        const details = parseHistoryDescription(body);
        if (holdsNothing(details)) {
          unreadable += 1;
          unreadableSample ??= body;
        }
        snapshot = withDetails(snapshot, details);
      }
    }
    // Written as it goes, so a sync that stops halfway keeps what it has read.
    await deps.statuses.append(snapshot);
    if (before !== undefined) {
      const from = newestStatus(before.statuses)?.value;
      const to = newestStatus(snapshot.statuses)?.value;
      if (from !== to) changed.push({ jobId: snapshot.jobId, title: snapshot.title, company: snapshot.company, from, to });
    }
  }
  if (unreadable > 0) {
    log.warn(
      `naukri sync: ${unreadable} replies about application details held no applicant count or match rating that could be ` +
        `read (${describeKeys(unreadableSample)})`,
    );
  }

  const performance = await recordPerformance(call, syncedAt, deps);
  // Not an empty result: nothing was learned about the applications, and the caller should say so.
  if (!history.ok) throw new Error('Naukri did not return the list of applications, see the warnings above');

  return {
    applications: Math.max(history.rows.length, history.total ?? 0),
    recruiterActions: history.recruiterActivity ?? history.rows.filter((row) => hasRecruiterAction(row.statuses)).length,
    changed,
    performance,
  };
}
