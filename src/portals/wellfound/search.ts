import type { Page } from 'playwright';
import type { Config, WellfoundSort } from '../../config/env';
import type { Logger } from '../../core/logger';
import type { JobRef } from '../../core/types';
import { pause, SMALL_PAUSE } from '../../runner/delays';
import { entriesOf, readApollo, refId, type ApolloData } from './apollo';
import { BEHAVIOUR, SELECTORS, SORT_NAMES, TEXT, WELLFOUND_URLS } from './selectors';

/** One job as the jobs list shows it: its card's row, with what the page's data says about it (facts section 2). */
export interface WellfoundListing {
  id: string;
  slug: string;
  title: string;
  company: string;
  locationNames: string[];
  remote: boolean;
  acceptedRemoteLocationNames: string[];
  jobType?: string;
  /** When the job went live, in Unix seconds. */
  liveStartAt?: number;
  compensation?: string;
  /** Wellfound's own word that the account applied to the job (`currentUserApplied`). */
  applied: boolean;
}

/** A job row of a startup card, as the page lists it. */
export interface ListedJob {
  id: string;
  slug: string;
  title: string;
  company: string;
}

/**
 * Why the search leaves a job out before its popup is opened. The years a job asks are not in the list's data, so they are
 * read in the popup (apply.ts).
 */
export type LeaveOut = 'too_old' | 'job_type' | 'remote_place';

export interface LeaveOutRules {
  jobAgeDays?: number;
  jobTypes: string[];
  remotePlaces: string[];
}

const DAY_MS = 24 * 60 * 60 * 1000;

const text = (value: unknown): string | undefined => (typeof value === 'string' && value.trim() !== '' ? value.trim() : undefined);
const number = (value: unknown): number | undefined => (typeof value === 'number' && Number.isFinite(value) ? value : undefined);
const texts = (value: unknown): string[] => (Array.isArray(value) ? value.filter((item): item is string => typeof item === 'string' && item.trim() !== '') : []);

/**
 * The job rows of the startup cards now on the page, in the page's order (seen 2026-11-07): each `/jobs/<id>-<slug>` link in
 * a `StartupResult`, its text the job's title, the card's h2 its company.
 */
