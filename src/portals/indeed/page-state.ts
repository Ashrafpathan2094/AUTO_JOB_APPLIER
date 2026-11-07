import type { Page } from 'playwright';
import { anyVisible, firstVisible } from '../naukri/page-state';
import { FatalPortalError, type QaPair } from '../portal';
import { INDEED_HOSTS, SELECTORS, TEXT } from './selectors';

export { anyVisible, firstVisible };

export class SessionLostError extends Error {
  /** `login` when Indeed asked for a sign-in; `check` when it is showing a check a person has to pass. */
  readonly kind: 'login' | 'check';
  /** True when the session was lost after Submit was pressed, so the application may have gone in. */
  readonly submitAttempted: boolean;
  /** The answers the walk had given when the session was lost, so a record made after it still holds them. */
  readonly qa: QaPair[];

  constructor(kind: 'login' | 'check' = 'login', options: { submitAttempted?: boolean; qa?: QaPair[]; site?: string } = {}) {
    const site = options.site ?? 'indeed';
    super(kind === 'check' ? `${site} is showing a check` : `${site} asked for a sign-in`);
    this.name = 'SessionLostError';
    this.kind = kind;
    this.submitAttempted = options.submitAttempted ?? false;
    this.qa = options.qa ?? [];
  }
}

/** A site showed a check for the second time in one run. The run stops so the owner can try later (spec section 7.1). */
export class RepeatedCheckError extends FatalPortalError {
  constructor(site = 'Indeed') {
    super(`${site} showed a second check in this run. Wait a while and run again.`);
    this.name = 'RepeatedCheckError';
  }
}

export type JobPageState = 'already_applied' | 'external_apply' | 'no_apply_button' | 'can_apply';

const INDEED_ROOT = 'indeed.com';
/** Longest a label or attribute may take to read. Playwright's default is 30 seconds, far past a page probe. */
const LABEL_TIMEOUT_MS = 2000;

function parts(url: string): URL | undefined {
  try {
    return new URL(url);
  } catch {
    return undefined;
  }
}

/** True for the owner's Indeed site, indeed.com itself, or any of its subdomains (the form and My jobs live on two of them). */
export function isIndeedHost(hostname: string, domain: string): boolean {
  const host = hostname.toLowerCase();
  return host === domain.toLowerCase() || host === INDEED_ROOT || host.endsWith(`.${INDEED_ROOT}`);
}

/**
 * True only for an https address on Indeed. A link read from a page is not opened unless it passes: the portal drives a
 * logged-in browser, so it must not be sent elsewhere.
 */
export function isIndeedUrl(url: string, domain: string): boolean {
  const parsed = parts(url);
  return parsed !== undefined && parsed.protocol === 'https:' && isIndeedHost(parsed.hostname, domain);
}

/** True for an https address of the application form. */
export function isApplyFormUrl(url: string): boolean {
  const parsed = parts(url);
  return parsed !== undefined && parsed.protocol === 'https:' && parsed.hostname.toLowerCase() === INDEED_HOSTS.apply;
}

/** True for a sign-in address: Indeed's accounts host, or a sign-in path. */
export function isLoginUrl(url: string): boolean {
  const parsed = parts(url);
  if (parsed === undefined) return false;
  return parsed.hostname.toLowerCase() === INDEED_HOSTS.accounts || TEXT.loginPath.test(parsed.pathname);
}

/** True when the page is a sign-in page, by its address or by its title. A page that cannot be read counts as not one. */
export async function isLoginPage(page: Page): Promise<boolean> {
  if (isLoginUrl(page.url())) return true;
  return TEXT.loginTitle.test(await page.title().catch(() => ''));
}

/** True when the page is a check a person has to pass, by its title or its path. A page that cannot be read counts as not one. */
export async function isCheckPage(page: Page): Promise<boolean> {
  const path = parts(page.url())?.pathname ?? '';
  if (TEXT.checkPath.test(path)) return true;
  return TEXT.checkTitle.test(await page.title().catch(() => ''));
}

