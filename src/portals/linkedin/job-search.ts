import type { Page } from 'playwright';
import { describeFailure } from '../../core/failure-text';
import type { Logger } from '../../core/logger';
import { withNameHelper } from '../../core/page-callback';
import type { JobRef, SearchFilters } from '../../core/types';
import type { LinkedInPlace } from '../../config/env';
import { pause, SMALL_PAUSE } from '../../runner/delays';
import { SessionLostError } from '../indeed/page-state';
import { FatalPortalError } from '../portal';
import { isCheckPage } from './session';
import { isLinkedInLoginUrl, LINKEDIN_JOB_SEARCH_URL, LINKEDIN_JOB_TEXT, LINKEDIN_JOBS, linkedInJobUrl } from './selectors';

/** Cards LinkedIn shows on one results page: the `start` of page n is 25 times n. */
export const CARDS_PER_PAGE = 25;
const NAVIGATION_TIMEOUT_MS = 30_000;
/** How long a results page gets to show its first card, or say there is none. */
const RESULTS_WAIT_MS = 15_000;

/**
 * The address of one results page. Only the words, the place's number, the Easy Apply filter, the job age, and the page are put
 * in it: LinkedIn keeps nothing else (facts file, section 1). The job age is given in days and sent as seconds (`f_TPR=r<seconds>`).
 * `pageIndex` counts from 0.
 */
export function buildJobSearchUrl(input: { keyword: string; geoId?: string; jobAgeDays?: number; pageIndex: number }): string {
  const url = new URL(LINKEDIN_JOB_SEARCH_URL);
  url.searchParams.set('keywords', input.keyword);
  if (input.geoId !== undefined && input.geoId !== '') url.searchParams.set('geoId', input.geoId);
  url.searchParams.set('f_AL', 'true');
  if (input.jobAgeDays !== undefined && input.jobAgeDays > 0) url.searchParams.set('f_TPR', `r${Math.round(input.jobAgeDays * 86_400)}`);
  if (input.pageIndex > 0) url.searchParams.set('start', String(input.pageIndex * CARDS_PER_PAGE));
  return url.toString();
}

/** One card as the page gave it: its component key and its paragraphs in order (the title's clean, aria-hidden text first). */
export interface RawCard {
  key: string;
  lines: string[];
}

/** What a card came to: a job to apply to, a job the account already applied to, or one whose id cannot be trusted. */
export type CardRead = { kind: 'job'; job: JobRef } | { kind: 'applied'; id: string } | { kind: 'untrusted' };

/** The place and the work mode of a card's place line: `Mumbai (On-site)` gives both, `Bengaluru` only the place. */
export function splitPlace(line: string): { location: string; workMode?: string } {
  const match = /^(.*?)\s*\(([^()]*)\)\s*$/.exec(line.trim());
  if (!match) return { location: line.trim() };
  const workMode = match[2].trim();
  return { location: match[1].trim(), ...(workMode === '' ? {} : { workMode }) };
}

/** True for a line that looks like a salary: an amount with a currency, and a period (`2.5M INR/yr - 3M INR/yr`). */
export function isSalaryLine(line: string): boolean {
  const amount = /\d[\d.,]*\s*[KMBL]?\s*(?:INR|USD|EUR|GBP|AED|SGD|CAD|AUD|[$₹€£])|[$₹€£]\s*\d/i.test(line);
  return amount && /\/\s*(?:yr|year|mo|month|wk|week|hr|hour)\b|per (?:year|month|week|hour|annum)/i.test(line);
}

/**
 * Reads one card's lines into a job. The id is the digits at the end of the component key; a card whose id is not all digits is
 * `untrusted` and never opened, since the id goes into an address. A line that reads `Applied` leaves the card out. The title
 * line is read as the card gave it (its clean, aria-hidden text), with " (Verified job)" cut off whichever span it came from.
 */
