import type { Page } from 'playwright';
import { describeFailure } from '../../core/failure-text';
import { httpsUrlOf } from '../../core/json-fields';
import type { NaukriSource } from '../../config/env';
import type { Logger } from '../../core/logger';
import type { JobRef, SearchFilters } from '../../core/types';
import { pause, SMALL_PAUSE } from '../../runner/delays';
import { FatalPortalError } from '../portal';
import { AccessDeniedError, isAccessDenied, isCaptchaVisible, isLoginRedirect, SessionLostError } from './page-state';
import { enrichJobFromApi, listenForJobReply, readJobReply } from './job-details';
import { NAUKRI_URLS, SELECTORS, TEXT } from './selectors';

export interface SearchOptions {
  captureTimeoutMs?: number;
  /** How long to wait for result cards when the API gave nothing usable. Defaults to 10 seconds. */
  domWaitMs?: number;
  /**
   * Called when a results page redirects to the login page, says in its search reply that the browser is logged out, or
   * shows a captcha; the error's `kind` says which (`login` for the first two). It should put that right (log in again, or
   * wait for the captcha to be solved in the page that is still open), after which the same page is loaded once more. A
   * second loss on that page is not recovered, so it reaches the caller.
   */
  onSessionLost?: (error: SessionLostError) => Promise<void>;
  log?: Logger;
}

export const CTC_BUCKETS = ['0to3', '3to6', '6to10', '10to15', '15to25', '25to50', '50to75', '75to100', '100to500'] as const;

export function slugify(text: string): string {
  return text
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '');
}

export function ctcBucketsAtOrAbove(minLpa: number): string[] {
  return CTC_BUCKETS.filter((bucket) => Number(bucket.split('to')[1]) > minLpa);
}

/**
 * The address of one results page, in the form Naukri's own pager links to: the keyword and the locations in the path
 * (`/full-stack-developer-jobs-in-mumbai-bengaluru-remote-2`), the filters as query parameters, and no `k` or `l`.
 *
 * Confirmed live on 2026-10-31: with `k` and `l` in the query, Naukri redirects the page to the first location alone and
 * drops the experience and job-age filters, and any page number in the path is lost too (page 2 and 3 came back as the
 * unfiltered page 1). The path form keeps all the locations, the filters and the page number: pages 1, 2 and 3 of one
 * search shared no job, and each reply still carried isLoggedIn.
 */
export function buildSearchUrl(keyword: string, filters: SearchFilters, pageNo: number): string {
  const keywordSlug = slugify(keyword);
  const locationSlug = filters.locations.map(slugify).filter(Boolean).join('-');
  let path = locationSlug ? `/${keywordSlug}-jobs-in-${locationSlug}` : `/${keywordSlug}-jobs`;
  if (pageNo > 1) path += `-${pageNo}`;

  const params = new URLSearchParams();
  if (filters.experienceYears !== undefined) params.set('experience', String(filters.experienceYears));
  if (filters.jobAgeDays !== undefined) params.set('jobAge', String(filters.jobAgeDays));
  if (filters.salaryMinLpa !== undefined) {
    for (const bucket of ctcBucketsAtOrAbove(filters.salaryMinLpa)) params.append('ctcFilter', bucket);
  }
  const query = params.toString();
  return `https://www.naukri.com${path}${query === '' ? '' : `?${query}`}`;
}

interface SearchApiJob {
  jobId?: string | number;
  title?: string;
  companyName?: string;
  jdURL?: string;
  placeholders?: Array<{ type?: string; label?: string }>;
  createdDate?: number;
  /** True when the job is applied to on the company's own site (confirmed against 35 live jobs on 2026-10-30). */
  companyApplyJob?: boolean;
  /** The employer's logo address. */
  logoPath?: string;
  /** The job's tags and skills as one comma-separated text. */
  tagsAndSkills?: string;
}

/** Resolves a job href against the Naukri home page. Returns undefined when the href cannot be parsed. */
function absoluteJobUrl(href: string): string | undefined {
  try {
    return new URL(href, NAUKRI_URLS.home).href;
  } catch {
    return undefined;
  }
}

