import type { Locator, Page } from 'playwright';
import { describeFailure } from '../../core/failure-text';
import type { Logger } from '../../core/logger';
import type { JobRef } from '../../core/types';
import { FatalPortalError, type CompanySiteOutcome } from '../portal';
import {
  AccessDeniedError,
  anyVisible,
  detectJobPageState,
  firstVisible,
  isAccessDenied,
  isCaptchaVisible,
  isLoginRedirect,
  isNaukriJobUrl,
  SessionLostError,
} from './page-state';
import { SELECTORS } from './selectors';

/** How long the company's page gets to open after the press (a tab of its own, or the job's own tab), and then to load. */
const COMPANY_PAGE_OPEN_MS = 15000;
const COMPANY_PAGE_LOAD_MS = 15000;
/** Longest the press may wait for its control. */
const PRESS_TIMEOUT_MS = 10000;
const NAVIGATION_TIMEOUT_MS = 30000;
/** How long the job page gets to show one of its markers before it is read as it is. */
const MARKER_WAIT_MS = 10000;
/** The three job-page markers, as the apply flow waits for them: whichever shows first settles the page state. */
const JOB_PAGE_MARKERS = [SELECTORS.applyButton, SELECTORS.externalApplyButton, SELECTORS.alreadyAppliedMarker].join(', ');
/**
 * Where Naukri takes the job's own tab when its company-site button is pressed (seen 2026-11-08: /myapply/showAcp, its apply
 * confirmation). From then on the job reads Applied and is in the account's list of applications.
 */
const APPLY_CONFIRMATION_PATH = /^\/myapply\//i;

/** Where the company's page opened after a press: a tab of its own, the job's own tab, or nowhere in time. */
export type CompanyPageOpened = 'tab' | 'same_tab' | 'none';

/**
 * Keeps each tab the browser opens from now on, other than the job's own, so that `close` closes them all: the company's page,
 * and any tab it opens in turn, however late. Nothing in them is read, typed, or pressed.
 */
export function watchTabs(page: Page): { close: () => Promise<void> } {
  const context = page.context();
  const opened: Page[] = [];
  const onPage = (tab: Page): void => {
    if (tab !== page) opened.push(tab);
  };
  context.on('page', onPage);
  return {
    close: async () => {
      context.off('page', onPage);
      for (const tab of opened) if (!tab.isClosed()) await tab.close().catch(() => {});
    },
  };
}

/** The first of the waits to see something, or undefined once every one has ended without. The waits never reject. */
function firstSeen<T>(waits: ReadonlyArray<Promise<T | undefined>>): Promise<T | undefined> {
  return new Promise((resolve) => {
    let ended = 0;
    for (const wait of waits) {
      void wait.then((value) => {
        if (value !== undefined) resolve(value);
        else if ((ended += 1) === waits.length) resolve(undefined);
      });
    }
  });
}

/**
 * Presses a site's own company-site control, then lets the company's page load and leaves it, as a person who only glances at
 * it would: a new tab (listened for before the press) or the job's own tab leaving the site (`onSite` tells the site's own
 * addresses) gets up to COMPANY_PAGE_LOAD_MS to load, and a new tab is then closed. Nothing on the company's page is read,
 * typed, or pressed; taking the job's own tab off it is the caller's. Says where the company's page opened.
 */
export async function pressCompanySiteControl(page: Page, control: Locator, onSite: (url: string) => boolean): Promise<CompanyPageOpened> {
  type Seen = { how: 'tab'; tab: Page } | { how: 'same_tab' };
  const inTab = page
    .context()
    .waitForEvent('page', { timeout: COMPANY_PAGE_OPEN_MS })
    .then(
      (tab): Seen => ({ how: 'tab', tab }),
      () => undefined,
    );
  const inSameTab = page.waitForURL((url) => !onSite(url.href), { timeout: COMPANY_PAGE_OPEN_MS, waitUntil: 'commit' }).then(
    (): Seen => ({ how: 'same_tab' }),
    () => undefined,
  );
  await control.click({ timeout: PRESS_TIMEOUT_MS });
  const seen = await firstSeen<Seen>([inTab, inSameTab]);
  if (seen === undefined) return 'none';
  if (seen.how === 'same_tab') {
    await page.waitForLoadState('load', { timeout: COMPANY_PAGE_LOAD_MS }).catch(() => {});
    return 'same_tab';
  }
  await seen.tab.waitForLoadState('load', { timeout: COMPANY_PAGE_LOAD_MS }).catch(() => {});
  await seen.tab.close().catch(() => {});
  return 'tab';
}

export interface NaukriCompanySiteOptions {
  log?: Logger;
  /** How long the job page may take to load. Defaults to 30 seconds. */
  navigationTimeoutMs?: number;
}

/**
 * Loads the job page and waits for its markers. A login page or a captcha is a lost session (`pressed` says whether the
 * company-site button had been pressed already, carried as the error's `submitAttempted`); Naukri refusing the browser is fatal.
 * `off_site` when a redirect left naukri.com: nothing there is read.
 */
