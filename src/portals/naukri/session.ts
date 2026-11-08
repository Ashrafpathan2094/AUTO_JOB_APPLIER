import { chromium, type BrowserContext, type Page } from 'playwright';
import { BROWSER_CONTEXT_OPTIONS, BROWSER_LAUNCH_OPTIONS, playwrightBuild, STEALTH_PLAYWRIGHT_BUILD } from '../../core/browser';
import { describeFailure } from '../../core/failure-text';
import type { Logger } from '../../core/logger';
import { FatalPortalError } from '../portal';
import { AccessDeniedError, anyVisible, firstVisible, isAccessDenied, isLoginRedirect } from './page-state';
import { readLoginFlag, readSearchReply } from './search';
import { NAUKRI_URLS, SELECTORS } from './selectors';

export interface SessionOptions {
  userDataDir: string;
  headless: boolean;
  /**
   * Whether Playwright keeps its own SIGINT, SIGTERM and SIGHUP handlers, which close the browser at once. Defaults to true.
   * A caller with a Ctrl+C handler of its own (the apply command, through NaukriPortal) passes false, so the first Ctrl+C
   * can finish the job in hand instead of closing the browser underneath it.
   */
  handleSignals?: boolean;
}

const LOGIN_TIMEOUT_MS = 15000;
/** How long the session check waits for the search API's reply to the probe page. */
const PROBE_TIMEOUT_MS = 15000;
/** How long the header gets to settle before its marker is read, when no search reply answered. */
const MARKER_SETTLE_MS = 1500;

/** Set once the installed Playwright build has been checked, so the warning shows once per process. */
let buildChecked = false;

/**
 * Warns, once, when `playwright` is not the rebrowser build package.json names (after a pull without `npm install`, say):
 * the runs still work and keep their switches, but pages can then notice Playwright's DevTools calls.
 */
function warnIfNotStealthBuild(): void {
  if (buildChecked) return;
  buildChecked = true;
  const build = playwrightBuild();
  if (build !== STEALTH_PLAYWRIGHT_BUILD) {
    console.warn(
      `warning: Playwright is installed as "${build}", not "${STEALTH_PLAYWRIGHT_BUILD}", so sites can notice that a program drives the browser. Run npm install in the project folder.`,
    );
  }
}

/**
 * The options for Playwright's persistent context: the browser every launch opens (core/browser), over the saved profile.
 * Its signal handling stays at the defaults unless `handleSignals` is false.
 */
export function naukriLaunchOptions(options: SessionOptions): NonNullable<Parameters<typeof chromium.launchPersistentContext>[1]> {
  return {
    ...BROWSER_LAUNCH_OPTIONS,
    ...BROWSER_CONTEXT_OPTIONS,
    headless: options.headless,
    ...(options.handleSignals === false ? { handleSIGINT: false, handleSIGTERM: false, handleSIGHUP: false } : {}),
  };
}

export async function launchNaukri(options: SessionOptions): Promise<{ context: BrowserContext; page: Page }> {
  warnIfNotStealthBuild();
  const context = await chromium.launchPersistentContext(options.userDataDir, naukriLaunchOptions(options));
  try {
    // Chrome puts its "unsupported command-line flag" bar (for the switch that hides navigator.webdriver, see core/browser)
    // on the tab it starts with, and on no other. So the run works in a tab of its own, and the tabs Chrome started with
    // are closed, which leaves one tab in the window with no bar.
    const startup = context.pages();
    const page = await context.newPage();
    for (const tab of startup) await tab.close().catch(() => undefined);
    return { context, page };
  } catch (error) {
    await context.close().catch(() => undefined);
    throw error;
  }
}

/** Counts visible markers rather than looking at the first one, so a hidden copy (a mobile menu icon, say) cannot hide a session. */
export async function isLoggedIn(page: Page): Promise<boolean> {
  return anyVisible(page.locator(SELECTORS.loggedInMarker));
}

export interface LoginOptions {
  email?: string;
  password?: string;
  waitForEnter: (message: string) => Promise<void>;
  log: Logger;
  /** Overrides the session check (probeSession). Tests use it; production leaves it undefined. */
  probe?: () => Promise<boolean>;
  /** How long the scripted login waits for the logged-in marker after it submits the form. */
  loginTimeoutMs?: number;
}

function errorName(error: unknown): string {
  return error instanceof Error ? error.name : 'unknown error';
}

export interface ProbeOptions {
  /** How long to wait for the search API's reply to the probe page. Defaults to 15 seconds. */
  probeTimeoutMs?: number;
  /** Where to say, at debug level, which source answered. */
  log?: Logger;
}