/** Formats a millisecond timestamp as ISO text. Returns undefined unless it is a finite number that makes a valid date. */
function isoDate(ms: unknown): string | undefined {
  if (typeof ms !== 'number' || !Number.isFinite(ms)) return undefined;
  const date = new Date(ms);
  return Number.isNaN(date.getTime()) ? undefined : date.toISOString();
}

/**
 * The login flag in a search API reply: `isLoggedIn` when the reply holds one as a boolean, otherwise undefined. Naukri fills
 * it in from the session itself, so how a page looks cannot change it (confirmed 2026-10-26).
 */
export function readLoginFlag(body: unknown): boolean | undefined {
  const flag = (body as { isLoggedIn?: unknown } | null | undefined)?.isLoggedIn;
  return typeof flag === 'boolean' ? flag : undefined;
}

/**
 * True for an address of Naukri's own search API: on Naukri's origin, with a path that starts with the API's. A reply from
 * anywhere else is not read as Naukri's word on the session or the results, whatever its path or query holds.
 */
export function isSearchApiUrl(url: string): boolean {
  try {
    const { origin, pathname } = new URL(url);
    return origin === NAUKRI_URLS.origin && pathname.startsWith(NAUKRI_URLS.searchApiPath);
  } catch {
    return false;
  }
}

/**
 * The JSON of the next 200 reply from the search API, or undefined when none can be read within `timeoutMs`. Call it before
 * the navigation that triggers the reply. The read is bounded as well as the wait: the body of a reply from a page that has
 * gone is never delivered, and must not hold the caller up for good.
 */
export async function readSearchReply(page: Page, timeoutMs: number): Promise<unknown> {
  let timer: NodeJS.Timeout | undefined;
  const limit = new Promise<undefined>((resolve) => {
    timer = setTimeout(() => resolve(undefined), timeoutMs);
  });
  const read = page
    .waitForResponse((r) => isSearchApiUrl(r.url()) && r.status() === 200, { timeout: timeoutMs })
    .then((response) => response.json() as Promise<unknown>);
  try {
    return await Promise.race([read, limit]);
  } catch {
    return undefined;
  } finally {
    clearTimeout(timer);
  }
}

/** "react, redux,, node" gives ["react", "redux", "node"]. Undefined when the reply holds no text or no tags in it. */
function splitTags(value: unknown): string[] | undefined {
  if (typeof value !== 'string') return undefined;
  const tags = value
    .split(',')
    .map((tag) => tag.trim())
    .filter(Boolean);
  return tags.length > 0 ? tags : undefined;
}

export function parseSearchApiResponse(body: unknown): JobRef[] {
  const details = (body as { jobDetails?: unknown } | null)?.jobDetails;
  if (!Array.isArray(details)) return [];
  const jobs: JobRef[] = [];
  for (const raw of details as SearchApiJob[]) {
    const id = raw?.jobId === undefined || raw.jobId === null ? undefined : String(raw.jobId);
    if (!id || !raw.title || !raw.jdURL) continue;
    const url = absoluteJobUrl(raw.jdURL);
    if (!url) continue;
    const placeholder = (type: string) => raw.placeholders?.find((p) => p.type === type)?.label;
    jobs.push({
      portal: 'naukri',
      id,
      title: raw.title,
      company: raw.companyName ?? 'Unknown',
      url,
      location: placeholder('location'),
      experience: placeholder('experience'),
      salary: placeholder('salary'),
      postedAt: isoDate(raw.createdDate),
      applyType: raw.companyApplyJob === true ? 'company_site' : raw.companyApplyJob === false ? 'portal' : undefined,
      logoUrl: httpsUrlOf(raw.logoPath),
      tags: splitTags(raw.tagsAndSkills),
    });
  }
  return jobs;
}

