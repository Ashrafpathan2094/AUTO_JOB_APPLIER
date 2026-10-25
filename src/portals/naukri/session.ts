import { chromium, type BrowserContext, type Page } from 'playwright';
import type { Logger } from '../../core/logger';
import { NAUKRI_URLS, SELECTORS } from './selectors';

export interface SessionOptions {
  userDataDir: string;
  headless: boolean;
}

export async function launchNaukri(options: SessionOptions): Promise<{ context: BrowserContext; page: Page }> {
  const context = await chromium.launchPersistentContext(options.userDataDir, {
    headless: options.headless,
    viewport: { width: 1280, height: 900 },
    args: ['--disable-blink-features=AutomationControlled'],
  });
  const page = context.pages()[0] ?? (await context.newPage());
  return { context, page };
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
}

async function probeSession(page: Page): Promise<boolean> {
  await page.goto(NAUKRI_URLS.home, { waitUntil: 'domcontentloaded' });
  await page.waitForTimeout(1500);
  return isLoggedIn(page);
}

async function tryLoginForm(page: Page, email: string, password: string): Promise<boolean> {
  try {
    await page.goto(NAUKRI_URLS.login, { waitUntil: 'domcontentloaded' });
    await page.locator(SELECTORS.loginEmail).fill(email);
    await page.locator(SELECTORS.loginPassword).fill(password);
    await page.locator(SELECTORS.loginSubmit).first().click();
    await page.waitForTimeout(5000);
    return await probeSession(page);
  } catch {
    return false;
  }
}

export async function ensureLoggedIn(page: Page, options: LoginOptions): Promise<void> {
  const probe = options.probe ?? (() => probeSession(page));
  if (await probe()) return;

  if (options.email && options.password) {
    options.log.info('naukri: no session, trying the login form once');
    if (await tryLoginForm(page, options.email, options.password)) return;
    options.log.warn('naukri: scripted login did not work (OTP or captcha?), handing over to you');
  }

  for (;;) {
    await options.waitForEnter('Log in to Naukri in the browser window.');
    if (await probe()) return;
    options.log.warn('naukri: still not logged in');
  }
}
