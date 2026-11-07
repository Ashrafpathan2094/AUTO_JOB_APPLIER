import type { Page } from 'playwright';
import { describeFailure } from '../../core/failure-text';
import type { Logger } from '../../core/logger';
import { RepeatedCheckError, SessionLostError } from '../indeed/page-state';
import type { CheckOptions } from '../indeed/session';
import { launchNaukri } from '../naukri/session';
import { FatalPortalError } from '../portal';
import { entriesOf, readApollo, refId } from './apollo';
import { BEHAVIOUR, SELECTORS, TEXT, WELLFOUND_URLS } from './selectors';

/** The same browser as the other sites', opened the same way; the saved profile folder is what tells them apart. */
export const launchWellfound = launchNaukri;

export const CHECK_MESSAGE = 'Wellfound is showing a check. Pass it in the browser window.';
export const LOGIN_MESSAGE = 'Log in to Wellfound in the browser window.';

/**
 * True when the jobs feed's own data names a signed-in person: a `User` entry, or `ROOT_QUERY.currentUser` pointing at one (seen
 * 2026-11-06 and 2026-11-07 while logged in). How the page looks cannot change this, so no marker in the markup is read.
 */
export async function probeSession(page: Page, options: { log?: Logger } = {}): Promise<boolean> {
  await page.goto(WELLFOUND_URLS.jobs, { waitUntil: 'domcontentloaded' });
  await page.waitForTimeout(BEHAVIOUR.settleMs);
  if (await isCheckPage(page)) throw new SessionLostError('check', { site: 'wellfound' });
  const data = await readApollo(page);
  const root = data.ROOT_QUERY;
  const signedIn = entriesOf(data, 'User').length > 0 || (root !== undefined && refId(root.currentUser) !== undefined);
  options.log?.debug(`wellfound: the jobs page's data says the browser is ${signedIn ? 'logged in' : 'logged out'}`);
  return signedIn;
}

/** True when the page is a check a person has to pass: its title, its path, or a visible Turnstile box. A page that cannot be read is not one. */
export async function isCheckPage(page: Page): Promise<boolean> {
  let path = '';
  try {
    path = new URL(page.url()).pathname;
  } catch {
    path = '';
  }
  if (TEXT.checkPath.test(path)) return true;
  if (TEXT.checkTitle.test(await page.title().catch(() => ''))) return true;
  return (await page.locator(SELECTORS.turnstile).filter({ visible: true }).count().catch(() => 0)) > 0;
}

/**
 * A check in front of the owner is left to them: the run pauses until they say it is passed. A second check in the same run
 * is fatal; a check still showing after the owner's go-ahead is a lost session of kind `check`. Nothing here solves, hides,
 * or works around a check.
 */
export async function passCheck(page: Page, options: CheckOptions): Promise<void> {
  if (!(await isCheckPage(page))) return;
  options.checks.seen += 1;
  if (options.checks.seen > 1) throw new RepeatedCheckError('Wellfound');
  options.log?.warn('wellfound: a check is showing, asking you to pass it');
  await options.waitForEnter(CHECK_MESSAGE);
  await page.waitForTimeout(BEHAVIOUR.settleMs);
  if (await isCheckPage(page)) throw new SessionLostError('check', { site: 'wellfound' });
}

export interface WellfoundLoginOptions extends CheckOptions {
  log: Logger;
  /** Overrides the session check (probeSession). Checks use it; the tool leaves it undefined. */
  probe?: () => Promise<boolean>;
}

/**
 * A check during the probe is handed to the owner once, then the probe runs again. Any other failure counts as "not logged
 * in". A closed page, a fatal error, or a check still there after the owner's go-ahead is rethrown.
 */
async function safeProbe(page: Page, probe: () => Promise<boolean>, options: WellfoundLoginOptions): Promise<boolean> {
  try {
    return await probe();
  } catch (error) {
    if (page.isClosed() || error instanceof FatalPortalError) throw error;
    if (error instanceof SessionLostError && error.kind === 'check') {
      await passCheck(page, options);
      return probe();
    }
    options.log.warn(`wellfound: could not check the session (${describeFailure(error)}), asking you instead`);
    return false;
  }
}

/** Whether the browser is logged in to Wellfound, handing a check to the owner once. */
export async function checkSession(page: Page, options: WellfoundLoginOptions): Promise<boolean> {
  return safeProbe(page, options.probe ?? (() => probeSession(page, { log: options.log })), options);
}

/**
 * Makes sure the browser is logged in to Wellfound. There is no scripted login: the owner signs in by hand in the window and
 * presses Enter, as many times as it takes. With no terminal to answer, the prompt fails and so does the run.
 */
export async function ensureLoggedIn(page: Page, options: WellfoundLoginOptions): Promise<void> {
  const probe = options.probe ?? (() => probeSession(page, { log: options.log }));
  if (await safeProbe(page, probe, options)) return;
  for (;;) {
    await options.waitForEnter(LOGIN_MESSAGE);
    if (await safeProbe(page, probe, options)) return;
    options.log.warn('wellfound: still not logged in');
  }
}