// The callback below runs in the browser. Keep named functions out of it: tsx rewrites them with a helper the page lacks.
export async function parseJobCards(page: Page): Promise<JobRef[]> {
  return page.evaluate(
    (arg) => {
      const { sel, idAttribute, idPattern, base } = arg;
      const out: Array<{
        portal: 'naukri';
        id: string;
        title: string;
        company: string;
        url: string;
        location?: string;
        experience?: string;
        salary?: string;
      }> = [];
      for (const card of Array.from(document.querySelectorAll(sel.jobCard))) {
        const link = card.querySelector<HTMLAnchorElement>(sel.jobCardTitle);
        const href = link?.getAttribute('href') ?? '';
        const id = card.getAttribute(idAttribute) || href.match(new RegExp(idPattern))?.[1];
        if (!link || !id || !href) continue;
        let url: string;
        try {
          url = new URL(href, base).href;
        } catch {
          continue;
        }
        out.push({
          portal: 'naukri',
          id,
          title: link.textContent?.trim() ?? '',
          company: card.querySelector(sel.jobCardCompany)?.textContent?.trim() || 'Unknown',
          url,
          location: card.querySelector(sel.jobCardLocation)?.textContent?.trim() || undefined,
          experience: card.querySelector(sel.jobCardExperience)?.textContent?.trim() || undefined,
          salary: card.querySelector(sel.jobCardSalary)?.textContent?.trim() || undefined,
        });
      }
      return out;
    },
    { sel: SELECTORS, idAttribute: SELECTORS.jobCardIdAttribute, idPattern: TEXT.jobUrlId.source, base: NAUKRI_URLS.home },
  );
}

export async function loadSearchPage(page: Page, url: string, options: SearchOptions = {}): Promise<JobRef[]> {
  // The reply is kept as it came: it holds the login flag as well as the jobs.
  const capture = readSearchReply(page, options.captureTimeoutMs ?? 15000);

  await page.goto(url, { waitUntil: 'domcontentloaded' });
  if (isLoginRedirect(page.url())) throw new SessionLostError();
  if (await isAccessDenied(page)) throw new AccessDeniedError();
  // A captcha page has no results, so it goes to the person now instead of after waits for results that will not come.
  if (await isCaptchaVisible(page)) throw new SessionLostError('captcha');
  const body = await capture;
  // A results page reached while logged out is a lost session, whatever it lists: those jobs cannot be applied to.
  if (readLoginFlag(body) === false) throw new SessionLostError('login');
  const fromApi = body === undefined ? undefined : parseSearchApiResponse(body);
  if (fromApi?.length) {
    options.log?.debug(`naukri: search api returned ${fromApi.length} jobs`);
    return fromApi;
  }

  options.log?.debug(
    fromApi
      ? 'naukri: search api returned nothing usable, reading result cards from the DOM'
      : 'naukri: search api capture missed, reading result cards from the DOM',
  );
  await page
    .locator(SELECTORS.jobCard)
    .first()
    .waitFor({ timeout: options.domWaitMs ?? 10000 })
    .catch(() => {});
  return parseJobCards(page);
}

/** Longest to wait, after a results page failed to load, for the navigation the failure leaves behind. */
const SETTLE_TIMEOUT_MS = 2000;

/**
 * Waits, within SETTLE_TIMEOUT_MS, for the tab's next navigation to land. Chromium commits its error page a moment after a
 * failed load is reported, and a navigation started before that would be cut short by it.
 */
async function nextNavigation(page: Page): Promise<void> {
  await page
    .waitForEvent('framenavigated', { predicate: (frame) => frame === page.mainFrame(), timeout: SETTLE_TIMEOUT_MS })
    .catch(() => {});
}

/**
 * Loads one results page. A lost session or a captcha is handed to `onSessionLost` once, then the same page is loaded
 * again; a second loss, or an error from `onSessionLost`, reaches the caller. A fatal portal error (Naukri refusing the
 * browser, say) reaches the caller at once. Any other failure to load the page is logged and gives undefined, so the search
 * can go on with the next keyword, unless the page itself has been closed.
 */
async function loadWithRecovery(page: Page, loadOnce: () => Promise<JobRef[]>, options: SearchOptions, where: string): Promise<JobRef[] | undefined> {
  const load = async (): Promise<JobRef[] | undefined> => {
    try {
      return await loadOnce();
    } catch (err) {
      if (err instanceof SessionLostError || err instanceof FatalPortalError || page.isClosed()) throw err;
      // Started before the warning, so the error page's commit cannot slip past it.
      const settled = nextNavigation(page);
      options.log?.warn(`naukri: could not load the results for ${where} (${describeFailure(err)}), going on with the rest of the search`);
      await settled;
      return undefined;
    }
  };
  try {
    return await load();
  } catch (err) {
    if (!(err instanceof SessionLostError) || !options.onSessionLost) throw err;
    const problem = err.kind === 'captcha' ? 'a captcha is showing' : 'the session was lost';
    options.log?.warn(`naukri: ${problem} during the search, asking you to deal with it`);
    await options.onSessionLost(err);
    return load();
  }
}