/**
 * Reports whether the browser is logged in. It opens a cheap public results page and reads the `isLoggedIn` flag in the
 * search API's reply, which Naukri fills in from the session itself, so how the page looks cannot change the answer. Only
 * when no reply with that flag arrives does it fall back to the header marker. Throws AccessDeniedError when Naukri refuses
 * the browser.
 */
export async function probeSession(page: Page, options: ProbeOptions = {}): Promise<boolean> {
  // A search call still in flight from the page that is open now could answer the wait below, and the body of a reply from
  // a page that has gone is never delivered. A blank page first leaves no such call behind.
  await page.goto('about:blank');
  // Started before the navigation, so the reply to the probe page's own call cannot slip past it.
  const reply = readSearchReply(page, options.probeTimeoutMs ?? PROBE_TIMEOUT_MS);
  await page.goto(NAUKRI_URLS.sessionProbe, { waitUntil: 'domcontentloaded' });
  if (await isAccessDenied(page)) throw new AccessDeniedError();
  // A redirect to the login page answers the question, and no search reply will follow it.
  if (isLoginRedirect(page.url())) return false;

  const flag = readLoginFlag(await reply);
  if (flag !== undefined) {
    options.log?.debug(`naukri: the search reply says the browser is ${flag ? 'logged in' : 'logged out'}`);
    return flag;
  }
  await page.waitForTimeout(MARKER_SETTLE_MS);
  const marker = await isLoggedIn(page);
  options.log?.debug(`naukri: no search reply to read, the header marker says the browser is ${marker ? 'logged in' : 'logged out'}`);
  return marker;
}

/**
 * A check that fails (a navigation error, say) counts as "not logged in". A closed page, or a fatal portal error such as
 * Naukri refusing the browser, is not a missing session: no login would fix it, so it is rethrown.
 */
async function safeProbe(page: Page, probe: () => Promise<boolean>, log: Logger): Promise<boolean> {
  try {
    return await probe();
  } catch (error) {
    if (page.isClosed() || error instanceof FatalPortalError) throw error;
    // Only the first line: a Playwright message can carry a multi-line call log.
    log.warn(`naukri: could not check the session (${errorName(error)}: ${describeFailure(error)}), asking you instead`);
    return false;
  }
}

/**
 * Fills and submits the login form once, then waits on the page it lands on for the logged-in marker. It never
 * navigates after submitting, so an OTP or captcha page stays in front of the user.
 */
async function tryLoginForm(
  page: Page,
  email: string,
  password: string,
  log: Logger,
  timeoutMs: number,
): Promise<boolean> {
  let step = 'open login page';
  try {
    await page.goto(NAUKRI_URLS.login, { waitUntil: 'domcontentloaded' });
    // Each field, the button, and the marker are the first visible match, so a hidden twin cannot take their place.
    step = 'fill email';
    await firstVisible(page.locator(SELECTORS.loginEmail)).fill(email);
    step = 'fill password';
    await firstVisible(page.locator(SELECTORS.loginPassword)).fill(password);
    step = 'submit';
    await firstVisible(page.locator(SELECTORS.loginSubmit)).click();
    step = 'wait for login';
    await firstVisible(page.locator(SELECTORS.loggedInMarker)).waitFor({ state: 'visible', timeout: timeoutMs });
    return true;
  } catch (error) {
    // Playwright's messages can echo the values passed to fill(), so only the step and the error name are logged.
    log.warn(`naukri: scripted login stopped at "${step}" (${errorName(error)}), handing over to you`);
    return false;
  }
}

/** Puts the window on the home page, where the Login link is. A navigation that fails is ignored: the person can still go there. */
async function showHomePage(page: Page): Promise<void> {
  try {
    await page.goto(NAUKRI_URLS.home, { waitUntil: 'domcontentloaded' });
  } catch (error) {
    if (page.isClosed()) throw error;
  }
}

export async function ensureLoggedIn(page: Page, options: LoginOptions): Promise<void> {
  const probe = options.probe ?? (() => probeSession(page, { log: options.log }));
  if (await safeProbe(page, probe, options.log)) return;

  let formTried = false;
  if (options.email && options.password) {
    options.log.info('naukri: no session, trying the login form once');
    const timeoutMs = options.loginTimeoutMs ?? LOGIN_TIMEOUT_MS;
    if (await tryLoginForm(page, options.email, options.password, options.log, timeoutMs)) return;
    formTried = true;
  }

  // The session check leaves the window on a results page, so before the first prompt it is moved to the home page, which
  // has the Login link. Not after the login form was tried: the page that stopped it (an OTP step, say) is where to go on.
  if (!formTried) await showHomePage(page);

  for (;;) {
    await options.waitForEnter('Log in to Naukri in the browser window.');
    if (await safeProbe(page, probe, options.log)) return;
    options.log.warn('naukri: still not logged in');
  }
}
