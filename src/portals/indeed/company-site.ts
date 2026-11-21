import type { Locator, Page } from 'playwright';
import { describeFailure } from '../../core/failure-text';
import type { Logger } from '../../core/logger';
import type { JobRef } from '../../core/types';
import { pressCompanySiteControl, watchTabs } from '../naukri/company-site';
import { FatalPortalError, type CompanySiteOutcome, type CompanySiteRead } from '../portal';
import { confirmAppliedAfterReload } from './apply';
import { detectJobPageState, firstVisible, isCheckPage, isIndeedHost, isIndeedUrl, isLoginPage, readDescriptionHtml } from './page-state';
import { INDEED_HOSTS, SELECTORS } from './selectors';

const NAVIGATION_TIMEOUT_MS = 30000;
/** How long the job page gets to show one of its markers before it is read as it is. */
const MARKER_WAIT_MS = 10000;
/** Longest a label or attribute may take to read. */
const LABEL_TIMEOUT_MS = 2000;
/** The three job-page markers, as the apply flow waits for them: whichever shows first settles the page state. */
const JOB_PAGE_MARKERS = [SELECTORS.applyNow, SELECTORS.companySiteApply, SELECTORS.appliedMarker].join(', ');

export interface IndeedCompanySiteOptions {
  /** The Indeed site, such as in.indeed.com. */
  domain: string;
  log?: Logger;
  /** The pause before the press (INDEED_STEP_DELAY_*), as before Apply now. No pause when left out. */
  pace?: () => Promise<void>;
  /** How long the job page may take to load. Defaults to 30 seconds. */
  navigationTimeoutMs?: number;
}

/** A failed open that ends the opens of the run: a page only the owner can deal with, which every later open would meet too. */
const stopOpens = (detail: string): CompanySiteOutcome => ({ result: 'failed', detail, stopOpens: true });

/** The address a link points to, resolved against the page's; undefined when there is no link or it does not parse. */
function linkTarget(href: string | null, base: string): URL | undefined {
  if (href === null) return undefined;
  try {
    return new URL(href, base);
  } catch {
    return undefined;
  }
}

/**
 * The control to press on a company-site job's page: Apply on company site (SELECTORS.companySiteApply, seen 2026-11-08 as a
 * link to Indeed's /applystart that opens a new tab), unless its link goes to Indeed's own application form. Else Apply now,
 * but only as a link (never a button) to an https address off Indeed: what it reads is not trusted, since a wrong reading would
 * open Indeed's own form. Undefined when neither shows.
 */
async function companySiteControl(page: Page, domain: string): Promise<Locator | undefined> {
  const companySite = firstVisible(page.locator(SELECTORS.companySiteApply));
  if ((await companySite.count().catch(() => 0)) > 0) {
    const target = linkTarget(await companySite.getAttribute('href', { timeout: LABEL_TIMEOUT_MS }).catch(() => null), page.url());
    if (target?.hostname.toLowerCase() !== INDEED_HOSTS.apply) return companySite;
  }
  const applyNow = firstVisible(page.locator(SELECTORS.applyNow));
  if ((await applyNow.count().catch(() => 0)) === 0) return undefined;
  // Runs in the browser: no named functions here (tsx rewrites them with a helper the page lacks).
  const tag = await applyNow.evaluate((el) => el.tagName.toLowerCase(), undefined, { timeout: LABEL_TIMEOUT_MS }).catch(() => '');
  if (tag !== 'a') return undefined;
  const target = linkTarget(await applyNow.getAttribute('href', { timeout: LABEL_TIMEOUT_MS }).catch(() => null), page.url());
  return target !== undefined && target.protocol === 'https:' && !isIndeedHost(target.hostname, domain) ? applyNow : undefined;
}

/**
 * Opens one company-site job on Indeed (spec 2026-11-08, sections 1 and 2.3). The job page is loaded: a sign-in page or a check
 * ends in `failed` with `stopOpens` (the page is left in front of the owner, and nothing is waited for); `already_applied` when
 * the page reads so; `no_button` when it offers no company-site control. Otherwise that control is pressed, after the step
 * pause, and the company's page that opens is closed once it loads, its address kept as `companyUrl`. Indeed logs the press but
 * does not mark the job applied (seen 2026-11-08), so the job is `opened`, or `marked` should the page read Applied after a
 * reload, and `failed` when the press opened no page. Indeed's own application form is never opened. Any failure but a fatal
 * portal error comes back as `failed`, with one line saying what went wrong.
 */