async function loadJobPage(page: Page, job: JobRef, options: NaukriCompanySiteOptions, pressed: boolean): Promise<'loaded' | 'off_site'> {
  await page.goto(job.url, { waitUntil: 'domcontentloaded', timeout: options.navigationTimeoutMs ?? NAVIGATION_TIMEOUT_MS });
  if (isLoginRedirect(page.url())) throw new SessionLostError('login', { submitAttempted: pressed });
  if (!isNaukriJobUrl(page.url())) return 'off_site';
  // After the landing check on purpose, as in the apply flow: another site's own block page is not Naukri refusing the browser.
  if (await isAccessDenied(page)) throw new AccessDeniedError();
  if (await isCaptchaVisible(page)) throw new SessionLostError('captcha', { submitAttempted: pressed });
  await page.locator(JOB_PAGE_MARKERS).filter({ visible: true }).first().waitFor({ timeout: MARKER_WAIT_MS }).catch(() => {});
  return 'loaded';
}

/**
 * Whether the job page reads Applied when loaded again after the press. A page that cannot be loaded, or that a redirect took
 * off naukri.com, counts as no; a login page or a captcha is a lost session after the press.
 */
async function readsAppliedAfterReload(page: Page, job: JobRef, options: NaukriCompanySiteOptions): Promise<boolean> {
  try {
    if ((await loadJobPage(page, job, options, true)) === 'off_site') return false;
  } catch (err) {
    if (err instanceof SessionLostError || err instanceof FatalPortalError) throw err;
    options.log?.debug(`naukri: could not load job ${job.id} again after the company-site press (${describeFailure(err)})`);
    return false;
  }
  return (await detectJobPageState(page)) === 'already_applied';
}

/**
 * Opens one company-site job on Naukri (spec 2026-11-08, sections 1 and 2.3). The job page is loaded: `already_applied` when it
 * reads so, `no_button` when it shows no company-site button (the posting closed, or the job now applies on Naukri itself).
 * Otherwise `#company-site-button` is pressed and the company's page that opens is closed once it loads; the job is `marked`
 * when Naukri took the job's own tab to its apply confirmation (/myapply/) or the page reads Applied after a reload, `opened`
 * when it does not, and `failed` when the press opened no page at all. Naukri's Apply button is never pressed.
 *
 * A login page or a captcha is thrown as a SessionLostError, with `submitAttempted` set once the button has been pressed, and
 * the page is left for the person; Naukri refusing the browser is thrown as the fatal AccessDeniedError. Any other failure comes
 * back as `failed`, with one line saying what went wrong.
 */
export async function openNaukriCompanySite(page: Page, job: JobRef, options: NaukriCompanySiteOptions = {}): Promise<CompanySiteOutcome> {
  // The link came from a scraped page, so it is checked before the browser is pointed at it.
  if (!isNaukriJobUrl(job.url)) return { result: 'failed', detail: 'its link is not an https naukri.com address' };
  const tabs = watchTabs(page);
  let keepPage = false;
  try {
    if ((await loadJobPage(page, job, options, false)) === 'off_site') {
      return { result: 'failed', detail: 'the job page redirected away from naukri.com' };
    }
    const state = await detectJobPageState(page);
    if (state === 'already_applied') return { result: 'already_applied' };
    if (state === 'can_apply') return { result: 'no_button', detail: 'the job applies on Naukri itself now' };
    // Only Naukri's own company-site button is pressed. An Apply button whose label reads "company site" is left alone: a wrong
    // reading of its label would send an application.
    const button = page.locator(SELECTORS.externalApplyButton);
    if (!(await anyVisible(button))) return { result: 'no_button', detail: 'the job page shows no company-site button' };

    // Listened for before the press: Naukri takes the job's own tab to its apply confirmation as the company's page opens.
    const confirmed = page
      .waitForURL((url) => APPLY_CONFIRMATION_PATH.test(url.pathname), { timeout: COMPANY_PAGE_OPEN_MS, waitUntil: 'commit' })
      .then(
        () => true,
        () => false,
      );
    const opened = await pressCompanySiteControl(page, firstVisible(button), isNaukriJobUrl);
    if (await confirmed) return { result: 'marked' };
    if (await readsAppliedAfterReload(page, job, options)) return { result: 'marked' };
    if (opened === 'none') return { result: 'failed', detail: 'pressing the company-site button opened no page' };
    return { result: 'opened' };
  } catch (err) {
    if (err instanceof SessionLostError || err instanceof FatalPortalError) {
      // The person needs this page to log in or solve the captcha; a fatal error ends the run with the page in front.
      keepPage = true;
      throw err;
    }
    return { result: 'failed', detail: describeFailure(err) };
  } finally {
    await tabs.close();
    if (!keepPage) await page.goto('about:blank').catch(() => {});
  }
}
