import { chromium, type BrowserContext, type Page } from 'playwright';
import type { Logger } from '../../core/logger';
import { NAUKRI_URLS, SELECTORS } from './selectors';

export interface SessionOptions {
  userDataDir: string;
  headless: boolean;
}

const LOGIN_TIMEOUT_MS = 15000;

export async function launchNaukri(options: SessionOptions): Promise<{ context: BrowserContext; page: Page }> {
  const context = await chromium.launchPersistentContext(options.userDataDir, {
    headless: options.headless,
    viewport: { width: 1280, height: 900 },
  });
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

export async function isLoggedIn(page: Page): Promise<boolean> {
  return page
    .locator(SELECTORS.loggedInMarker)
    .first()
    .isVisible()
    .catch(() => false);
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

function describeError(error: unknown): { name: string; message: string } {
  if (error instanceof Error) return { name: error.name, message: error.message };
  return { name: 'unknown error', message: String(error) };
}

async function probeSession(page: Page): Promise<boolean> {
  await page.goto(NAUKRI_URLS.home, { waitUntil: 'domcontentloaded' });
  await page.waitForTimeout(1500);
  return isLoggedIn(page);
}

/** A check that fails (a navigation error, say) counts as "not logged in", unless the page itself has been closed. */
async function safeProbe(page: Page, probe: () => Promise<boolean>, log: Logger): Promise<boolean> {
  try {
    return await probe();
  } catch (error) {
    if (page.isClosed()) throw error;
    const { name, message } = describeError(error);
    log.warn(`naukri: could not check the session (${name}: ${message}), asking you instead`);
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
    step = 'fill email';
    await page.locator(SELECTORS.loginEmail).fill(email);
    step = 'fill password';
    await page.locator(SELECTORS.loginPassword).fill(password);
    step = 'submit';
    await page.locator(SELECTORS.loginSubmit).first().click();
    step = 'wait for login';
    await page.locator(SELECTORS.loggedInMarker).first().waitFor({ state: 'visible', timeout: timeoutMs });
    return true;
  } catch (error) {
    // Playwright's messages can echo the values passed to fill(), so only the step and the error name are logged.
    log.warn(`naukri: scripted login stopped at "${step}" (${describeError(error).name}), handing over to you`);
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
