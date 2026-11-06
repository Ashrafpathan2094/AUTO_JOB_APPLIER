import type { Page } from 'playwright';
import { describeFailure } from '../../core/failure-text';
import type { Logger } from '../../core/logger';
import { launchNaukri } from '../naukri/session';
import { FatalPortalError } from '../portal';
import { anyVisible, isCheckPage, isLoginPage, RepeatedCheckError, SessionLostError } from './page-state';
import { BEHAVIOUR, indeedUrls, JOB_DATA, SELECTORS } from './selectors';

/** The same browser as Naukri's, opened the same way; the saved profile folder is what tells the two sites apart. */
export const launchIndeed = launchNaukri;

/** How long the results page gets to embed its job data before the header is read instead. */
const FLAG_WAIT_MS = 5000;
const FLAG_POLL_MS = 250;
/** How long the header gets to settle before its markers are read, when the job data gave no answer. */
const MARKER_SETTLE_MS = 1500;

function errorName(error: unknown): string {
  return error instanceof Error ? error.name : 'unknown error';
}

/**
 * The `loggedIn` flag of the results page's embedded job data (seen 2026-11-06, false while logged out), or undefined when
 * the page holds none. Indeed fills it in from the session itself, so how the page looks cannot change it.
 */
export async function readLoggedInFlag(page: Page): Promise<boolean | undefined> {
  // The callback below runs in the browser. Keep named functions out of it: tsx rewrites them with a helper the page lacks.
  return page
    .evaluate(
      (where) => {
        const root = window as unknown as { mosaic?: { providerData?: Record<string, { metaData?: Record<string, unknown> } | undefined> } };
        const model = root.mosaic?.providerData?.[where.provider]?.metaData?.[where.model] as { loggedIn?: unknown } | undefined;
        const flag = model?.loggedIn;
        return typeof flag === 'boolean' ? flag : undefined;
      },
      { provider: JOB_DATA.provider, model: JOB_DATA.model },
    )
    .catch(() => undefined);
}

export interface ProbeOptions {
  /** The Indeed site, such as in.indeed.com. */
  domain: string;
  /** Where to say, at debug level, which source answered. */
  log?: Logger;
}

/**
 * Reports whether the browser is logged in. It opens a cheap public results page and reads the `loggedIn` flag in its
 * embedded job data; only when the page holds none does it fall back to the header (no Sign in link, and an account menu).
 * A sign-in page answers no. A check page is thrown as a SessionLostError of kind `check` for the caller to hand to the owner.
 */
export async function probeSession(page: Page, options: ProbeOptions): Promise<boolean> {
  const urls = indeedUrls(options.domain);
  // A blank page first, so nothing of the page that is open now is read as the probe's answer.
  await page.goto('about:blank');
  await page.goto(urls.sessionProbe, { waitUntil: 'domcontentloaded' });
  if (await isCheckPage(page)) throw new SessionLostError('check');
  if (await isLoginPage(page)) return false;

  const deadline = Date.now() + FLAG_WAIT_MS;
  for (;;) {
    const flag = await readLoggedInFlag(page);
    if (flag !== undefined) {
      options.log?.debug(`indeed: the results page's job data says the browser is ${flag ? 'logged in' : 'logged out'}`);
      return flag;
    }
    if (Date.now() >= deadline) break;
    await page.waitForTimeout(FLAG_POLL_MS);
  }
  await page.waitForTimeout(MARKER_SETTLE_MS);
  const signIn = await anyVisible(page.locator(SELECTORS.signInLink));
  const account = await anyVisible(page.locator(SELECTORS.accountMenu));
  const marker = !signIn && account;
  options.log?.debug(`indeed: no job data to read, the header says the browser is ${marker ? 'logged in' : 'logged out'}`);
  return marker;
}

/** How many checks Indeed has shown in this run. A second one ends the run (spec section 7.1). */
export interface CheckCounter {
  seen: number;
}

export interface CheckOptions {
  waitForEnter: (message: string) => Promise<void>;
  log?: Logger;
  checks: CheckCounter;
}

export const CHECK_MESSAGE = 'Indeed is showing a check. Pass it in the browser window.';

/**
 * A check in front of the owner is left to them: the run pauses until they say it is passed. A second check in the same
 * run is fatal (RepeatedCheckError); a check still showing after the owner's go-ahead is a lost session of kind `check`.
 * Nothing here solves, hides, or works around a check.
 */
export async function passCheck(page: Page, options: CheckOptions): Promise<void> {
  if (!(await isCheckPage(page))) return;
  options.checks.seen += 1;
  if (options.checks.seen > 1) throw new RepeatedCheckError();
  options.log?.warn('indeed: a check is showing, asking you to pass it');
  await options.waitForEnter(CHECK_MESSAGE);
  await page.waitForTimeout(BEHAVIOUR.settleMs);
  if (await isCheckPage(page)) throw new SessionLostError('check');
}

export interface LoginOptions extends CheckOptions {
  domain: string;
  log: Logger;
  /** Overrides the session check (probeSession). Tests use it; production leaves it undefined. */
  probe?: () => Promise<boolean>;
}

/**
 * A check during the probe is handed to the owner once, then the probe runs again. Any other failure (a navigation error,
 * say) counts as "not logged in". A closed page, or a fatal portal error, is not a missing session: no login would fix it,
 * so it is rethrown, and so is a check that is still there after the owner's go-ahead.
 */
async function safeProbe(page: Page, probe: () => Promise<boolean>, options: LoginOptions): Promise<boolean> {
  try {
    return await probe();
  } catch (error) {
    if (page.isClosed() || error instanceof FatalPortalError) throw error;
    if (error instanceof SessionLostError && error.kind === 'check') {
      await passCheck(page, options);
      return probe();
    }
    // Only the first line: a Playwright message can carry a multi-line call log.
    options.log.warn(`indeed: could not check the session (${errorName(error)}: ${describeFailure(error)}), asking you instead`);
    return false;
  }
}

/**
 * Reports whether the browser is logged in, handing a check to the owner once; a check that cannot be read as passed, and
 * a fatal error, are thrown, and any other failure counts as logged out.
 */
export async function checkSession(page: Page, options: LoginOptions): Promise<boolean> {
  const probe = options.probe ?? (() => probeSession(page, { domain: options.domain, log: options.log }));
  return safeProbe(page, probe, options);
}

/** Puts the window on the home page, where the Sign in link is. A navigation that fails is ignored: the person can still go there. */
async function showHomePage(page: Page, home: string): Promise<void> {
  try {
    await page.goto(home, { waitUntil: 'domcontentloaded' });
  } catch (error) {
    if (page.isClosed()) throw error;
  }
}

/**
 * Makes sure the browser is logged in to Indeed. There is no scripted login: the owner signs in by hand (email code,
 * password, or Google) in the window and presses Enter, as many times as it takes (spec section 7.1).
 */
export async function ensureLoggedIn(page: Page, options: LoginOptions): Promise<void> {
  const probe = options.probe ?? (() => probeSession(page, { domain: options.domain, log: options.log }));
  if (await safeProbe(page, probe, options)) return;
  await showHomePage(page, indeedUrls(options.domain).home);
  for (;;) {
    await options.waitForEnter('Log in to Indeed in the browser window.');
    if (await safeProbe(page, probe, options)) return;
    options.log.warn('indeed: still not logged in');
  }
}