export function readCard(card: RawCard): CardRead {
  const id = card.key.startsWith(LINKEDIN_JOBS.results.cardKeyPrefix) ? card.key.slice(LINKEDIN_JOBS.results.cardKeyPrefix.length) : '';
  if (!/^\d+$/.test(id)) return { kind: 'untrusted' };
  const lines = card.lines.map((line) => line.trim()).filter((line) => line !== '' && line !== '·');
  if (lines.some((line) => LINKEDIN_JOB_TEXT.cardApplied.test(line))) return { kind: 'applied', id };
  const title = (lines[0] ?? '').replace(LINKEDIN_JOB_TEXT.verifiedSuffix, '').trim();
  const company = lines[1] ?? '';
  const place = splitPlace(lines[2] ?? '');
  const salaryText = lines.slice(3).find(isSalaryLine);
  return {
    kind: 'job',
    job: {
      portal: 'linkedin',
      id,
      title,
      company,
      ...(place.location === '' ? {} : { location: place.location }),
      ...(place.workMode === undefined ? {} : { workMode: place.workMode }),
      ...(salaryText === undefined ? {} : { salaryText }),
      applyType: 'portal',
      url: linkedInJobUrl(id),
    },
  };
}

/**
 * Every card of the page that is open, as raw lines. All 25 cards of a page are in the document at once, so nothing is
 * scrolled. The title paragraph holds two spans, the second `aria-hidden` one being the clean title; the other paragraphs are
 * read whole. The read never throws: a page it cannot read gives no cards.
 */
export async function readResultCards(page: Page): Promise<RawCard[]> {
  // The callback below runs in the browser. withNameHelper gives it the `__name` helper tsx's compile step expects.
  return page
    .evaluate(
      withNameHelper((selector: string) => {
        const clean = (text: string | null): string => (text ?? '').replace(/\s+/g, ' ').trim();
        return Array.from(document.querySelectorAll(selector)).map((card) => ({
          key: card.getAttribute('componentkey') ?? '',
          lines: Array.from(card.querySelectorAll('p')).map((paragraph) => clean((paragraph.querySelector('span[aria-hidden="true"]') ?? paragraph).textContent)),
        }));
      }),
      LINKEDIN_JOBS.results.card,
    )
    .catch(() => [] as RawCard[]);
}

/** The place LinkedIn says the search is in force for (its "Location ..." control's label), or undefined when none shows. */
export async function readPlaceInForce(page: Page): Promise<string | undefined> {
  const label = await page
    .locator(LINKEDIN_JOBS.results.place)
    .first()
    .getAttribute('aria-label', { timeout: 2_000 })
    .catch(() => null);
  return label === null ? undefined : label.replace(/^Location\s+/i, '').trim();
}

export interface JobSearchOptions {
  /** The places to search, each with LinkedIn's number for it; none gives one search per keyword with no place. */
  places: readonly LinkedInPlace[];
  log?: Logger;
  /**
   * Called when a results page is a login page or shows a check; the error's `kind` says which. It should put that right (ask for a
   * login, or hand the check to the person), after which the same page is loaded once more. A second loss on that page ends the
   * search with a warning instead of an error, so the run goes on with what it has.
   */
  onSessionLost: (error: SessionLostError) => Promise<void>;
  /** Counts the cards left out because their id cannot be trusted; read at the end of the run as `leftOutUntrusted`. */
  counters: { leftOutUntrusted: number };
}

/**
 * Loads one results page and waits for its first card, or for LinkedIn's "no results" state (up to RESULTS_WAIT_MS). A login
 * address or a check after the load is a lost session (thrown).
 */
async function loadResultsPage(page: Page, url: string): Promise<void> {
  await page.goto(url, { waitUntil: 'domcontentloaded', timeout: NAVIGATION_TIMEOUT_MS });
  if (isLinkedInLoginUrl(page.url())) throw new SessionLostError('login', { site: 'linkedin' });
  if (await isCheckPage(page)) throw new SessionLostError('check', { site: 'linkedin' });
  await page
    .locator(LINKEDIN_JOBS.results.card)
    .or(page.getByText(LINKEDIN_JOB_TEXT.noResults))
    .first()
    .waitFor({ state: 'visible', timeout: RESULTS_WAIT_MS })
    .catch(() => undefined);
}

