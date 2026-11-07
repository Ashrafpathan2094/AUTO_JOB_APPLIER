import type { Page, Response } from 'playwright';
import type { Config } from '../../config/env';
import { describeFailure } from '../../core/failure-text';
import type { Logger } from '../../core/logger';
import type { JobRef } from '../../core/types';
import { excerptOf } from '../naukri/job-details';
import { FatalPortalError } from '../portal';
import { entriesOf, readApollo, refId, type ApolloData } from './apollo';
import { BEHAVIOUR, WELLFOUND_URLS } from './selectors';

/** One job as a role page's data lists it (facts section 2). */
export interface WellfoundListing {
  id: string;
  slug: string;
  title: string;
  company: string;
  /** The job's full description, in markdown. */
  description: string;
  locationNames: string[];
  remote: boolean;
  acceptedRemoteLocationNames: string[];
  jobType?: string;
  yearsExperienceMin?: number;
  /** When the job went live, in Unix seconds. */
  liveStartAt?: number;
  compensation?: string;
}

/** Why the search leaves a job out before its page is opened. */
export type LeaveOut = 'too_old' | 'too_senior' | 'job_type' | 'remote_place';

export interface LeaveOutRules {
  jobAgeDays?: number;
  maxYearsRequired?: number;
  jobTypes: string[];
  remotePlaces: string[];
}

const DAY_MS = 24 * 60 * 60 * 1000;

/** A role or place name as Wellfound's addresses write it: lower case, words joined by hyphens ("Node.js Developer" is node-js-developer). */
export function roleSlug(text: string): string {
  return text
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '');
}

/**
 * The role pages to read, in order: for each role, its page in each place, then its remote page, each from page 1 to
 * `maxPages` (`?page=N`, seen 2026-11-07). `group` is the address without the page: a page that does not exist, or lists
 * nothing, ends its group.
 */
export function rolePageUrls(settings: Pick<Config['wellfound'], 'roles' | 'places' | 'remote' | 'maxPages'>): Array<{ url: string; group: string }> {
  const unique = (names: string[]) => [...new Set(names.map(roleSlug).filter((slug) => slug !== ''))];
  const pages: Array<{ url: string; group: string }> = [];
  const add = (group: string) => {
    for (let n = 1; n <= settings.maxPages; n += 1) pages.push({ url: n === 1 ? group : `${group}?page=${n}`, group });
  };
  // "remote" is no place: Wellfound sends /role/l/<role>/remote to /role/<role>, every place (seen 2026-11-07); remote jobs
  // come from the remote pages (WELLFOUND_REMOTE).
  const places = unique(settings.places).filter((place) => place !== 'remote');
  for (const role of unique(settings.roles)) {
    for (const place of places) add(`${WELLFOUND_URLS.origin}/role/l/${role}/${place}`);
    if (settings.remote) add(`${WELLFOUND_URLS.origin}/role/r/${role}`);
  }
  return pages;
}

const text = (value: unknown): string | undefined => (typeof value === 'string' && value.trim() !== '' ? value.trim() : undefined);
const number = (value: unknown): number | undefined => (typeof value === 'number' && Number.isFinite(value) ? value : undefined);
const texts = (value: unknown): string[] => (Array.isArray(value) ? value.filter((item): item is string => typeof item === 'string' && item.trim() !== '') : []);

/**
 * The jobs a role page's data lists: every `JobListingSearchResult`, with its company from the `StartupResult` (or `Startup`)
 * whose `highlightedJobListings` names it, or that the job's own `startup` points at. A job with no id, slug, or title is left out.
 */
export function parseRolePage(data: ApolloData): WellfoundListing[] {
  const companyOfJob = new Map<string, string>();
  const companyById = new Map<string, string>();
  for (const startup of [...entriesOf(data, 'StartupResult'), ...entriesOf(data, 'Startup')]) {
    const name = text(startup.name);
    if (name === undefined) continue;
    if (startup.id !== undefined) companyById.set(String(startup.id), name);
    if (Array.isArray(startup.highlightedJobListings)) {
      for (const ref of startup.highlightedJobListings) {
        const id = refId(ref);
        if (id !== undefined) companyOfJob.set(id, name);
      }
    }
  }
  const listings: WellfoundListing[] = [];
  for (const entry of entriesOf(data, 'JobListingSearchResult')) {
    const id = entry.id === undefined ? undefined : String(entry.id);
    const slug = text(entry.slug);
    const title = text(entry.title);
    if (id === undefined || slug === undefined || title === undefined) continue;
    const startupId = refId(entry.startup);
    listings.push({
      id,
      slug,
      title,
      company: companyOfJob.get(id) ?? (startupId === undefined ? undefined : companyById.get(startupId)) ?? '',
      description: typeof entry.description === 'string' ? entry.description : '',
      locationNames: texts(entry.locationNames),
      remote: entry.remote === true,
      acceptedRemoteLocationNames: texts(entry.acceptedRemoteLocationNames),
      jobType: text(entry.jobType),
      yearsExperienceMin: number(entry.yearsExperienceMin),
      liveStartAt: number(entry.liveStartAt),
      compensation: text(entry.compensation),
    });
  }
  return listings;
}

/** Wellfound writes `full-time` on role pages and `full_time` on job pages (facts sections 2 and 3). */
const jobTypeKey = (value: string): string => value.toLowerCase().replace(/_/g, '-').trim();

/**
 * Why a job is left out before its page is opened, or undefined to keep it (spec section 6): posted longer ago than the job
 * age, asking more years than the owner has, of a job type not kept, or, only when WELLFOUND_REMOTE_PLACES names places,
 * remote but closed to them. With no places named (the default), every remote job is kept wherever it hires.
 */