export async function openIndeedCompanySite(page: Page, job: JobRef, options: IndeedCompanySiteOptions): Promise<CompanySiteOutcome> {
  // The link came from a results page, so it is checked before the browser is pointed at it.
  if (!isIndeedUrl(job.url, options.domain)) return { result: 'failed', detail: 'its link is not an https Indeed address' };
  const tabs = watchTabs(page);
  let keepPage = false;
  try {
    await page.goto(job.url, { waitUntil: 'domcontentloaded', timeout: options.navigationTimeoutMs ?? NAVIGATION_TIMEOUT_MS });
    if (await isLoginPage(page)) {
      keepPage = true;
      return stopOpens('Indeed asked for a sign-in');
    }
    if (await isCheckPage(page)) {
      keepPage = true;
      return stopOpens('Indeed is showing a check');
    }
    // A redirect can still land off Indeed: nothing there is read or pressed.
    if (!isIndeedUrl(page.url(), options.domain)) return { result: 'failed', detail: 'the job page redirected away from Indeed' };
    await page.locator(JOB_PAGE_MARKERS).filter({ visible: true }).first().waitFor({ timeout: MARKER_WAIT_MS }).catch(() => {});
    const state = await detectJobPageState(page, options.domain);
    if (state === 'already_applied') return { result: 'already_applied' };
    if (state === 'can_apply') return { result: 'no_button', detail: 'the job applies on Indeed itself now' };
    const control = state === 'external_apply' ? await companySiteControl(page, options.domain) : undefined;
    if (control === undefined) return { result: 'no_button', detail: 'the job page shows no company-site control' };

    await options.pace?.();
    const press = await pressCompanySiteControl(page, control, (url) => isIndeedUrl(url, options.domain));
    const companyUrl = press.url === undefined ? {} : { companyUrl: press.url };
    const reload = { domain: options.domain, log: options.log, navigationTimeoutMs: options.navigationTimeoutMs };
    if (await confirmAppliedAfterReload(page, job, reload)) return { result: 'marked', ...companyUrl };
    if (press.opened === 'none') return { result: 'failed', detail: 'pressing the company-site control opened no page' };
    return { result: 'opened', ...companyUrl };
  } catch (err) {
    if (err instanceof FatalPortalError) {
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
 * Reads one company-site job's page on Indeed for its description, so the job can be scored (AI_MATCH_COMPANY_SITE_JOBS). The
 * job page is loaded as `openIndeedCompanySite` loads it: a sign-in page or a check comes back with `stop` (the page is left in
 * front of the owner, and nothing is waited for), and a redirect off Indeed is not read. Then its description is read as the
 * apply flow reads it. Nothing on the page is pressed. The job comes back as it was given (Indeed's page adds nothing to it), and
 * any failure but a fatal portal error comes back as `detail`, with nothing read.
 */
export async function readIndeedCompanySiteJob(page: Page, job: JobRef, options: IndeedCompanySiteOptions): Promise<CompanySiteRead> {
  // The link came from a results page, so it is checked before the browser is pointed at it.
  if (!isIndeedUrl(job.url, options.domain)) return { job, detail: 'its link is not an https Indeed address' };
  let keepPage = false;
  try {
    await page.goto(job.url, { waitUntil: 'domcontentloaded', timeout: options.navigationTimeoutMs ?? NAVIGATION_TIMEOUT_MS });
    if (await isLoginPage(page)) {
      keepPage = true;
      return { job, detail: 'Indeed asked for a sign-in', stop: true };
    }
    if (await isCheckPage(page)) {
      keepPage = true;
      return { job, detail: 'Indeed is showing a check', stop: true };
    }
    // A redirect can still land off Indeed: nothing there is read.
    if (!isIndeedUrl(page.url(), options.domain)) return { job, detail: 'the job link left Indeed' };
    await page.locator(JOB_PAGE_MARKERS).filter({ visible: true }).first().waitFor({ timeout: MARKER_WAIT_MS }).catch(() => {});
    const html = await readDescriptionHtml(page);
    if (html === undefined) return { job, detail: 'the page gave no description' };
    return { job, description: { html } };
  } catch (err) {
    if (err instanceof FatalPortalError) {
      keepPage = true;
      throw err;
    }
    return { job, detail: describeFailure(err) };
  } finally {
    if (!keepPage) await page.goto('about:blank').catch(() => {});
  }
}
