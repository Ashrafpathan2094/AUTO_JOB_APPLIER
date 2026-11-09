import type { Locator, Page } from 'playwright';
import { describeFailure } from '../../core/failure-text';
import type { Logger } from '../../core/logger';
import type { JobRef } from '../../core/types';
import { pressCompanySiteControl, watchTabs } from '../naukri/company-site';
import { FatalPortalError, type CompanySiteOutcome } from '../portal';
import { isWellfoundUrl } from './apply';
import { closePopup, openJobPopup, popupJobId, readJobRecord, type JobRecord } from './popup';
import { BEHAVIOUR, SELECTORS, TEXT, WELLFOUND_HOST } from './selectors';
import { isCheckPage } from './session';

/** The most links of a popup that are looked at for the one to the company's site. */
const MAX_LINKS = 200;
/** Longest a label or attribute may take to read. */
const LABEL_TIMEOUT_MS = 2000;

export interface WellfoundCompanySiteOptions {
  log?: Logger;
  /** The pause before Learn more and before the press (WELLFOUND_STEP_DELAY_*). No pause when left out. */
  pace?: () => Promise<void>;
  /** How long a page gets to settle, and the popup's record to arrive. */
  settleMs?: number;
  recordWaitMs?: number;
}

/** A failed open that ends the opens of the run: a page only the owner can deal with, which every later open would meet too. */
const stopOpens = (detail: string): CompanySiteOutcome => ({ result: 'failed', detail, stopOpens: true });

/** Text as one line in lower case, for comparing a popup's title with its record's. */
const comparable = (text: string): string => text.replace(/\s+/g, ' ').trim().toLowerCase();

/** The slug of a job's own address (`/jobs/<id>-<slug>`), for the popup's address, as the apply flow reads it. Empty when it has none. */
function slugOf(job: JobRef): string {
  try {
    const path = new URL(job.url).pathname;
    const prefix = `/jobs/${job.id}-`;
    return path.startsWith(prefix) ? decodeURIComponent(path.slice(prefix.length)) : '';
  } catch {
    return '';
  }
}

/** An http or https address, resolved against `base`; undefined for any other kind of link, or one that does not parse. */
function webAddress(href: string | null | undefined, base?: string): URL | undefined {
  if (href === null || href === undefined || href.trim() === '') return undefined;
  try {
    const url = new URL(href, base);
    return url.protocol === 'https:' || url.protocol === 'http:' ? url : undefined;
  } catch {
    return undefined;
  }
}

/**
 * Whether an address is on Wellfound's own host (wellfound.com or one of its subdomains), by its hostname alone, whatever its
 * scheme: the company's page is any page off it. An address that does not parse is not on it.
 */
function onWellfoundHost(url: string): boolean {
  let host: string;
  try {
    host = new URL(url).hostname.toLowerCase();
  } catch {
    return false;
  }
  return host === WELLFOUND_HOST || host.endsWith(`.${WELLFOUND_HOST}`);
}

/** An address's origin and path, its query string and fragment left aside, for matching a link with `offsiteListingUrl`. */
const originAndPath = (url: URL): string => `${url.origin}${url.pathname}`;

/** A value for a CSS attribute selector, in double quotes, with quotes, backslashes, and line breaks escaped. */
const cssString = (value: string): string =>
  `"${value.replace(/["\\]/g, '\\$&').replace(/[\n\r\f]/g, (c) => `\\${c.charCodeAt(0).toString(16)} `)}"`;

/**
 * The popup's visible link to the company's site: one whose address is the record's `offsiteListingUrl`, origin and path alike
 * (the query string and fragment left aside). No other link will do, not even one on the same host, until a real company-site
 * popup has been seen. Only http and https links count. The link is found again by its exact href, so the one pressed is the
 * one read. Undefined when the popup shows none.
 */
async function companySiteLink(page: Page, target: URL): Promise<Locator | undefined> {
  const links = page.locator(`${SELECTORS.popup} a[href]`).filter({ visible: true });
  const count = Math.min(await links.count().catch(() => 0), MAX_LINKS);
  const wanted = originAndPath(target);
  for (let i = 0; i < count; i += 1) {
    const href = await links.nth(i).getAttribute('href', { timeout: LABEL_TIMEOUT_MS }).catch(() => null);
    const address = webAddress(href, page.url());
    if (href === null || address === undefined || originAndPath(address) !== wanted) continue;
    return page.locator(`${SELECTORS.popup} a[href=${cssString(href)}]`).filter({ visible: true }).first();
  }
  return undefined;
}

/** The popup's title, its h1, on one line; '' when none shows. */
async function popupTitle(page: Page): Promise<string> {
  const title = await page.locator(SELECTORS.popupTitle).filter({ visible: true }).first().innerText({ timeout: LABEL_TIMEOUT_MS }).catch(() => '');
  return title.replace(/\s+/g, ' ').trim();
}

