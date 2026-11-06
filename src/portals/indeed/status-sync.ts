import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import type { Page } from 'playwright';
import { describeFailure } from '../../core/failure-text';
import type { Logger } from '../../core/logger';
import type { NaukriStatusEntry, StatusSnapshot } from '../../core/types';
import type { StatusStore } from '../../storage/naukri-status-store';
import type { SyncSummary } from '../portal';
import { readMyJobsPage, type MyJobsEntry } from './myjobs-parse';
import { isLoginPage, SessionLostError } from './page-state';
import { BEHAVIOUR, INDEED_HOSTS, indeedUrls } from './selectors';
import { passCheck, type CheckCounter } from './session';

export interface IndeedSyncDeps {
  statuses: Pick<StatusStore, 'append' | 'latestByJob'>;
  log: Logger;
  now?: () => Date;
  /** Folder for a copy of My jobs when no application can be read from it. Optional. */
  captureDir?: string;
  /**
   * The file that says when the last sync finished (`indeed-last-sync.json`): the status lines are written only when something
   * changed, so they cannot say it. Nothing is written without it.
   */
  lastSyncFile?: string;
}

export interface IndeedSyncOptions {
  domain: string;
  checks: CheckCounter;
  waitForEnter: (message: string) => Promise<void>;
  /** How long the page gets to settle after a load or a scroll. Defaults to BEHAVIOUR.settleMs. */
  settleMs?: number;
}

const NAVIGATION_TIMEOUT_MS = 30000;
/** The statuses that only say the application went in. Any other is the employer doing something with it. */
const NO_EMPLOYER_ACTION = /^(applied|application (sent|submitted)|submitted)$/i;
/** A control that shows more of the list. Nothing else on the page is ever clicked. */
const SHOW_MORE = /^(show|load|see) more\b/i;

/** Every application My jobs lists: the page as it opens, then scrolled to its end (and "Show more" pressed) until no new one shows. */
async function readAllEntries(page: Page, settleMs: number, log: Logger): Promise<MyJobsEntry[]> {
  const byKey = new Map<string, MyJobsEntry>();
  const add = (entries: MyJobsEntry[]): number => {
    let added = 0;
    for (const entry of entries) {
      if (byKey.has(entry.jobKey)) continue;
      byKey.set(entry.jobKey, entry);
      added += 1;
    }
    return added;
  };
  add(await readMyJobsPage(page));
  for (let round = 1; round < BEHAVIOUR.myJobsMaxPages; round += 1) {
    await page.evaluate(() => window.scrollTo(0, document.body.scrollHeight)).catch(() => {});
    const more = page.getByRole('button', { name: SHOW_MORE }).filter({ visible: true }).first();
    if (await more.isVisible().catch(() => false)) await more.click({ timeout: 5000 }).catch(() => {});
    await page.waitForTimeout(settleMs);
    if (add(await readMyJobsPage(page)) === 0) break;
    log.debug(`indeed: My jobs showed more applications after scroll ${round}`);
  }
  return [...byKey.values()];
}

