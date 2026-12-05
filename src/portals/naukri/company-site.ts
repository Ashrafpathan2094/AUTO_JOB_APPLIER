import type { Locator, Page } from 'playwright';
import { describeFailure } from '../../core/failure-text';
import type { Logger } from '../../core/logger';
import type { JobRef } from '../../core/types';
import { sleep } from '../../runner/delays';
import { COMPANY_URL_MAX_CHARS } from '../../storage/company-site-store';
import { FatalPortalError, type CompanySiteOutcome, type CompanySiteRead } from '../portal';
import { descriptionHtmlOf, enrichJobFromApi, listenForJobReply, readJobReply } from './job-details';
import {
  AccessDeniedError,
  anyVisible,
  detectJobPageState,
  firstVisible,
  isAccessDenied,
  isCaptchaVisible,
  isLoginRedirect,
  isNaukriJobUrl,
  readApplyError,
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
/** How often the job page is read for Naukri's error message while the press is waited on. */
const ERROR_POLL_MS = 250;
/** The three job-page markers, as the apply flow waits for them: whichever shows first settles the page state. */
const JOB_PAGE_MARKERS = [SELECTORS.applyButton, SELECTORS.externalApplyButton, SELECTORS.alreadyAppliedMarker].join(', ');
/**
 * Where Naukri takes the job's own tab when its company-site button is pressed (seen 2026-11-08: /myapply/showAcp, its apply
 * confirmation). From then on the job reads Applied and is in the account's list of applications.
 */
const APPLY_CONFIRMATION_PATH = /^\/myapply\//i;

/** Where the company's page opened after a press: a tab of its own, the job's own tab, or nowhere in time. */
export type CompanyPageOpened = 'tab' | 'same_tab' | 'none';

/** What a press opened: where the company's page opened, and its address when that may be kept (see `companyAddress`). */
export interface CompanyPage {
  opened: CompanyPageOpened;
  url?: string;
}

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
 * The company's page's address as its tab reports it (`tab.url()`; nothing is read from the page), when it may be kept: an https
 * address off the job site (`onSite`), of at most COMPANY_URL_MAX_CHARS characters. An address still on the job site (a
 * redirect not yet followed) is not the company's page.
 */
function companyAddress(url: string, onSite: (url: string) => boolean): string | undefined {
  if (url.length > COMPANY_URL_MAX_CHARS || onSite(url)) return undefined;
  try {
    return new URL(url).protocol === 'https:' ? url : undefined;
  } catch {
    return undefined;
  }
}

/**
 * Presses a site's own company-site control, then lets the company's page load and leaves it, as a person who only glances at
 * it would: a new tab (listened for before the press) or the job's own tab leaving the site (`onSite` tells the site's own
 * addresses) gets up to COMPANY_PAGE_LOAD_MS to load, its address is taken from the tab (see `companyAddress`), and a new tab
 * is then closed. Nothing on the company's page is read, typed, or pressed; taking the job's own tab off it is the caller's.
 * Says where the company's page opened, and its address.
 */
export async function pressCompanySiteControl(page: Page, control: Locator, onSite: (url: string) => boolean): Promise<CompanyPage> {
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
  if (seen === undefined) return { opened: 'none' };
  const tab = seen.how === 'tab' ? seen.tab : page;
  await tab.waitForLoadState('load', { timeout: COMPANY_PAGE_LOAD_MS }).catch(() => {});
  const url = companyAddress(tab.url(), onSite);
  if (seen.how === 'tab') await tab.close().catch(() => {});
  return { opened: seen.how, ...(url === undefined ? {} : { url }) };
}

/**
 * Watches the job page from the press on for the error message Naukri shows when it will not take an application (seen
 * 2026-11-01 on every Apply once the day's 50 were used up). It goes within seconds, so it is looked for all the while the
 * company's page is waited for, not after. `stop` ends the watch and gives the message, when one showed.
 */
function watchApplyError(page: Page): { stop: () => Promise<string | undefined> } {
  let message: string | undefined;
  let watching = true;
  const watch = (async () => {
    while (watching && message === undefined && !page.isClosed()) {
      message = await readApplyError(page).catch(() => undefined);
      if (message === undefined) await sleep(ERROR_POLL_MS);
    }
  })();
  return {
    stop: async () => {
      watching = false;
      await watch;
      return message;
    },
  };
}

export interface NaukriCompanySiteOptions {
  log?: Logger;
  /** How long the job page may take to load. Defaults to 30 seconds. */
  navigationTimeoutMs?: number;
  /** Waits the site's step pace (NAUKRI_STEP_DELAY_*) right before "Apply on company site" is pressed. Optional. */
  pace?: () => Promise<void>;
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
 * Otherwise `#company-site-button` is pressed and the company's page that opens is closed once it loads, its address kept as
 * `companyUrl`. The job is `marked` when Naukri took the job's own tab to its apply confirmation (/myapply/) or the page reads
 * Applied after a reload. Otherwise the open is `failed`, never `opened`, so the opening is not settled: with `stopOpens` when
 * Naukri showed its error message after the press (it refuses every press then, as once the day's 50 are used up), else as
 * pressed but not listed as applied. Naukri's Apply button is never pressed.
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

    // Before the listeners below, so the pause does not use up the time they wait for the page to open.
    await options.pace?.();
    // Both listened for before the press: Naukri takes the job's own tab to its apply confirmation as the company's page opens,
    // or shows its error message for a few seconds when it will not take the press.
    const confirmed = page
      .waitForURL((url) => APPLY_CONFIRMATION_PATH.test(url.pathname), { timeout: COMPANY_PAGE_OPEN_MS, waitUntil: 'commit' })
      .then(
        () => true,
        () => false,
      );
    const refusal = watchApplyError(page);
    let press: CompanyPage;
    try {
      press = await pressCompanySiteControl(page, firstVisible(button), isNaukriJobUrl);
    } catch (err) {
      await refusal.stop();
      throw err;
    }
    const wentToConfirmation = await confirmed;
    const refused = await refusal.stop();
    const companyUrl = press.url === undefined ? {} : { companyUrl: press.url };
    if (wentToConfirmation) return { result: 'marked', ...companyUrl };
    // Another request on the page could raise the same message, so the job page has the last word, as in the apply flow.
    if (await readsAppliedAfterReload(page, job, options)) return { result: 'marked', ...companyUrl };
    if (refused !== undefined) return { result: 'failed', detail: `Naukri refused the press: ${refused}`, stopOpens: true, ...companyUrl };
    const nothingOpened = press.opened === 'none' ? ', and no company page opened' : '';
    return { result: 'failed', detail: `pressed, but Naukri did not list it as applied${nothingOpened}`, ...companyUrl };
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

/**
 * Reads one company-site job's page on Naukri for its description, so the job can be scored (AI_MATCH_COMPANY_SITE_JOBS). The
 * job page is loaded as `openNaukriCompanySite` loads it, and its details reply is read as the apply flow reads it: the job comes
 * back with what the reply said about it, and the description's markup. Nothing on the page is pressed. A link that is not a
 * Naukri job address, a redirect off naukri.com, a page with no description (a job taken down, say), or any other ordinary
 * failure comes back as `detail`, with nothing read.
 *
 * A login page or a captcha is thrown as a SessionLostError and the page is left for the person; Naukri refusing the browser is
 * thrown as the fatal AccessDeniedError.
 */
export async function readNaukriCompanySiteJob(page: Page, job: JobRef, options: NaukriCompanySiteOptions = {}): Promise<CompanySiteRead> {
  // The link came from a scraped page, so it is checked before the browser is pointed at it.
  if (!isNaukriJobUrl(job.url)) return { job, detail: 'its link is not an https naukri.com address' };
  let keepPage = false;
  try {
    // Listening starts before the navigation, so the reply the page loads for its own details cannot slip past.
    const jobReply = listenForJobReply(page);
    if ((await loadJobPage(page, job, options, false)) === 'off_site') return { job, detail: 'the job link left Naukri' };
    // Read after the checks in loadJobPage, so a page that was refused or left is never read. The read is bounded and never throws.
    const reply = await readJobReply(jobReply);
    const detailed = enrichJobFromApi(job, reply);
    const html = descriptionHtmlOf(reply, job.id);
    if (html === undefined) return { job: detailed, detail: 'the page gave no description' };
    return { job: detailed, description: { html } };
  } catch (err) {
    if (err instanceof SessionLostError || err instanceof FatalPortalError) {
      // The person needs this page to log in or solve the captcha; a fatal error ends the run with the page in front.
      keepPage = true;
      throw err;
    }
    return { job, detail: describeFailure(err) };
  } finally {
    if (!keepPage) await page.goto('about:blank').catch(() => {});
  }
}