/**
 * Opens the job's popup as the apply flow does (its Learn more on the jobs list, else the list's address naming it) and reads
 * its record. A check or a sign-in page ends the opens; a popup that did not show, or that is not the job's own (its address
 * must name the job, its record must have come, and its title must be the record's), is a failure, with nothing in it touched.
 */
async function openPopup(page: Page, job: JobRef, options: WellfoundCompanySiteOptions): Promise<{ record: JobRecord } | { outcome: CompanySiteOutcome }> {
  const how = await openJobPopup(page, job, slugOf(job));
  if (await isCheckPage(page)) return { outcome: stopOpens('Wellfound is showing a check') };
  if (!isWellfoundUrl(page.url())) return { outcome: { result: 'failed', detail: 'the jobs list redirected away from Wellfound' } };
  if (TEXT.loginPath.test(new URL(page.url()).pathname)) return { outcome: stopOpens('Wellfound asked for a sign-in') };
  if (how === undefined) return { outcome: { result: 'failed', detail: "the job's popup did not open" } };
  await page.waitForTimeout(options.settleMs ?? BEHAVIOUR.settleMs);
  const record = await readJobRecord(page, job.id, options.recordWaitMs);
  const title = await popupTitle(page);
  const ownPopup = popupJobId(page) === job.id && record !== undefined && title !== '' && comparable(title) === comparable(record.title ?? job.title);
  if (!ownPopup || record === undefined) return { outcome: { result: 'failed', detail: "the popup was not this job's own" } };
  return { record };
}

/**
 * Opens one company-site job on Wellfound (spec 2026-11-08, section 2.3; not seen on a real job yet). The job's popup is opened
 * and its record read: `already_applied` when it says applied (or held in Wellfound's Undo window); `no_button` when the posting
 * is closed, when it has no `offsiteListingUrl` (or one on Wellfound's own host), or when the popup shows no visible link to
 * that very address. Otherwise that link is pressed, after the step pause, and the company's page that opens is closed once it
 * loads, its address kept as `companyUrl`. The popup is then opened again from its address, so that its record is the server's
 * word and not the one the page held: `marked` when it now says applied, else `opened` (`failed` when the press opened no
 * page). Nothing else in the popup is pressed or filled. A check or a sign-in page ends in `failed` with `stopOpens` (after the
 * press: `opened` with `stopOpens`), and the page is left in front of the owner. Any failure but a fatal portal error comes
 * back as `failed`, with one line saying what went wrong.
 */
export async function openWellfoundCompanySite(page: Page, job: JobRef, options: WellfoundCompanySiteOptions = {}): Promise<CompanySiteOutcome> {
  // The link was built from the jobs list's data, and is checked before the browser is pointed at it.
  if (!isWellfoundUrl(job.url)) return { result: 'failed', detail: 'its link is not an https Wellfound address' };
  const tabs = watchTabs(page);
  try {
    await options.pace?.();
    const first = await openPopup(page, job, options);
    if ('outcome' in first) return first.outcome;
    const { record } = first;
    if (record.applied || record.held) return { result: 'already_applied' };
    if (record.closed) return { result: 'no_button', detail: 'the posting is closed' };
    if (record.offsiteUrl === undefined) return { result: 'no_button', detail: 'the job applies on Wellfound itself' };
    const target = webAddress(record.offsiteUrl);
    if (target === undefined) return { result: 'no_button', detail: "the record's company-site address is not a web address" };
    if (onWellfoundHost(target.href)) return { result: 'no_button', detail: "the record's company-site address is on Wellfound itself" };
    const link = await companySiteLink(page, target);
    if (link === undefined) return { result: 'no_button', detail: 'the popup shows no link to the company site' };

    await options.pace?.();
    const press = await pressCompanySiteControl(page, link, onWellfoundHost);
    const companyUrl = press.url === undefined ? {} : { companyUrl: press.url };
    // A blank page first, so the popup is loaded from its address and its record comes from the server afresh.
    await page.goto('about:blank').catch(() => {});
    const again = await openPopup(page, job, options);
    if ('record' in again && (again.record.applied || again.record.held)) return { result: 'marked', ...companyUrl };
    const stop = 'outcome' in again && again.outcome.stopOpens === true ? again.outcome : undefined;
    if (press.opened === 'none') {
      return { result: 'failed', detail: 'pressing the link to the company site opened no page', ...(stop ? { stopOpens: true } : {}) };
    }
    return { result: 'opened', ...companyUrl, ...(stop ? { detail: stop.detail, stopOpens: true } : {}) };
  } catch (err) {
    if (err instanceof FatalPortalError) throw err;
    return { result: 'failed', detail: describeFailure(err) };
  } finally {
    await tabs.close();
    // The page is left on Wellfound with the popup closed (a check or a sign-in page stays in front of the owner), or blank
    // when it is on another site's page.
    if (onWellfoundHost(page.url())) await closePopup(page, options.log).catch(() => {});
    else await page.goto('about:blank').catch(() => {});
  }
}