export async function* searchJobs(page: Page, filters: SearchFilters, options: SearchOptions = {}): AsyncGenerator<JobRef> {
  const seen = new Set<string>();
  for (const keyword of filters.keywords) {
    for (let pageNo = 1; pageNo <= filters.maxPages; pageNo += 1) {
      // A person reads a page of results before opening the next one.
      if (pageNo > 1) await pause(SMALL_PAUSE);
      const url = buildSearchUrl(keyword, filters, pageNo);
      options.log?.info(`naukri: searching "${keyword}" page ${pageNo}`);
      const jobs = await loadWithRecovery(page, () => loadSearchPage(page, url, options), options, `"${keyword}" page ${pageNo}`);
      if (jobs === undefined) break;
      if (jobs.length === 0) {
        options.log?.info(`naukri: no results for "${keyword}" on page ${pageNo}`);
        break;
      }
      for (const job of jobs) {
        if (seen.has(job.id)) continue;
        seen.add(job.id);
        yield job;
      }
    }
  }
}

/** How long a recommended-jobs or inbox page gets to send its own list reply; reading its body gets as long again at most. */
const SOURCE_REPLY_MS = 20000;

/** Resolves with what `promise` gives, or with undefined once `ms` have passed, whichever comes first. */
function within<T>(promise: Promise<T>, ms: number): Promise<T | undefined> {
  let timer: NodeJS.Timeout | undefined;
  const limit = new Promise<undefined>((resolve) => {
    timer = setTimeout(() => resolve(undefined), ms);
  });
  return Promise.race([promise, limit]).finally(() => clearTimeout(timer));
}

/**
 * The JSON of the first 200 reply on Naukri's origin whose path passes `matches`, or undefined. Both the wait and the reading of
 * the body are bounded, since the body of a reply from a page that has gone is never delivered. Call it before the navigation.
 */
function readPageReply(page: Page, matches: (pathname: string) => boolean, timeoutMs: number): Promise<unknown> {
  const read = page
    .waitForResponse(
      (response) => {
        try {
          const url = new URL(response.url());
          return url.origin === NAUKRI_URLS.origin && response.status() === 200 && matches(url.pathname);
        } catch {
          return false;
        }
      },
      { timeout: timeoutMs },
    )
    .then((response) => within(response.json() as Promise<unknown>, timeoutMs));
  return read.catch(() => undefined);
}

/** Opens one of Naukri's own pages and resolves with the list reply its scripts fetch, after the session checks a results page gets. */
async function loadOwnPage(page: Page, address: string, matches: (pathname: string) => boolean): Promise<unknown> {
  const reply = readPageReply(page, matches, SOURCE_REPLY_MS);
  await page.goto(address, { waitUntil: 'domcontentloaded' });
  if (isLoginRedirect(page.url())) throw new SessionLostError();
  if (await isAccessDenied(page)) throw new AccessDeniedError();
  if (await isCaptchaVisible(page)) throw new SessionLostError('captcha');
  const body = await reply;
  if (readLoginFlag(body) === false) throw new SessionLostError('login');
  return body;
}

/** Other names a city goes by, so a NAUKRI_LOCATIONS line with either finds the place Naukri names. */
const CITY_ALIASES: Readonly<Record<string, string>> = {
  bangalore: 'bengaluru',
  bengaluru: 'bangalore',
  gurgaon: 'gurugram',
  gurugram: 'gurgaon',
  bombay: 'mumbai',
  mumbai: 'bombay',
  madras: 'chennai',
  chennai: 'madras',
  calcutta: 'kolkata',
  kolkata: 'calcutta',
};

/** The lowest and the highest years of an experience text such as "2-5 Yrs" or "2 - 5 years"; undefined when it holds no range. */
export function experienceRange(text: string | undefined): { min: number; max: number } | undefined {
  const match = /(\d+)\s*(?:-|to)\s*(\d+)/i.exec(text ?? '');
  if (!match) return undefined;
  const min = Number(match[1]);
  const max = Number(match[2]);
  return min <= max ? { min, max } : undefined;
}

