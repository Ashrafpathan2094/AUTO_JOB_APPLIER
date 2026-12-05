import type { Page } from 'playwright';
import { describeFailure } from '../../core/failure-text';
import { isRecord } from '../../core/json-fields';
import type { Logger } from '../../core/logger';
import type { JobRef, SearchFilters } from '../../core/types';
import { pause, SMALL_PAUSE } from '../../runner/delays';
import { FatalPortalError } from '../portal';
import { isCheckPage, isLoginPage, SessionLostError } from './page-state';
import { BEHAVIOUR, indeedUrls, JOB_DATA } from './selectors';

export interface SearchOptions {
  /** The Indeed site, such as in.indeed.com. */
  domain: string;
  log?: Logger;
  /**
   * Called when a results page is a sign-in page, says in its job data that the browser is logged out, or shows a check; the
   * error's `kind` says which. It should put that right (ask for a login, or wait for the check to be passed in the page that
   * is still open), after which the same page is loaded once more. A second loss on that page is not recovered, so it reaches
   * the caller.
   */
  onSessionLost?: (error: SessionLostError) => Promise<void>;
  /** How long a results page gets to settle before its job data is read. Defaults to BEHAVIOUR.settleMs. */
  settleMs?: number;
  navigationTimeoutMs?: number;
}

const DEFAULT_NAVIGATION_TIMEOUT_MS = 30000;
/** Results to a page, as the next-page link counts them (seen 2026-11-06: page two starts at 10, and pages hold 15). */
const RESULTS_PER_PAGE = 10;
const MAX_EXCERPT_CHARS = 600;

/** The job ages Indeed's filter offers, in days. */
export const FROMAGE_STEPS = [1, 3, 7, 14] as const;

/** The filter step for a job age: the first step at or above it. Above 14 days there is no step, so every age is searched. */
export function fromageFor(days: number | undefined): number | undefined {
  if (days === undefined || !Number.isFinite(days)) return undefined;
  return FROMAGE_STEPS.find((step) => step >= days);
}

const REMOTE = /^remote$/i;

/**
 * The address of one results page, as the study saw it: `/jobs?q=<keyword>&l=<place>&sort=date`, with Indeed's job-age
 * filter and the start offset of later pages. The place `remote` is sent as `Remote`, which Indeed takes as a location.
 */
export function buildSearchUrl(domain: string, keyword: string, location: string, options: { fromage?: number; start: number }): string {
  const params = new URLSearchParams();
  params.set('q', keyword);
  const place = REMOTE.test(location.trim()) ? 'Remote' : location.trim();
  if (place !== '') params.set('l', place);
  params.set('sort', 'date');
  if (options.fromage !== undefined) params.set('fromage', String(options.fromage));
  if (options.start > 0) params.set('start', String(options.start));
  return `${indeedUrls(domain).origin}/jobs?${params.toString()}`;
}

export interface JobCardsModel {
  /** Whether the browser is logged in, as the page says; absent when the page does not say. */
  loggedIn?: boolean;
  results: unknown[];
}

/** The job data a results page embeds (see JOB_DATA), or undefined when the page holds none in the expected shape. */
export async function readJobCardsModel(page: Page): Promise<JobCardsModel | undefined> {
  // The callback below runs in the browser. Keep named functions out of it: tsx rewrites them with a helper the page lacks.
  const raw = await page
    .evaluate((where) => {
      const root = window as unknown as { mosaic?: { providerData?: Record<string, { metaData?: Record<string, unknown> } | undefined> } };
      return root.mosaic?.providerData?.[where.provider]?.metaData?.[where.model];
    }, { provider: JOB_DATA.provider, model: JOB_DATA.model })
    .catch(() => undefined);
  if (!isRecord(raw) || !Array.isArray(raw.results)) return undefined;
  return { loggedIn: typeof raw.loggedIn === 'boolean' ? raw.loggedIn : undefined, results: raw.results };
}

