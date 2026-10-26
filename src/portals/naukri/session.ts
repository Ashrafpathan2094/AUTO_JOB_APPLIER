import { chromium, type BrowserContext, type Page } from 'playwright';
import { describeFailure } from '../../core/failure-text';
import type { Logger } from '../../core/logger';
import { FatalPortalError } from '../portal';
import { AccessDeniedError, anyVisible, firstVisible, isAccessDenied } from './page-state';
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

/** The options for Playwright's persistent context. Its signal handling stays at the defaults unless `handleSignals` is false. */
export function naukriLaunchOptions(options: SessionOptions): NonNullable<Parameters<typeof chromium.launchPersistentContext>[1]> {
  return {
    headless: options.headless,
    viewport: { width: 1280, height: 900 },
    ...(options.handleSignals === false ? { handleSIGINT: false, handleSIGTERM: false, handleSIGHUP: false } : {}),
  };
}

export async function launchNaukri(options: SessionOptions): Promise<{ context: BrowserContext; page: Page }> {
  const context = await chromium.launchPersistentContext(options.userDataDir, naukriLaunchOptions(options));
  try {
    // tsx wraps named functions with a __name helper that page scripts do not have; a string, as tsx would rewrite a function.
    await context.addInitScript({ content: 'globalThis.__name = globalThis.__name || ((f) => f);' });
    const page = context.pages()[0] ?? (await context.newPage());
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
  /** Overrides the "open home and check" probe. Tests use it; production leaves it undefined. */
  probe?: () => Promise<boolean>;
  /** How long the scripted login waits for the logged-in marker after it submits the form. */
  loginTimeoutMs?: number;
}

function errorName(error: unknown): string {
  return error instanceof Error ? error.name : 'unknown error';
}

/** Opens the home page and reports whether the browser is logged in. Throws AccessDeniedError when Naukri refuses the browser. */
export async function probeSession(page: Page): Promise<boolean> {
  await page.goto(NAUKRI_URLS.home, { waitUntil: 'domcontentloaded' });
  if (await isAccessDenied(page)) throw new AccessDeniedError();
  await page.waitForTimeout(1500);
  return isLoggedIn(page);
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

export async function ensureLoggedIn(page: Page, options: LoginOptions): Promise<void> {
  const probe = options.probe ?? (() => probeSession(page));
  if (await safeProbe(page, probe, options.log)) return;

  if (options.email && options.password) {
    options.log.info('naukri: no session, trying the login form once');
    const timeoutMs = options.loginTimeoutMs ?? LOGIN_TIMEOUT_MS;
    if (await tryLoginForm(page, options.email, options.password, options.log, timeoutMs)) return;
  }

  for (;;) {
    await options.waitForEnter('Log in to Naukri in the browser window.');
    if (await safeProbe(page, probe, options.log)) return;
    options.log.warn('naukri: still not logged in');
  }
}