/**
 * True when the page says an application is in: its address path, its title, or a visible main heading (hypotheses
 * 2026-11-06; the confirmation was not seen). A page that cannot be read counts as not saying so.
 */
export async function isApplySuccessVisible(page: Page): Promise<boolean> {
  const path = parts(page.url())?.pathname ?? '';
  if (TEXT.confirmationPath.test(path)) return true;
  if (TEXT.submitted.test(await page.title().catch(() => ''))) return true;
  const headings = await page
    .locator('h1, h2')
    .filter({ visible: true })
    .allInnerTexts()
    .catch(() => [] as string[]);
  return headings.some((heading) => TEXT.submitted.test(heading));
}

/** The most of a description's markup that is kept for its links and addresses. */
const MAX_DESCRIPTION_CHARS = 200000;

/**
 * The job's description markup: what follows its "Job description" heading (seen 2026-11-07: an h4 with the test id
 * `vj-job-description-heading`, an empty marker div, then the description, inside `[data-testid="viewjob-job-content"]`; on
 * 2026-11-06 the same names were ids). The older `#jobDescriptionText` is read when no heading shows. Undefined when the page
 * shows none or cannot be read.
 */
export async function readDescriptionHtml(page: Page): Promise<string | undefined> {
  // Runs in the browser: no named functions here (tsx rewrites them with a helper the page lacks).
  const html = await page
    .evaluate((max) => {
      const heading = document.querySelector('[data-testid="vj-job-description-heading"], #vj-job-description-heading');
      if (heading) {
        let after = '';
        for (let el = heading.nextElementSibling; el && after.length < max; el = el.nextElementSibling) after += el.outerHTML;
        if (after.trim() !== '') return after.slice(0, max);
        if (heading.parentElement) return heading.parentElement.innerHTML.slice(0, max);
      }
      return (document.querySelector('#jobDescriptionText')?.innerHTML ?? '').slice(0, max);
    }, MAX_DESCRIPTION_CHARS)
    .catch(() => '');
  return html.trim() === '' ? undefined : html;
}

/** The text of the first visible match, trimmed, or '' when there is none or it cannot be read in time. */
async function labelOf(page: Page, selector: string): Promise<string> {
  return (await firstVisible(page.locator(selector)).innerText({ timeout: LABEL_TIMEOUT_MS }).catch(() => '')).trim();
}

/**
 * What a job page offers (spec section 7.3). Apply now with a link into Indeed means the job can be applied to here; an
 * Apply on company site button, an Apply now that reads so, or an Apply now whose link leaves Indeed, means it cannot; the
 * applied mark, or a control that reads "Applied", means it was already. Only the first visible match of each control is read.
 */
export async function detectJobPageState(page: Page, domain: string): Promise<JobPageState> {
  if (await anyVisible(page.locator(SELECTORS.appliedMarker))) return 'already_applied';
  if (await anyVisible(page.locator(SELECTORS.applyNow))) {
    const label = await labelOf(page, SELECTORS.applyNow);
    if (TEXT.applied.test(label)) return 'already_applied';
    if (TEXT.companySite.test(label)) return 'external_apply';
    const href = await firstVisible(page.locator(SELECTORS.applyNow))
      .getAttribute('href', { timeout: LABEL_TIMEOUT_MS })
      .catch(() => null);
    if (href !== null) {
      let target: string | undefined;
      try {
        target = new URL(href, page.url()).href;
      } catch {
        target = undefined;
      }
      // A link that cannot be resolved, or that leaves Indeed, is a company-site job however it is labelled.
      if (target === undefined || !isIndeedUrl(target, domain)) return 'external_apply';
    }
    return 'can_apply';
  }
  if (await anyVisible(page.locator(SELECTORS.companySiteApply))) {
    const label = await labelOf(page, SELECTORS.companySiteApply);
    return TEXT.applied.test(label) ? 'already_applied' : 'external_apply';
  }
  return 'no_apply_button';
}
