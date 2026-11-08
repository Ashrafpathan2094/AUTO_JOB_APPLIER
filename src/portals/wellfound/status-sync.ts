import { writeFile } from 'node:fs/promises';
import type { Page } from 'playwright';
import { describeFailure } from '../../core/failure-text';
import type { Logger } from '../../core/logger';
import type { NaukriStatusEntry, StatusSnapshot } from '../../core/types';
import type { StatusStore } from '../../storage/naukri-status-store';
import { SessionLostError } from '../indeed/page-state';
import type { CheckCounter } from '../indeed/session';
import type { SyncSummary } from '../portal';
import { entriesOf, readApollo, refId, type ApolloData } from './apollo';
import { isWellfoundUrl } from './apply';
import { BEHAVIOUR, TEXT, WELLFOUND_URLS } from './selectors';
import { passCheck } from './session';

/** One application as Wellfound's applications page holds it. */
export interface WellfoundApplication {
  /** The job's id (its JobListing's), as the tool's own records name it. */
  jobId: string;
  title: string;
  company: string;
  /** Wellfound's status for it, in words ("Applied", "Archived"). */
  status: string;
  /** When it was made (the JobApplication's `createdAt`), when the page gives it. */
  appliedAt?: string;
}

export interface WellfoundSyncDeps {
  statuses: Pick<StatusStore, 'append' | 'latestByJob'>;
  log: Logger;
  now?: () => Date;
  /**
   * The file that says when the last sync finished (`wellfound-last-sync.json`): the status lines are written only when
   * something changed, so they cannot say it. Nothing is written without it.
   */
  lastSyncFile?: string;
}

export interface WellfoundSyncOptions {
  checks: CheckCounter;
  waitForEnter: (message: string) => Promise<void>;
  /** How long the page gets to settle after a load or a scroll. Defaults to BEHAVIOUR.settleMs. */
  settleMs?: number;
  /** How long the list gets to arrive in the page's data. */
  waitMs?: number;
}

const NAVIGATION_TIMEOUT_MS = 30000;
/** The applications page fetches its list after it loads (seen 2026-11-07), so it is looked for a while. */
const LIST_WAIT_MS = 10000;
const LIST_POLL_MS = 500;
/** Scrolls to the list's foot, for a list that shows more as it is scrolled. Nothing on the page is ever clicked. */
const MAX_SCROLLS = 10;
/**
 * The statuses that only say the application went in and waits: Wellfound's Pending ("the company has not made a decision",
 * its help article, help.wellfound.com/article/763-status-applications), or the words other sites use for it.
 */
const JUST_SENT = /^(pending|applied|submitted|application (sent|submitted))$/i;
/**
 * The statuses that do not say the employer did anything: waiting, put away or taken back, expired (Wellfound expires an
 * application the company does not act on in two weeks), or handled in the company's own system ("Status Updates Offsite").
 */
const NO_EMPLOYER_ACTION = /^(pending|applied|submitted|application (sent|submitted)|archived|withdrawn|expired)$|offsite/i;

/** The entry a reference names (`{ __ref: 'JobListing:501' }`), or the value itself when the page holds it inline. */
function deref(data: ApolloData, value: unknown): Record<string, unknown> | undefined {
  if (value === null || typeof value !== 'object') return undefined;
  const ref = (value as { __ref?: unknown }).__ref;
  return typeof ref === 'string' ? data[ref] : (value as Record<string, unknown>);
}

const textOf = (value: unknown): string => (typeof value === 'string' ? value.trim() : '');

/** A status in words: `NOT_SELECTED` reads "Not selected"; one already in words is kept as it is. */
function statusWords(raw: string): string {
  if (!/^[A-Z0-9_]+$/.test(raw)) return raw;
  const words = raw.toLowerCase().replace(/_+/g, ' ').trim();
  return words.charAt(0).toUpperCase() + words.slice(1);
}

/** A time given as ISO text, or as seconds or milliseconds since 1970, as ISO text; undefined when there is none. */
function isoTime(value: unknown): string | undefined {
  if (typeof value === 'number' && Number.isFinite(value) && value > 0) return new Date(value < 1e12 ? value * 1000 : value).toISOString();
  if (typeof value !== 'string' || value.trim() === '') return undefined;
  const time = Date.parse(value);
  return Number.isNaN(time) ? undefined : new Date(time).toISOString();
}

/**
 * Every application the applications page's data lists, once per job, in the order it holds them (facts section 5: each
 * `JobApplication` with its `status`, `archived`, `createdAt` in seconds, `startup`, and `jobListing`; the statuses seen are
 * PENDING, ACCEPTED, and REJECTED, read as "Pending", "Accepted", "Rejected"). One that names no job is passed over. With no
 * status, an archived one reads "Archived", and any other "Pending": the page lists it, so it went in.
 */
export function applicationsFrom(data: ApolloData): WellfoundApplication[] {
  const byJob = new Map<string, WellfoundApplication>();
  for (const application of entriesOf(data, 'JobApplication')) {
    const listing = deref(data, application.jobListing);
    const jobId = refId(application.jobListing) ?? (textOf(listing?.id) || undefined);
    if (jobId === undefined || byJob.has(jobId)) continue;
    const raw = textOf(application.status);
    const status = raw !== '' ? statusWords(raw) : application.archived === true ? 'Archived' : 'Pending';
    const appliedAt = isoTime(application.createdAt);
    byJob.set(jobId, {
      jobId,
      title: textOf(listing?.title),
      company: textOf(deref(data, application.startup)?.name),
      status,
      ...(appliedAt === undefined ? {} : { appliedAt }),
    });
  }
  return [...byJob.values()];
}