/**
 * Whether a recommended or invited job fits the search lines a results page would have applied: its place names one of
 * NAUKRI_LOCATIONS (a city, or `remote` for a job done from home), and its experience range holds NAUKRI_EXPERIENCE_YEARS.
 * A job that names no place, or no range, is kept: nothing says it does not fit. NAUKRI_SALARY_MIN_LPA is the keyword search's
 * alone, since most jobs here show no salary.
 */
export function fitsSearchLines(job: JobRef, filters: Pick<SearchFilters, 'locations' | 'experienceYears'>): boolean {
  const wanted = filters.locations.map((location) => location.trim().toLowerCase()).filter(Boolean);
  if (wanted.length > 0 && job.location) {
    const place = job.location.toLowerCase();
    const remote = /remote|work from home|\bwfh\b/.test(place) || /remote|home/i.test(job.workMode ?? '');
    const named = wanted.some((city) =>
      city === 'remote' ? remote : place.includes(city) || (CITY_ALIASES[city] !== undefined && place.includes(CITY_ALIASES[city])),
    );
    if (!named) return false;
  }
  if (filters.experienceYears !== undefined) {
    const range = experienceRange(job.experienceText ?? job.experience);
    if (range && (filters.experienceYears < range.min || filters.experienceYears > range.max)) return false;
  }
  return true;
}

/**
 * The jobs on the recommended-jobs page, from its own reply (`jobDetails[]`, the search reply's job fields, seen 2026-11-15),
 * kept to NAUKRI_JOB_AGE_DAYS, NAUKRI_LOCATIONS, and NAUKRI_EXPERIENCE_YEARS as a results page would be.
 */
export async function loadRecommendedJobs(page: Page, filters: SearchFilters, options: SearchOptions & { now?: () => Date } = {}): Promise<JobRef[]> {
  const body = await loadOwnPage(page, NAUKRI_URLS.recommendedPage, (path) => path === NAUKRI_URLS.recommendedApiPath);
  if (body === undefined) {
    options.log?.warn('naukri: the recommended-jobs page sent no list this time (Naukri may have changed it), so it is passed over');
    return [];
  }
  const jobs = parseSearchApiResponse(body);
  const oldest = filters.jobAgeDays === undefined ? undefined : (options.now ?? (() => new Date()))().getTime() - filters.jobAgeDays * 24 * 60 * 60 * 1000;
  const kept = jobs.filter((job) => (oldest === undefined || job.postedAt === undefined || Date.parse(job.postedAt) >= oldest) && fitsSearchLines(job, filters));
  if (kept.length < jobs.length) options.log?.info(`naukri: recommended jobs: ${jobs.length - kept.length} of ${jobs.length} left out by your job age, location, or experience lines`);
  return kept;
}

/**
 * The jobs recruiters invited the account to apply to (NVites), from the inbox's own reply, leaving out those already applied
 * to. Each invite names its job by `jobDetails.applyUrlData.jobId`, whose page is the ordinary job page `/job-listings-<id>`
 * (seen 2026-11-15 on 9 invites). Only the job's id, title, place, and skills are taken: the recruiter's or consultancy's name
 * and address are never read into the job, so the company is a placeholder until the job's own page names it (nameInvitedJobs).
 */
export function parseInviteReply(body: unknown): JobRef[] {
  const inbox = (body as { successResponse?: { inbox?: unknown } } | null)?.successResponse?.inbox;
  if (!Array.isArray(inbox)) return [];
  const jobs: JobRef[] = [];
  for (const item of inbox as Array<Record<string, unknown> | null>) {
    if (!item || item.isApplied === true) continue;
    const details = item.jobDetails as Record<string, unknown> | undefined;
    const data = details?.applyUrlData as { jobId?: unknown } | undefined;
    // Naukri's ids are digit strings that can start with 0 (061126502093), so a number would have lost them: only text is taken.
    const id = typeof data?.jobId === 'string' && /^\d{6,20}$/.test(data.jobId) ? data.jobId : undefined;
    const title = typeof details?.jobTitle === 'string' ? details.jobTitle.trim() : '';
    if (!id || !title) continue;
    const when = typeof item.dateTime === 'string' ? Date.parse(item.dateTime) : NaN;
    jobs.push({
      portal: 'naukri',
      id,
      title,
      company: 'Unknown',
      url: `${NAUKRI_URLS.origin}/job-listings-${id}`,
      location: typeof details?.jobLocation === 'string' && details.jobLocation.trim() ? details.jobLocation.trim() : undefined,
      // The day the recruiter sent the invite; the job's own posting day is not in the invite.
      postedAt: Number.isNaN(when) ? undefined : new Date(when).toISOString(),
      tags: splitTags(details?.jobKeySkills),
    });
  }
  return jobs;
}