export async function readListedJobs(page: Page): Promise<ListedJob[]> {
  // Runs in the browser: no named functions here (tsx rewrites them with a helper the page lacks).
  return page
    .evaluate((card) => {
      const out: Array<{ id: string; slug: string; title: string; company: string }> = [];
      for (const startup of Array.from(document.querySelectorAll(card))) {
        const company = (startup.querySelector('h2')?.textContent ?? '').replace(/\s+/g, ' ').trim();
        for (const link of Array.from(startup.querySelectorAll('a[href]'))) {
          let path = '';
          try {
            path = new URL(link.getAttribute('href') ?? '', location.origin).pathname;
          } catch {
            continue;
          }
          const match = /^\/jobs\/(\d+)-([^/?#]+)$/.exec(path);
          if (!match) continue;
          out.push({ id: match[1], slug: match[2], title: (link.textContent ?? '').replace(/\s+/g, ' ').trim(), company });
        }
      }
      return out;
    }, SELECTORS.startupCard)
    .catch(() => [] as ListedJob[]);
}

/**
 * The listed jobs with the page's data over them (seen 2026-11-07): each job's `JobListingSearchResult` (type, places, when it
 * went live, pay, `currentUserApplied`), and its company from the `StartupSearchResult` whose `highlightedJobListings` names
 * it. A row with no data entry keeps what its card says.
 */
export function mergeListings(listed: readonly ListedJob[], data: ApolloData): WellfoundListing[] {
  const companyOfJob = new Map<string, string>();
  for (const startup of [...entriesOf(data, 'StartupSearchResult'), ...entriesOf(data, 'StartupResult')]) {
    const name = text(startup.name);
    if (name === undefined || !Array.isArray(startup.highlightedJobListings)) continue;
    for (const ref of startup.highlightedJobListings) {
      const id = refId(ref);
      if (id !== undefined) companyOfJob.set(id, name);
    }
  }
  const entries = new Map<string, Record<string, unknown>>();
  for (const entry of entriesOf(data, 'JobListingSearchResult')) {
    if (entry.id !== undefined) entries.set(String(entry.id), entry);
  }
  return listed.map((row) => {
    const entry = entries.get(row.id) ?? {};
    return {
      id: row.id,
      slug: text(entry.slug) ?? row.slug,
      title: text(entry.title) ?? row.title,
      company: companyOfJob.get(row.id) ?? row.company,
      locationNames: texts(entry.locationNames),
      remote: entry.remote === true,
      acceptedRemoteLocationNames: texts(entry.acceptedRemoteLocationNames),
      jobType: text(entry.jobType),
      liveStartAt: number(entry.liveStartAt),
      compensation: text(entry.compensation),
      applied: entry.currentUserApplied === true,
    };
  });
}

/** Wellfound writes `full-time` in the list's data and `full_time` on job pages (facts sections 2 and 3). */
const jobTypeKey = (value: string): string => value.toLowerCase().replace(/_/g, '-').trim();

/**
 * Why a job is left out before its popup is opened, or undefined to keep it (spec section 6): posted longer ago than the job
 * age, of a job type not kept, or, only when WELLFOUND_REMOTE_PLACES names places, remote but closed to them. With no places
 * named (the default), every remote job is kept wherever it hires.
 */
export function leaveOutReason(listing: WellfoundListing, rules: LeaveOutRules, now: Date): LeaveOut | undefined {
  if (rules.jobAgeDays !== undefined && listing.liveStartAt !== undefined && now.getTime() - listing.liveStartAt * 1000 > rules.jobAgeDays * DAY_MS) {
    return 'too_old';
  }
  if (listing.jobType !== undefined && !rules.jobTypes.map(jobTypeKey).includes(jobTypeKey(listing.jobType))) return 'job_type';
  if (listing.remote && rules.remotePlaces.length > 0 && listing.acceptedRemoteLocationNames.length > 0) {
    const places = rules.remotePlaces.map((place) => place.toLowerCase());
    const open = listing.acceptedRemoteLocationNames.some((name) => places.some((place) => name.toLowerCase().includes(place)));
    if (!open) return 'remote_place';
  }
  return undefined;
}

/** The job as the runner and the records take it. */
export function toJobRef(listing: WellfoundListing): JobRef {
  const location = listing.locationNames.length > 0 ? listing.locationNames.join(', ') : listing.remote ? 'Remote' : undefined;
  return {
    portal: 'wellfound',
    id: listing.id,
    title: listing.title,
    company: listing.company,
    url: WELLFOUND_URLS.job(listing.id, listing.slug),
    ...(location === undefined ? {} : { location }),
    ...(listing.liveStartAt === undefined ? {} : { postedAt: new Date(listing.liveStartAt * 1000).toISOString() }),
    ...(listing.compensation === undefined ? {} : { salaryText: listing.compensation }),
    ...(listing.jobType === undefined ? {} : { employmentType: listing.jobType }),
    applyType: 'portal',
  };
}

export interface SearchOptions {
  /** Jobs the account has applied to already (the applications page): left out. */
  applied: ReadonlySet<string>;
  log: Logger;
  /** Called when the jobs list shows a check; it pauses for the owner or throws. The list is then loaded once more. */
  onCheck?: () => Promise<void>;
  /** Whether the page now shows a check. */
  isCheck?: (page: Page) => Promise<boolean>;
  /** How long the list gets to show its first startups, and to add more after a scroll; checks shorten them. */
  listWaitMs?: number;
  scrollWaitMs?: number;
  settleMs?: number;
  /** How long "0 results" must hold before the list counts as empty; checks shorten it. */
  emptyHoldMs?: number;
}

/** The results count over the list ("126 results"), or undefined while none shows. */
async function resultsCount(page: Page): Promise<number | undefined> {
  const headings = await page.locator(`${SELECTORS.jobSearchResults} h4`).allInnerTexts().catch(() => [] as string[]);
  for (const heading of headings) {
    const match = TEXT.results.exec(heading.trim());
    if (match) return Number(match[1].replace(/,/g, ''));
  }
  return undefined;
}

/**
 * Opens the jobs list and waits for its first startups. Says whether it lists any, shows none, or never showed. The list reads
 * "0 results" while its first jobs are still loading (seen 2026-11-07), so only a "0 results" that holds for `emptyHoldMs`
 * counts as empty.
 */
async function openJobsList(page: Page, options: SearchOptions): Promise<'listed' | 'empty' | 'not_shown'> {
  await page.goto(WELLFOUND_URLS.jobs, { waitUntil: 'domcontentloaded' });
  if (options.isCheck && options.onCheck && (await options.isCheck(page))) {
    await options.onCheck();
    await page.goto(WELLFOUND_URLS.jobs, { waitUntil: 'domcontentloaded' });
  }
  const deadline = Date.now() + (options.listWaitMs ?? BEHAVIOUR.listWaitMs);
  const hold = options.emptyHoldMs ?? BEHAVIOUR.emptyHoldMs;
  let zeroSince: number | undefined;
  for (;;) {
    if ((await page.locator(SELECTORS.startupCard).count().catch(() => 0)) > 0) break;
    const zero = (await resultsCount(page)) === 0;
    zeroSince = zero ? (zeroSince ?? Date.now()) : undefined;
    if (zeroSince !== undefined && Date.now() - zeroSince >= hold) return 'empty';
    if (Date.now() >= deadline || page.isClosed()) return zero ? 'empty' : 'not_shown';
    await page.waitForTimeout(250);
  }
  await page.waitForTimeout(options.settleMs ?? BEHAVIOUR.settleMs);
  return 'listed';
}

const cardCount = (page: Page): Promise<number> => page.locator(SELECTORS.startupCard).count().catch(() => 0);

/** Scrolls to the list's foot and waits for more startups. False when none came. */
async function loadMore(page: Page, waitMs: number): Promise<boolean> {
  const before = await cardCount(page);
  await pause(SMALL_PAUSE);
  await page.evaluate('window.scrollTo(0, document.body.scrollHeight)').catch(() => {});
  const deadline = Date.now() + waitMs;
  while (Date.now() < deadline && !page.isClosed()) {
    await page.waitForTimeout(250);
    if ((await cardCount(page)) > before) {
      // The new cards' data lands with them; a moment more lets the last of them draw.
      await page.waitForTimeout(500);
      return true;
    }
  }
  return false;
}

/**
 * Scrolls a list that was loaded again (a popup opened by its address, a new login, a popup that would not close) back to the
 * depth it had reached, so those loads do not count against `WELLFOUND_MAX_PAGES` (the jobs on them were seen already).
 * True when it had to.
 */
async function restoreDepth(page: Page, reached: number, waitMs: number): Promise<boolean> {
  if ((await cardCount(page)) >= reached) return false;
  for (let tries = 0; tries < 100 && (await cardCount(page)) < reached; tries += 1) {
    if (!(await loadMore(page, waitMs))) break;
  }
  return true;
}

const firstLine = (text: string): string => text.split('\n')[0].replace(/\s+/g, ' ').trim();
const firstJobLink = (page: Page): Promise<string> =>
  page
    .locator(`${SELECTORS.startupCard} a[href*="/jobs/"]`)
    .first()
    .getAttribute('href', { timeout: 1000 })
    .then((href) => href ?? '')
    .catch(() => '');

/**
 * Puts the jobs list in the order asked for (WELLFOUND_SORT) with its "Sort by" control (seen 2026-11-08): the button showing
 * the order now, then the order's own button in the list it opens. Wellfound keeps no choice across loads, so this runs after
 * every load of the list. `kept` when the list was in that order already, `changed` when it was picked (the list then starts
 * again from its first startups), `missing` when the control or the order could not be found (the list keeps its order).
 * Presses nothing else.
 */
export async function ensureSort(page: Page, sort: WellfoundSort, waitMs: number, settleMs: number): Promise<'kept' | 'changed' | 'missing'> {
  const wanted = SORT_NAMES[sort].toLowerCase();
  const control = page.locator('span', { hasText: TEXT.sortLabel }).first().locator('xpath=..');
  const toggle = control.locator('button').first();
  if ((await toggle.count().catch(() => 0)) === 0) return 'missing';
  const current = firstLine(await toggle.innerText({ timeout: 2000 }).catch(() => '')).toLowerCase();
  if (current === wanted) return 'kept';
  const before = await firstJobLink(page);
  await pause(SMALL_PAUSE);
  await toggle.click({ timeout: 10000 });
  const option = control
    .locator('li button')
    .filter({ visible: true })
    .filter({ hasText: new RegExp(`^\\s*${SORT_NAMES[sort].replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}`, 'i') })
    .first();
  if (!(await option.waitFor({ state: 'visible', timeout: 5000 }).then(() => true, () => false))) {
    await page.keyboard.press('Escape').catch(() => {});
    return 'missing';
  }
  await pause(SMALL_PAUSE);
  await option.click({ timeout: 10000 });
  // The list draws again in the new order: wait for the control to name it and the first job to change (it may not, if the
  // same job leads both orders, so the wait has an end), then for the cards.
  const deadline = Date.now() + waitMs;
  while (Date.now() < deadline && !page.isClosed()) {
    const named = firstLine(await toggle.innerText({ timeout: 1000 }).catch(() => '')).toLowerCase() === wanted;
    const moved = (await firstJobLink(page)) !== before && (await cardCount(page)) > 0;
    if (named && moved) break;
    await page.waitForTimeout(250);
  }
  await page.locator(SELECTORS.startupCard).first().waitFor({ state: 'visible', timeout: waitMs }).catch(() => {});
  await page.waitForTimeout(settleMs);
  return 'changed';
}

/**
 * Wellfound's jobs, from its jobs list (spec section 6): the account's saved search as wellfound.com/jobs shows it, each job
 * once, in the list's order. Jobs applied to already, by Wellfound's word or the applications page, are passed over, and the
 * rules leave some out. When the jobs on the page run out it scrolls for more, `maxPages` loads in all (each about 14
 * startups). How many jobs were read and left out is logged once, however the search ends: the list running out, the run
 * stopping at its cap, or an error.
 */
export async function* searchWellfound(
  page: Page,
  settings: Pick<Config['wellfound'], 'maxPages' | 'jobAgeDays' | 'jobTypes' | 'remotePlaces'> & Partial<Pick<Config['wellfound'], 'sort'>>,
  options: SearchOptions,
): AsyncGenerator<JobRef> {
  const settle = options.settleMs ?? BEHAVIOUR.settleMs;
  // The order asked for; left out (checks), the list keeps the order it shows.
  const sorted = async (waitMs: number): Promise<'kept' | 'changed' | 'missing'> => (settings.sort === undefined ? 'kept' : ensureSort(page, settings.sort, waitMs, settle));
  const rules: LeaveOutRules = { jobAgeDays: settings.jobAgeDays, jobTypes: settings.jobTypes, remotePlaces: settings.remotePlaces };
  const seen = new Set<string>();
  const leftOut = new Map<LeaveOut, number>();
  let appliedAlready = 0;
  let shown: 'listed' | 'empty' | 'not_shown' | undefined;
  /** The most startup cards the list has held in this search. */
  let reached = 0;
  try {
    shown = await openJobsList(page, options);
    if (shown !== 'listed') return;
    const waitMs = options.scrollWaitMs ?? BEHAVIOUR.scrollWaitMs;
    if (settings.sort !== undefined) {
      const how = await sorted(waitMs);
      if (how === 'changed') options.log.info(`wellfound: sorted the jobs list by ${SORT_NAMES[settings.sort]}`);
      if (how === 'missing') options.log.warn(`wellfound: the jobs list's "Sort by" did not offer ${SORT_NAMES[settings.sort]}, so the list keeps the order it shows`);
    }
    for (let load = 1; ; load += 1) {
      reached = Math.max(reached, await cardCount(page));
      const listings = mergeListings(await readListedJobs(page), await readApollo(page));
      const now = new Date();
      for (const listing of listings) {
        if (seen.has(listing.id)) continue;
        seen.add(listing.id);
        if (listing.applied || options.applied.has(listing.id)) {
          appliedAlready += 1;
          continue;
        }
        const reason = leaveOutReason(listing, rules, now);
        if (reason !== undefined) {
          leftOut.set(reason, (leftOut.get(reason) ?? 0) + 1);
          continue;
        }
        yield toJobRef(listing);
      }
      if (load >= settings.maxPages) break;
      // An apply that loaded the list again left only its first startups, in Wellfound's own order: the order is picked again,
      // then the list is scrolled back to where it was, without counting those loads.
      await sorted(waitMs);
      if (await restoreDepth(page, reached, waitMs)) options.log.info('wellfound: the jobs list was loaded again, so it was scrolled back to where it was');
      if (!(await loadMore(page, waitMs))) break;
    }
  } finally {
    if (shown === 'empty') {
      options.log.info('wellfound: the jobs list shows no jobs for your search; set the search on wellfound.com/jobs');
    } else if (shown === 'not_shown') {
      options.log.warn(`wellfound: the jobs list showed no jobs within its wait (the page is at ${page.isClosed() ? 'a closed tab' : new URL(page.url()).pathname})`);
    } else if (shown === 'listed') {
      const total = [...leftOut.values()].reduce((sum, count) => sum + count, 0);
      const parts = total === 0 ? '' : ` (${[...leftOut.entries()].map(([reason, count]) => `${reason} ${count}`).join(', ')})`;
      options.log.info(
        `wellfound: read ${seen.size} job${seen.size === 1 ? '' : 's'} on the jobs list, ${appliedAlready} applied to already; left out ${total} job${total === 1 ? '' : 's'}${parts}`,
      );
    }
  }
}
