import type { Locator, Page } from 'playwright';
import { NAUKRI_URLS, SELECTORS, TEXT } from './selectors';

export class SessionLostError extends Error {
  /** `login` when Naukri redirected to its login page; `captcha` when a captcha needs a person to solve it. */
  readonly kind: 'login' | 'captcha';
  /** True when the session was lost after the Apply click, so the job may have been submitted. */
  readonly submitAttempted: boolean;

  constructor(kind: 'login' | 'captcha' = 'login', options: { submitAttempted?: boolean } = {}) {
    super(kind === 'captcha' ? 'naukri is showing a captcha' : 'naukri redirected to the login page');
    this.name = 'SessionLostError';
    this.kind = kind;
    this.submitAttempted = options.submitAttempted ?? false;
  }
}

export type JobPageState = 'already_applied' | 'external_apply' | 'no_apply_button' | 'can_apply';

/** Longest the apply button label may take to read. Playwright's default is 30 seconds, far past a page probe. */
const LABEL_TIMEOUT_MS = 2000;

/** The matches that are visible. Looking at these rather than only the first match keeps a hidden twin from hiding a visible one. */
function visibleOnly(page: Page, selector: string): Locator {
  return page.locator(selector).filter({ visible: true });
}

async function anyVisible(page: Page, selector: string): Promise<boolean> {
  return (await visibleOnly(page, selector).count().catch(() => 0)) > 0;
}

export function isLoginRedirect(url: string): boolean {
  return url.toLowerCase().includes(NAUKRI_URLS.loginPath);
}

const NAUKRI_HOST = 'naukri.com';

/**
 * True only for an https address on naukri.com or one of its subdomains. A link scraped from a results page or an API
 * reply is not opened unless it passes: the portal drives a logged-in browser, so it must not be sent elsewhere.
 */
export function isNaukriJobUrl(url: string): boolean {
  try {
    const { protocol, hostname } = new URL(url);
    return protocol === 'https:' && (hostname === NAUKRI_HOST || hostname.endsWith(`.${NAUKRI_HOST}`));
  } catch {
    return false;
  }
}

/** Counts visible matches rather than looking only at the first one, so a hidden token input cannot hide a visible challenge. */
export async function isCaptchaVisible(page: Page): Promise<boolean> {
  const visibleMatches = await page.locator(SELECTORS.captchaMarker).filter({ visible: true }).count().catch(() => 0);
  return visibleMatches > 0;
}

export async function isApplySuccessVisible(page: Page): Promise<boolean> {
  const marker = page.locator(SELECTORS.applySuccessMarker).first();
  if (!(await marker.isVisible().catch(() => false))) return false;
  const text = await marker.innerText().catch(() => '');
  return TEXT.applySuccess.test(text);
}

export async function detectJobPageState(page: Page): Promise<JobPageState> {
  if (await anyVisible(page, SELECTORS.alreadyAppliedMarker)) return 'already_applied';
  if (await anyVisible(page, SELECTORS.externalApplyButton)) return 'external_apply';
  if (!(await anyVisible(page, SELECTORS.applyButton))) return 'no_apply_button';
  // The label comes from the first visible button: a hidden twin ahead of it may carry different text.
  const apply = visibleOnly(page, SELECTORS.applyButton).first();
  const label = (await apply.innerText({ timeout: LABEL_TIMEOUT_MS }).catch(() => '')).trim();
  if (TEXT.externalApply.test(label)) return 'external_apply';
  if (TEXT.alreadyApplied.test(label)) return 'already_applied';
  return 'can_apply';
}