/** The newest status of a snapshot: the last one the syncs appended. */
const newestValue = (snapshot: StatusSnapshot | undefined): string | undefined => snapshot?.statuses.at(-1)?.value;

/**
 * An application's statuses the first time a sync sees it. Wellfound says when each application went out (`createdAt`, the
 * end of its five-minute hold), and every application is Pending until the company decides, so it reads as Pending from then;
 * a status that already says more is dated by this sync, as nothing says when it changed.
 */
function firstStatuses(application: WellfoundApplication, syncedAt: string): NaukriStatusEntry[] {
  const now: NaukriStatusEntry = { id: 0, value: application.status, at: syncedAt };
  if (application.appliedAt === undefined) return [now];
  if (JUST_SENT.test(application.status)) return [{ id: 0, value: application.status, at: application.appliedAt }];
  return [{ id: 0, value: 'Pending', at: application.appliedAt }, now];
}

/**
 * Records what Wellfound says about each application (`wellfound-status.jsonl`): a line for an application only when its status
 * changed since its newest line, so the file is a change log, each new status dated by the sync that first saw it.
 */
export async function recordWellfoundStatuses(applications: readonly WellfoundApplication[], deps: WellfoundSyncDeps): Promise<SyncSummary> {
  const syncedAt = (deps.now?.() ?? new Date()).toISOString();
  const latest = await deps.statuses.latestByJob();
  const changed: SyncSummary['changed'] = [];
  let written = 0;
  for (const application of applications) {
    const newest = latest.get(application.jobId);
    const from = newestValue(newest);
    let statuses: NaukriStatusEntry[];
    if (newest === undefined || from === undefined) {
      statuses = firstStatuses(application, syncedAt);
    } else if (from === application.status) {
      statuses = newest.statuses;
    } else {
      statuses = [...newest.statuses, { id: 0, value: application.status, at: syncedAt }];
      changed.push({ jobId: application.jobId, title: application.title, company: application.company, from, to: application.status });
    }
    const snapshot: StatusSnapshot = { portal: 'wellfound', jobId: application.jobId, syncedAt, title: application.title, company: application.company, statuses };
    if (await deps.statuses.append(snapshot)) written += 1;
  }
  deps.log.debug(`wellfound: the applications page listed ${applications.length} applications, ${written} lines written`);
  const summary: SyncSummary = {
    applications: applications.length,
    recruiterActions: applications.filter((application) => !NO_EMPLOYER_ACTION.test(application.status)).length,
    changed,
    performance: false,
  };
  if (deps.lastSyncFile) {
    // Bookkeeping: a failure to write it is logged and never fails the sync.
    const line = { syncedAt, applications: summary.applications, recruiterActions: summary.recruiterActions };
    await writeFile(deps.lastSyncFile, `${JSON.stringify(line)}\n`, 'utf8').catch((err: unknown) =>
      deps.log.debug(`wellfound: could not write ${deps.lastSyncFile} (${describeFailure(err)})`),
    );
  }
  return summary;
}

/** Every application the page lists: its data once the list has arrived, then again after each scroll to its foot that shows more. */
async function readAllApplications(page: Page, settleMs: number, waitMs: number, log: Logger): Promise<WellfoundApplication[]> {
  const deadline = Date.now() + waitMs;
  let applications = applicationsFrom(await readApollo(page));
  while (applications.length === 0 && Date.now() < deadline) {
    await page.waitForTimeout(LIST_POLL_MS);
    applications = applicationsFrom(await readApollo(page));
  }
  for (let round = 1; round <= MAX_SCROLLS && applications.length > 0; round += 1) {
    await page.evaluate(() => window.scrollTo(0, document.body.scrollHeight)).catch(() => {});
    await page.waitForTimeout(settleMs);
    const more = applicationsFrom(await readApollo(page));
    if (more.length <= applications.length) break;
    log.debug(`wellfound: the applications page showed more after scroll ${round}`);
    applications = more;
  }
  return applications;
}

/** The address path the browser is on, or empty when the address cannot be read. */
function pathOf(page: Page): string {
  try {
    return new URL(page.url()).pathname;
  } catch {
    return '';
  }
}

/**
 * Reads Wellfound's applications page and records what it says about each application (`wellfound-status.jsonl`). Only the
 * page's own data is read, and nothing on it is clicked. A sign-in page is a lost session (thrown); a check is handed to the
 * owner. A browser sent anywhere else reads nothing and writes nothing.
 */
export async function syncWellfound(page: Page, deps: WellfoundSyncDeps, options: WellfoundSyncOptions): Promise<SyncSummary> {
  const settleMs = options.settleMs ?? BEHAVIOUR.settleMs;
  await page.goto(WELLFOUND_URLS.applications, { waitUntil: 'domcontentloaded', timeout: NAVIGATION_TIMEOUT_MS });
  await page.waitForTimeout(settleMs);
  await passCheck(page, { checks: options.checks, waitForEnter: options.waitForEnter, log: deps.log });
  if (TEXT.loginPath.test(pathOf(page))) throw new SessionLostError('login', { site: 'wellfound' });
  if (!isWellfoundUrl(page.url()) || !pathOf(page).startsWith(new URL(WELLFOUND_URLS.applications).pathname)) {
    deps.log.warn(`wellfound: the applications page did not open (the browser is on ${pathOf(page) || 'another page'}); no status was read`);
    return { applications: 0, recruiterActions: 0, changed: [], performance: false };
  }
  const applications = await readAllApplications(page, settleMs, options.waitMs ?? LIST_WAIT_MS, deps.log);
  if (applications.length === 0) {
    deps.log.warn('wellfound: no application could be read from the applications page; if you have applied on Wellfound, the page may have changed');
  }
  return recordWellfoundStatuses(applications, deps);
}
