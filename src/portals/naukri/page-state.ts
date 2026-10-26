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

/** Longest a label or marker text may take to read. Playwright's default is 30 seconds, far past a page probe. */
const LABEL_TIMEOUT_MS = 2000;

/**
 * The first visible match. Whatever is acted on or read goes through this rather than `first()`, so a hidden twin ahead of
 * the visible element (a template, or a copy for another screen size) cannot stand in for it.
 */
export function firstVisible(locator: Locator): Locator {
  return locator.filter({ visible: true }).first();
}

/** True when any match is visible, not just the first: a hidden twin ahead of a visible element must not hide it. */
export async function anyVisible(locator: Locator): Promise<boolean> {
  return (await locator.filter({ visible: true }).count().catch(() => 0)) > 0;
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
  return anyVisible(page.locator(SELECTORS.captchaMarker));
}

/** Reads the first visible success marker, so a hidden toast template ahead of it cannot hide a success. */
export async function isApplySuccessVisible(page: Page): Promise<boolean> {
  const marker = page.locator(SELECTORS.applySuccessMarker);
  if (!(await anyVisible(marker))) return false;
  const text = await firstVisible(marker).innerText({ timeout: LABEL_TIMEOUT_MS }).catch(() => '');
  return TEXT.applySuccess.test(text);
}

export async function detectJobPageState(page: Page): Promise<JobPageState> {
  if (await anyVisible(page.locator(SELECTORS.alreadyAppliedMarker))) return 'already_applied';
  if (await anyVisible(page.locator(SELECTORS.externalApplyButton))) return 'external_apply';
  if (!(await anyVisible(page.locator(SELECTORS.applyButton)))) return 'no_apply_button';
  // The label comes from the first visible button: a hidden twin ahead of it may carry different text.
  const apply = firstVisible(page.locator(SELECTORS.applyButton));
  const label = (await apply.innerText({ timeout: LABEL_TIMEOUT_MS }).catch(() => '')).trim();
  if (TEXT.externalApply.test(label)) return 'external_apply';
  if (TEXT.alreadyApplied.test(label)) return 'already_applied';
  return 'can_apply';
}