/**
 * Loads one results page. A lost session is handed to `onSessionLost` once, then, after the short pause every page load waits for,
 * the same page is loaded again. Returns false when the session is lost again (or could not be put right): the search ends there.
 * Any other failure, and a fatal portal error, is thrown.
 */
async function loadWithRecovery(page: Page, url: string, options: JobSearchOptions): Promise<boolean> {
  try {
    await loadResultsPage(page, url);
    return true;
  } catch (err) {
    if (!(err instanceof SessionLostError)) throw err;
    options.log?.warn(`linkedin: ${err.kind === 'check' ? 'a check is showing' : 'the session was lost'} during the search, asking you to deal with it`);
    try {
      await options.onSessionLost(err);
      await pause(SMALL_PAUSE);
      await loadResultsPage(page, url);
      return true;
    } catch (again) {
      if (!(again instanceof SessionLostError)) throw again;
      options.log?.warn('linkedin: the session was lost again during the search, ending the search with the jobs found so far');
      return false;
    }
  }
}

/**
 * Every Easy Apply job the search finds, once each: one search per keyword and place, the pages of each until `maxPages` or a page
 * with no cards. Each results page is opened by its address after the short pause (never the first of the run), nothing else is
 * opened, and no filter control is pressed. A card that says Applied is left out; a card with an id that is not all digits is
 * dropped and counted.
 */
export async function* searchLinkedInJobs(page: Page, filters: SearchFilters, options: JobSearchOptions): AsyncGenerator<JobRef> {
  const seen = new Set<string>();
  const places: ReadonlyArray<LinkedInPlace | undefined> = options.places.length > 0 ? options.places : [undefined];
  let loads = 0;
  let leftOutApplied = 0;
  for (const keyword of filters.keywords) {
    for (const place of places) {
      const where = `"${keyword}" in ${place?.name ?? 'the account\'s own place'}`;
      for (let pageIndex = 0; pageIndex < filters.maxPages; pageIndex += 1) {
        const url = buildJobSearchUrl({ keyword, geoId: place?.geoId, jobAgeDays: filters.jobAgeDays, pageIndex });
        // Every load after the run's first waits first, as every press, fill, and scroll does.
        if (loads > 0) await pause(SMALL_PAUSE);
        loads += 1;
        options.log?.info(`linkedin: searching ${where}, page ${pageIndex + 1}`);
        try {
          if (!(await loadWithRecovery(page, url, options))) return;
        } catch (err) {
          if (err instanceof FatalPortalError || page.isClosed()) throw err;
          options.log?.warn(`linkedin: could not load the results for ${where} (${describeFailure(err)}), going on with the next search`);
          break;
        }
        if (pageIndex === 0) {
          const inForce = await readPlaceInForce(page);
          if (inForce !== undefined) options.log?.info(`linkedin: LinkedIn searches ${where} in: ${inForce}`);
        }
        const cards = await readResultCards(page);
        options.log?.debug(`linkedin: ${cards.length} cards on page ${pageIndex + 1} of ${where}`);
        if (cards.length === 0) break;
        for (const card of cards) {
          const read = readCard(card);
          if (read.kind === 'untrusted') {
            options.counters.leftOutUntrusted += 1;
            options.log?.debug('linkedin: left out a card whose id is not all digits');
            continue;
          }
          if (read.kind === 'applied') {
            leftOutApplied += 1;
            continue;
          }
          if (seen.has(read.job.id)) continue;
          seen.add(read.job.id);
          yield read.job;
        }
      }
    }
  }
  if (leftOutApplied > 0) options.log?.debug(`linkedin: left out ${leftOutApplied} jobs the account had applied to`);
}