export interface ParsedResults {
  jobs: JobRef[];
  /** Results the account had already applied to (`appliedOrGreater`), left out before any page is visited. */
  leftOutApplied: number;
  /** Results Indeed marks expired, left out. */
  leftOutExpired: number;
}

function textOf(value: unknown): string | undefined {
  if (typeof value !== 'string') return undefined;
  const text = value.trim();
  return text === '' ? undefined : text;
}

/** Formats a millisecond timestamp as ISO text. Returns undefined unless it is a finite number that makes a valid date. */
function isoDate(ms: unknown): string | undefined {
  if (typeof ms !== 'number' || !Number.isFinite(ms) || ms <= 0) return undefined;
  const date = new Date(ms);
  return Number.isNaN(date.getTime()) ? undefined : date.toISOString();
}

/** The start of a snippet as plain text: tags stripped, a few entities decoded, whitespace collapsed, cut to 600 characters. */
function excerptOf(html: unknown): string | undefined {
  if (typeof html !== 'string') return undefined;
  const text = html
    .replace(/<[^>]+>/g, ' ')
    .replace(/&nbsp;/g, ' ')
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;|&apos;/g, "'")
    .replace(/\s+/g, ' ')
    .trim();
  return text === '' ? undefined : text.slice(0, MAX_EXCERPT_CHARS);
}

/**
 * The jobs in a results page's data. A result is a job when it has a key and a title; its page address is built from the key
 * and nothing else in the result is ever opened (a company-site job's own link is left alone). Which site the application
 * happens on comes from the result's flags: a redirect to a third party, or Indeed Apply off, is the company's site; Indeed
 * Apply on is Indeed itself; neither flag leaves it to the job page.
 */
export function parseResults(model: unknown, domain: string): ParsedResults {
  const parsed: ParsedResults = { jobs: [], leftOutApplied: 0, leftOutExpired: 0 };
  const results = isRecord(model) && Array.isArray(model.results) ? model.results : [];
  const urls = indeedUrls(domain);
  for (const raw of results) {
    if (!isRecord(raw)) continue;
    const id = textOf(raw.jobkey);
    const title = textOf(raw.title) ?? textOf(raw.displayTitle);
    if (id === undefined || title === undefined) continue;
    if (raw.expired === true) {
      parsed.leftOutExpired += 1;
      continue;
    }
    if (raw.appliedOrGreater === true) {
      parsed.leftOutApplied += 1;
      continue;
    }
    const salary = isRecord(raw.salarySnippet) ? textOf(raw.salarySnippet.text) : undefined;
    const applyType =
      raw.redirectToThirdPartySite === true || raw.indeedApplyEnabled === false
        ? 'company_site'
        : raw.indeedApplyEnabled === true
          ? 'portal'
          : undefined;
    const tags = Array.isArray(raw.jobTypes) ? raw.jobTypes.map(textOf).filter((tag): tag is string => tag !== undefined) : [];
    parsed.jobs.push({
      portal: 'indeed',
      id,
      title,
      company: textOf(raw.company) ?? 'Unknown',
      url: urls.viewJob(id),
      location: textOf(raw.formattedLocation),
      salary,
      salaryText: salary,
      postedAt: isoDate(raw.pubDate) ?? isoDate(raw.createDate),
      applyType,
      ...(tags.length > 0 ? { tags } : {}),
      ...(raw.remoteLocation === true ? { workMode: 'Remote' } : {}),
      descriptionExcerpt: excerptOf(raw.snippet),
    });
  }
  return parsed;
}

/**
 * Loads one results page and reads its job data. A sign-in page, a logged-out flag in the data, or a check is a lost
 * session (thrown). No data in the expected shape gives undefined: the page changed, or holds no results.
 */