/** Saves the page when nothing could be read from it, so the reader can be corrected. Never throws. */
async function captureMyJobs(page: Page, deps: IndeedSyncDeps): Promise<void> {
  if (!deps.captureDir) return;
  try {
    const html = await page.evaluate(() => document.body?.outerHTML ?? '');
    const cleaned = html
      .replace(/<script[\s\S]*?<\/script>/gi, '')
      .replace(/<input\b[^>]*type=["']?hidden["']?[^>]*>/gi, '')
      .replace(/<textarea\b[^>]*g-recaptcha-response[^>]*>[\s\S]*?<\/textarea>/gi, '')
      .replace(/[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/g, 'candidate@example.com')
      .replace(/(?<!\d)(?:\+?91[-\s]?)?[6-9]\d{9}(?!\d)/g, '9999999999');
    await mkdir(deps.captureDir, { recursive: true });
    const file = join(deps.captureDir, `myjobs-${(deps.now?.() ?? new Date()).toISOString().replace(/[:.]/g, '-')}.html`);
    await writeFile(file, `<!-- ${page.url()} -->\n${cleaned}`, 'utf8');
    deps.log.info(`indeed: saved My jobs to ${file} for inspection`);
  } catch (err) {
    deps.log.debug(`indeed: could not save My jobs (${describeFailure(err)})`);
  }
}

/** The newest status of a snapshot: the last one the syncs appended. */
const newestValue = (snapshot: StatusSnapshot | undefined): string | undefined => snapshot?.statuses.at(-1)?.value;

/**
 * Reads My jobs' Applied tab and records what Indeed says about each application (`indeed-status.jsonl`). Indeed shows one
 * status per application and no dates for them, so a status is dated by the first sync that saw it and appended to what the
 * earlier syncs saw: the file keeps the history. A sign-in page is a lost session (thrown); a check is handed to the owner.
 */
export async function syncIndeed(page: Page, deps: IndeedSyncDeps, options: IndeedSyncOptions): Promise<SyncSummary> {
  const now = deps.now ?? (() => new Date());
  const settleMs = options.settleMs ?? BEHAVIOUR.settleMs;
  await page.goto(indeedUrls(options.domain).myJobsApplied, { waitUntil: 'domcontentloaded', timeout: NAVIGATION_TIMEOUT_MS });
  await page.waitForTimeout(settleMs);
  if (await isLoginPage(page)) throw new SessionLostError('login');
  await passCheck(page, { waitForEnter: options.waitForEnter, log: deps.log, checks: options.checks });
  if (await isLoginPage(page)) throw new SessionLostError('login');

  // My jobs could send the browser elsewhere (a prompt, a new page of Indeed's): only the Applied tab itself is read.
  if (new URL(page.url()).hostname !== INDEED_HOSTS.myJobs) {
    deps.log.warn(`indeed: My jobs did not open (the browser is on ${new URL(page.url()).hostname}); no status was read`);
    await captureMyJobs(page, deps);
    return { applications: 0, recruiterActions: 0, changed: [], performance: false };
  }
  const entries = await readAllEntries(page, settleMs, deps.log);
  if (entries.length === 0) {
    deps.log.warn('indeed: no application could be read from My jobs; if you have applied on Indeed, the page may have changed');
    await captureMyJobs(page, deps);
  }
  const syncedAt = now().toISOString();
  const latest = await deps.statuses.latestByJob();
  const changed: SyncSummary['changed'] = [];
  let written = 0;
  for (const entry of entries) {
    const newest = latest.get(entry.jobKey);
    const previous: NaukriStatusEntry[] = newest?.statuses ?? [];
    const from = newestValue(newest);
    const statuses = from === entry.status ? previous : [...previous, { id: 0, value: entry.status, at: syncedAt }];
    if (newest !== undefined && from !== entry.status) changed.push({ jobId: entry.jobKey, title: entry.title, company: entry.company, from, to: entry.status });
    const snapshot: StatusSnapshot = { portal: 'indeed', jobId: entry.jobKey, syncedAt, title: entry.title, company: entry.company, statuses };
    if (await deps.statuses.append(snapshot)) written += 1;
  }
  deps.log.debug(`indeed: My jobs listed ${entries.length} applications, ${written} lines written`);
  const summary: SyncSummary = {
    applications: entries.length,
    recruiterActions: entries.filter((entry) => !NO_EMPLOYER_ACTION.test(entry.status)).length,
    changed,
    performance: false,
  };
  if (deps.lastSyncFile) {
    // Bookkeeping: a failure to write it is logged and never fails the sync.
    const line = { syncedAt, applications: summary.applications, recruiterActions: summary.recruiterActions };
    await writeFile(deps.lastSyncFile, `${JSON.stringify(line)}\n`, 'utf8').catch((err: unknown) =>
      deps.log.debug(`indeed: could not write ${deps.lastSyncFile} (${describeFailure(err)})`),
    );
  }
  return summary;
}
