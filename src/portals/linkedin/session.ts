import type { Page } from 'playwright';
import type { Logger } from '../../core/logger';
import { RepeatedCheckError, SessionLostError } from '../indeed/page-state';
import type { CheckCounter } from '../indeed/session';
import { launchNaukri } from '../naukri/session';
import { CHECK_TITLE, isLinkedInLoginUrl, LINKEDIN_SELECTORS, LINKEDIN_URLS } from './selectors';

/** The same browser as the other sites', opened the same way; the saved profile folder is what tells them apart. */
export const launchLinkedIn = launchNaukri;

export const LOGIN_MESSAGE = 'Log in to LinkedIn in the browser window.';
export const CHECK_MESSAGE = 'LinkedIn is showing a check. Pass it in the browser window.';

const PROBE_WAIT_MS = 15_000;
const LOGIN_TRIES = 3;

/** True when the top bar of a logged-in page is showing and the address is not a login one. */
export async function isLoggedIn(page: Page): Promise<boolean> {
  if (isLinkedInLoginUrl(page.url())) return false;
  return page.locator(LINKEDIN_SELECTORS.loggedInMarker).first().isVisible().catch(() => false);
}

/** True when the page is a check a person has to pass: a `/checkpoint/` address, or a title that asks for one. */
export async function isCheckPage(page: Page): Promise<boolean> {
  let path = '';
  try {
    path = new URL(page.url()).pathname;
  } catch {
    path = '';
  }
  if (path.includes('/checkpoint/')) return true;
  // A search results page is never a check, whatever its title says: the title carries the owner's search words.
  if (path.startsWith('/search/')) return false;
  // A jobs page is never one either: its title is the job's own, and "Verification Engineer" is a job title.
  if (path.startsWith('/jobs/')) return false;
  return CHECK_TITLE.test(await page.title().catch(() => ''));
}

/** Opens the feed and answers whether the browser is logged in. A login or check page is answered at once, without the wait. */
export async function probeSession(page: Page, options: { log?: Logger } = {}): Promise<boolean> {
  await page.goto(LINKEDIN_URLS.home, { waitUntil: 'domcontentloaded' });
  if (!isLinkedInLoginUrl(page.url()) && !(await isCheckPage(page))) {
    await page.locator(LINKEDIN_SELECTORS.loggedInMarker).first().waitFor({ state: 'visible', timeout: PROBE_WAIT_MS }).catch(() => undefined);
  }
  const signedIn = await isLoggedIn(page);
  options.log?.debug(`linkedin: the feed says the browser is ${signedIn ? 'logged in' : 'logged out'}`);
  return signedIn;
}

export interface LinkedInLoginOptions {
  waitForEnter: (message: string) => Promise<void>;
  log: Logger;
  /** Overrides the session check (probeSession). Checks use it; the tool leaves it undefined. */
  probe?: () => Promise<boolean>;
}

/**
 * Makes sure the browser is logged in to LinkedIn. There is no scripted login: the owner signs in by hand in the window, and
 * passes any check it shows, then presses Enter. After three tries that still show no login the run stops.
 */
export async function ensureLoggedIn(page: Page, options: LinkedInLoginOptions): Promise<void> {
  const probe = options.probe ?? (() => probeSession(page, { log: options.log }));
  if (await probe()) return;
  for (let attempt = 1; attempt <= LOGIN_TRIES; attempt += 1) {
    const message = (await isCheckPage(page)) ? CHECK_MESSAGE : LOGIN_MESSAGE;
    if (message === CHECK_MESSAGE) options.log.warn('linkedin: a check is showing, asking you to pass it');
    await options.waitForEnter(message);
    if (await probe()) return;
    options.log.warn('linkedin: still not logged in');
  }
  throw new Error('LinkedIn login was not completed');
}

/** How long a page gets to settle after the person says a check is passed, before it is looked at again. */
const AFTER_CHECK_SETTLE_MS = 1500;

export interface LinkedInCheckOptions {
  waitForEnter: (message: string) => Promise<void>;
  log?: Logger;
  /** How many checks LinkedIn has shown in this run: a second one ends the run. */
  checks: CheckCounter;
}

/**
 * A check in front of the owner is left to them: the run pauses until they say it is passed. A second check in the same run is
 * fatal (RepeatedCheckError); a check still showing after the owner's go-ahead is a lost session of kind `check`. Nothing here
 * solves, hides, or works around a check. Does nothing when the page is no check.
 */
export async function passCheck(page: Page, options: LinkedInCheckOptions): Promise<void> {
  if (!(await isCheckPage(page))) return;
  options.checks.seen += 1;
  if (options.checks.seen > 1) throw new RepeatedCheckError('LinkedIn');
  await waitOutCheck(page, options);
}

/**
 * Waits for the owner to pass the check that is showing, without counting it: the check was counted when it was first met, and
 * the same one still showing after the owner's go-ahead is a lost session of kind `check`, which the caller hands back here once
 * more. A second, later check is counted by `passCheck` and ends the run.
 */
export async function waitOutCheck(page: Page, options: Pick<LinkedInCheckOptions, 'waitForEnter' | 'log'>): Promise<void> {
  options.log?.warn('linkedin: a check is showing, asking you to pass it');
  await options.waitForEnter(CHECK_MESSAGE);
  await page.waitForTimeout(AFTER_CHECK_SETTLE_MS);
  if (await isCheckPage(page)) throw new SessionLostError('check', { site: 'linkedin' });
}