export function leaveOutReason(listing: WellfoundListing, rules: LeaveOutRules, now: Date): LeaveOut | undefined {
  if (rules.jobAgeDays !== undefined && listing.liveStartAt !== undefined && now.getTime() - listing.liveStartAt * 1000 > rules.jobAgeDays * DAY_MS) {
    return 'too_old';
  }
  if (rules.maxYearsRequired !== undefined && listing.yearsExperienceMin !== undefined && listing.yearsExperienceMin > rules.maxYearsRequired) {
    return 'too_senior';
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
    ...(excerptOf(listing.description) === undefined ? {} : { descriptionExcerpt: excerptOf(listing.description) }),
  };
}

export interface SearchOptions {
  /** Jobs the account has applied to already (the applications page): left out. */
  applied: ReadonlySet<string>;
  /** The owner's years, when WELLFOUND_MAX_YEARS_REQUIRED is unset. */
  years?: number;
  log: Logger;
  /** Called with each job's listing as it is handed over, so its full description can be kept. */
  onListing?: (listing: WellfoundListing) => void;
  /** Called when a role page shows a check; it pauses for the owner or throws. The page is then loaded once more. */
  onCheck?: () => Promise<void>;
  /** Whether the page now shows a check. */
  isCheck?: (page: Page) => Promise<boolean>;
}

const NOT_FOUND_TITLE = /^404\b|page not found/i;

/** Loads a page, once more when its load was cut short by another navigation (an error page or a redirect still landing). */
async function loadPage(page: Page, url: string): Promise<Response | null> {
  try {
    return await page.goto(url, { waitUntil: 'domcontentloaded' });
  } catch (err) {
    if (page.isClosed() || !/interrupted by another navigation/i.test(String((err as Error)?.message ?? ''))) throw err;
    await page.waitForTimeout(BEHAVIOUR.settleMs);
    return page.goto(url, { waitUntil: 'domcontentloaded' });
  }
}

/** An address's path, lower case and without a trailing slash, for telling whether a page landed where it was asked to. */
function pathOf(url: string): string {
  try {
    return new URL(url).pathname.toLowerCase().replace(/\/+$/, '') || '/';
  } catch {
    return url;
  }
}

/**
 * Wellfound's jobs, from its role pages (spec section 6): each job once, the applied ones and the ones the rules leave out
 * skipped. A page that does not exist, or lists nothing, ends its group with one log line for a missing page. The counts of
 * jobs left out are logged once the pages run out.
 */
export async function* searchWellfound(page: Page, settings: Config['wellfound'], options: SearchOptions): AsyncGenerator<JobRef> {
  const rules: LeaveOutRules = {
    jobAgeDays: settings.jobAgeDays,
    maxYearsRequired: settings.maxYearsRequired ?? options.years,
    jobTypes: settings.jobTypes,
    remotePlaces: settings.remotePlaces,
  };
  const seen = new Set<string>();
  const ended = new Set<string>();
  const leftOut = new Map<LeaveOut, number>();
  for (const { url, group } of rolePageUrls(settings)) {
    if (ended.has(group)) continue;
    let response: Response | null;
    try {
      response = await loadPage(page, url);
      if (options.isCheck && options.onCheck && (await options.isCheck(page))) {
        await options.onCheck();
        response = await loadPage(page, url);
      }
    } catch (err) {
      // One page that will not load ends its own group, not the run; a closed browser and a second check still end it.
      if (page.isClosed() || err instanceof FatalPortalError) throw err;
      ended.add(group);
      options.log.warn(`wellfound: ${new URL(url).pathname} could not be loaded (${describeFailure(err)}), so the rest of its pages are passed over`);
      // The browser's own error page would cut the next page's load short; a blank tab starts it clean.
      await page.goto('about:blank').catch(() => {});
      continue;
    }
    const status = response?.status() ?? 0;
    const title = await page.title().catch(() => '');
    if (status === 404 || NOT_FOUND_TITLE.test(title)) {
      ended.add(group);
      options.log.info(`wellfound: there is no page at ${new URL(group).pathname} (404), so that role and place are passed over`);
      continue;
    }
    if (status >= 400) {
      ended.add(group);
      options.log.warn(`wellfound: ${new URL(url).pathname} answered ${status}, so the rest of its pages are passed over`);
      continue;
    }
    await page.waitForTimeout(BEHAVIOUR.settleMs);
    // A page that lands elsewhere (a place Wellfound sends to the role's page for every place) is not the place asked for.
    const landed = pathOf(page.url());
    if (landed !== pathOf(url)) {
      ended.add(group);
      options.log.info(`wellfound: ${pathOf(url)} led to ${landed}, so that role and place are passed over`);
      continue;
    }
    const listings = parseRolePage(await readApollo(page));
    if (listings.length === 0) {
      ended.add(group);
      continue;
    }
    const now = new Date();
    for (const listing of listings) {
      if (seen.has(listing.id)) continue;
      seen.add(listing.id);
      if (options.applied.has(listing.id)) continue;
      const reason = leaveOutReason(listing, rules, now);
      if (reason !== undefined) {
        leftOut.set(reason, (leftOut.get(reason) ?? 0) + 1);
        continue;
      }
      options.onListing?.(listing);
      yield toJobRef(listing);
    }
  }
  const total = [...leftOut.values()].reduce((sum, count) => sum + count, 0);
  if (total > 0) {
    const parts = [...leftOut.entries()].map(([reason, count]) => `${reason} ${count}`).join(', ');
    options.log.info(`wellfound: left out ${total} job${total === 1 ? '' : 's'} (${parts})`);
  }
}