async function loadResultsPage(page: Page, url: string, options: SearchOptions): Promise<ParsedResults | undefined> {
  await page.goto(url, { waitUntil: 'domcontentloaded', timeout: options.navigationTimeoutMs ?? DEFAULT_NAVIGATION_TIMEOUT_MS });
  await page.waitForTimeout(options.settleMs ?? BEHAVIOUR.settleMs);
  if (await isLoginPage(page)) throw new SessionLostError('login');
  if (await isCheckPage(page)) throw new SessionLostError('check');
  const model = await readJobCardsModel(page);
  if (model === undefined) return undefined;
  // A results page reached while logged out is a lost session, whatever it lists: those jobs cannot be applied to.
  if (model.loggedIn === false) throw new SessionLostError('login');
  return parseResults(model, options.domain);
}

/**
 * Loads one results page. A lost session is handed to `onSessionLost` once, then the same page is loaded again; a second
 * loss, or an error from `onSessionLost`, reaches the caller, and so does a fatal portal error. Any other failure to load the
 * page, and a page with no job data, is logged and gives undefined, so the search can go on with the next keyword and place,
 * unless the page itself has been closed.
 */
async function loadWithRecovery(page: Page, url: string, options: SearchOptions, where: string): Promise<ParsedResults | undefined> {
  const load = async (): Promise<ParsedResults | undefined> => {
    let read: ParsedResults | undefined;
    try {
      read = await loadResultsPage(page, url, options);
    } catch (err) {
      if (err instanceof SessionLostError || err instanceof FatalPortalError || page.isClosed()) throw err;
      options.log?.warn(`indeed: could not load the results for ${where} (${describeFailure(err)}), going on with the next search`);
      return undefined;
    }
    if (read === undefined) options.log?.warn(`indeed: no job data on the results page for ${where}, going on with the next search`);
    return read;
  };
  try {
    return await load();
  } catch (err) {
    if (!(err instanceof SessionLostError) || !options.onSessionLost) throw err;
    const problem = err.kind === 'check' ? 'a check is showing' : 'the session was lost';
    options.log?.warn(`indeed: ${problem} during the search, asking you to deal with it`);
    await options.onSessionLost(err);
    return load();
  }
}

/**
 * Every job the search finds, once each: one search per keyword and place (Indeed searches one place at a time), the pages
 * of each until `maxPages`, a page with no job data, or a page with nothing new (pages overlap by five, so a page of known
 * jobs means the end of the results). Nothing is opened but results pages.
 */
export async function* searchJobs(page: Page, filters: SearchFilters, options: SearchOptions): AsyncGenerator<JobRef> {
  const seen = new Set<string>();
  const fromage = fromageFor(filters.jobAgeDays);
  if (filters.jobAgeDays !== undefined && fromage === undefined) {
    options.log?.debug(`indeed: a job age of ${filters.jobAgeDays} days is past Indeed's 14-day filter, so every age is searched`);
  }
  const places = filters.locations.length > 0 ? filters.locations : [''];
  let leftOutApplied = 0;
  let leftOutExpired = 0;
  for (const keyword of filters.keywords) {
    for (const place of places) {
      for (let pageNo = 1; pageNo <= filters.maxPages; pageNo += 1) {
        if (pageNo > 1) await pause(SMALL_PAUSE);
        const url = buildSearchUrl(options.domain, keyword, place, { fromage, start: (pageNo - 1) * RESULTS_PER_PAGE });
        const where = `"${keyword}" in ${place.trim() === '' ? 'any place' : place.trim()}, page ${pageNo}`;
        options.log?.info(`indeed: searching ${where}`);
        const read = await loadWithRecovery(page, url, options, where);
        if (read === undefined) break;
        leftOutApplied += read.leftOutApplied;
        leftOutExpired += read.leftOutExpired;
        let fresh = 0;
        for (const job of read.jobs) {
          if (seen.has(job.id)) continue;
          seen.add(job.id);
          fresh += 1;
          yield job;
        }
        if (fresh === 0) {
          options.log?.info(`indeed: no new results for ${where}`);
          break;
        }
      }
    }
  }
  if (leftOutApplied + leftOutExpired > 0) {
    options.log?.debug(`indeed: left out ${leftOutApplied} jobs the account had applied to and ${leftOutExpired} expired jobs`);
  }
}