/**
 * Reads each invited job's own page, as the apply step would, for what the invite leaves out: its company, skills, and the
 * experience it asks. The runner checks the company exclusions, the company limit, and the openings marked applied by hand
 * against the company before it opens a job to apply, so an invite whose company cannot be read is left for a later run.
 */
async function nameInvitedJobs(page: Page, invites: JobRef[], options: SearchOptions): Promise<JobRef[]> {
  const named: JobRef[] = [];
  for (const invite of invites) {
    // Before the listener starts, so the pause is not part of the wait for the page's reply.
    await pause(SMALL_PAUSE);
    const capture = listenForJobReply(page);
    await page.goto(invite.url, { waitUntil: 'domcontentloaded' });
    if (isLoginRedirect(page.url())) throw new SessionLostError();
    if (await isAccessDenied(page)) throw new AccessDeniedError();
    if (await isCaptchaVisible(page)) throw new SessionLostError('captcha');
    const reply = await readJobReply(capture);
    const job = reply === undefined ? invite : enrichJobFromApi(invite, reply);
    if (job.company.trim() === '' || job.company === 'Unknown') {
      options.log?.warn(`naukri: the page of invited job ${invite.id} did not name its company, so it is left for a later run`);
    } else {
      named.push(job);
    }
  }
  return named;
}

/** The invites in the inbox (parseInviteReply), each named from its own page, kept to NAUKRI_LOCATIONS and NAUKRI_EXPERIENCE_YEARS. */
export async function loadInviteJobs(page: Page, filters: SearchFilters, options: SearchOptions = {}): Promise<JobRef[]> {
  const body = await loadOwnPage(page, NAUKRI_URLS.inboxPage, (path) => path.includes(NAUKRI_URLS.inboxApiMarker));
  if (body === undefined) {
    options.log?.warn('naukri: the inbox sent no list of invites this time (Naukri may have changed it), so invites are passed over');
    return [];
  }
  const named = await nameInvitedJobs(page, parseInviteReply(body), options);
  const kept = named.filter((job) => fitsSearchLines(job, filters));
  if (kept.length < named.length) options.log?.info(`naukri: recruiter invites: ${named.length - kept.length} of ${named.length} left out by your location or experience lines`);
  return kept;
}

/** What each source is called in the log. */
const SOURCE_NAMES: Record<NaukriSource, string> = { nvites: 'recruiter invites', recommended: 'recommended jobs', search: 'the keyword search' };

/**
 * The jobs of every source NAUKRI_SOURCES names, in its order: the recruiter invites, the recommended jobs, the keyword search.
 * A job met in an earlier source is not handed over again. A source whose page cannot be read is logged and passed over, so the
 * rest still run; a lost session is put right through `onSessionLost` once, as on a results page.
 */
export async function* searchSources(
  page: Page,
  filters: SearchFilters,
  sources: readonly NaukriSource[],
  options: SearchOptions & { now?: () => Date } = {},
): AsyncGenerator<JobRef> {
  const seen = new Set<string>();
  for (const source of sources) {
    if (source === 'search') {
      for await (const job of searchJobs(page, filters, options)) {
        if (seen.has(job.id)) continue;
        seen.add(job.id);
        yield job;
      }
      continue;
    }
    const loadOnce = source === 'nvites' ? () => loadInviteJobs(page, filters, options) : () => loadRecommendedJobs(page, filters, options);
    const jobs = (await loadWithRecovery(page, loadOnce, options, SOURCE_NAMES[source])) ?? [];
    options.log?.info(`naukri: ${SOURCE_NAMES[source]}: ${jobs.length} job${jobs.length === 1 ? '' : 's'} to consider`);
    for (const job of jobs) {
      if (seen.has(job.id)) continue;
      seen.add(job.id);
      yield job;
    }
  }
}
