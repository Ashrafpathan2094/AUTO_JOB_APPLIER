import type { Locator, Page } from 'playwright';
import { stripTerminalControls } from '../../core/terminal-text';
import { FatalPortalError } from '../portal';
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

/**
 * Naukri's edge refused this browser (its "Access Denied" page). Logging in or trying again cannot change that, so the run
 * stops with this message instead of reading the page as a missing session or an empty list of results.
 */
export class AccessDeniedError extends FatalPortalError {
  constructor() {
    super('Naukri refused the automated browser (Access Denied). Naukri blocks headless browsers: set HEADLESS=false and run again.');
    this.name = 'AccessDeniedError';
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

/**
 * True when the page is the "Access Denied" wall Naukri's edge shows a browser it refuses: its title and its text both
 * match. Both are read in one call, and a page that is closed or navigating cannot be read, which counts as not denied.
 */
export async function isAccessDenied(page: Page): Promise<boolean> {
  // The callback below runs in the browser. Keep named functions out of it: tsx rewrites them with a helper the page lacks.
  return page
    .evaluate(
      (patterns) =>
        new RegExp(patterns.title.source, patterns.title.flags).test(document.title) &&
        new RegExp(patterns.body.source, patterns.body.flags).test(document.body?.innerText ?? ''),
      {
        title: { source: TEXT.accessDeniedTitle.source, flags: TEXT.accessDeniedTitle.flags },
        body: { source: TEXT.accessDeniedBody.source, flags: TEXT.accessDeniedBody.flags },
      },
    )
    .catch(() => false);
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
  // Once an application is in, the browser lands on Naukri's confirmation page (confirmed 2026-10-30): the surest sign.
  if (page.url().includes(NAUKRI_URLS.applyConfirmationPath)) return true;
  // The live page shows no success banner once an application is in: the Apply button gives way to the "Applied" state
  // (confirmed 2026-10-30), so that state is success too.
  if (await anyVisible(page.locator(SELECTORS.alreadyAppliedMarker))) return true;
  const marker = page.locator(SELECTORS.applySuccessMarker);
  if (!(await anyVisible(marker))) return false;
  const text = await firstVisible(marker).innerText({ timeout: LABEL_TIMEOUT_MS }).catch(() => '');
  return TEXT.applySuccess.test(text);
}

/** The longest text kept from Naukri's error message: it goes into the log and the record. */
const APPLY_ERROR_MAX_LENGTH = 200;

/**
 * The text of the error message Naukri shows when it will not take an application (see SELECTORS.applyErrorAlert), or
 * undefined while none is showing. The text comes from the page, so terminal controls are stripped before it is logged.
 */
export async function readApplyError(page: Page): Promise<string | undefined> {
  const alert = page.locator(SELECTORS.applyErrorAlert);
  if (!(await anyVisible(alert))) return undefined;
  const text = await firstVisible(alert).innerText({ timeout: LABEL_TIMEOUT_MS }).catch(() => '');
  const clean = stripTerminalControls(text).replace(/\s+/g, ' ').trim().slice(0, APPLY_ERROR_MAX_LENGTH);
  return clean === '' ? 'an error message with no text' : clean;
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
