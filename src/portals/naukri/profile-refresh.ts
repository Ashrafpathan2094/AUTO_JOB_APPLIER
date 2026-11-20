import { mkdir, readdir, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import type { Page, Response } from 'playwright';
import { redact, stripHtml } from '../../core/captures';
import { describeFailure } from '../../core/failure-text';
import type { Logger } from '../../core/logger';
import type { NaukriRefreshFacts, RefreshResult } from '../../storage/profile-refresh-store';
import { AccessDeniedError, isAccessDenied, isCaptchaVisible, isLoginRedirect, SessionLostError } from './page-state';
import { NAUKRI_URLS, PROFILE_SELECTORS } from './selectors';

/** How long the profile page gets to send its account reply, and how long reading that reply's body may take. */
const DASHBOARD_WAIT_MS = 20000;
const DASHBOARD_READ_MS = 5000;
/** How long the headline's edit control gets to show once its widget is in view: the widget loads only then, and late. */
const EDIT_WAIT_MS = 30000;
/** How long the headline's drawer gets to open, and to close after Save. */
const STEP_WAIT_MS = 15000;
/** A pause after the drawer opens or closes, as a person's would be, and for the page to settle. */
const SETTLE_MS = 1500;
/** While the headline widget is not on the page, the page is scrolled down a screen at most this often, with a pause after each. */
const SCROLL_STEPS = 10;
const SCROLL_PAUSE_MS = 700;
/** How long scrolling the widget into view, and reading the page for a copy, may each take. */
const SCROLL_MS = 5000;
const COPY_READ_MS = 5000;
/** The most copies of the page kept from failed steps; the oldest go first. */
const MAX_PAGE_COPIES = 10;
/** A copy's file name: `naukri-` and the time it was made, `YYYYMMDD-HHmmss`, so the names sort by time. */
const COPY_NAME = /^naukri-\d{8}-\d{6}\.html$/;

export interface NaukriRefreshOptions {
  /** Whether to change the resume headline (NAUKRI_REFRESH_HEADLINE); false only opens the profile and reads its figures. */
  changeHeadline: boolean;
  log: Logger;
  now?: () => Date;
  /** Folder for a copy of the page each time a step fails; nothing is kept without it. */
  captureDir?: string;
}

export interface NaukriRefreshOutcome {
  result: Extract<RefreshResult, 'refreshed' | 'visited' | 'unchanged' | 'failed'>;
  detail?: string;
  facts: NaukriRefreshFacts;
}

interface DashboardFigures {
  modified?: string;
  searchAppearances?: number;
  profileViews?: number;
}

/** The account reply's figures: `mod_dt` without its fraction of a second, and the two counters when they are numbers. */
function readDashboard(body: unknown): DashboardFigures | undefined {
  if (body === null || typeof body !== 'object') return undefined;
  const dash = (body as { dashBoard?: unknown }).dashBoard;
  if (dash === null || typeof dash !== 'object') return undefined;
  const fields = dash as Record<string, unknown>;
  const count = (value: unknown): number | undefined => (typeof value === 'number' && Number.isFinite(value) && value >= 0 ? value : undefined);
  const modified = typeof fields.mod_dt === 'string' ? fields.mod_dt.replace(/\.\d+$/, '').trim() : undefined;
  return { modified: modified || undefined, searchAppearances: count(fields.totalSearchAppearancesCount), profileViews: count(fields.profileViewCount) };
}

/** Naukri's `mod_dt` (India time, `YYYY-MM-DD HH:MM:SS`) as milliseconds since 1970, or NaN when it reads otherwise. */
export function naukriTimeMs(text: string): number {
  const match = /^(\d{4}-\d{2}-\d{2})[ T](\d{2}:\d{2}:\d{2})$/.exec(text.trim());
  return match ? Date.parse(`${match[1]}T${match[2]}+05:30`) : NaN;
}

/** Resolves with what `promise` gives, or with undefined once `ms` have passed. */
function within<T>(promise: Promise<T>, ms: number): Promise<T | undefined> {
  let timer: NodeJS.Timeout | undefined;
  const limit = new Promise<undefined>((resolve) => {
    timer = setTimeout(() => resolve(undefined), ms);
  });
  return Promise.race([promise, limit]).finally(() => clearTimeout(timer));
}

/** A step of the refresh that failed. Its message is the step's own line, so the record says which step gave up. */
class RefreshStepError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'RefreshStepError';
  }
}

/**
 * Runs one step of the refresh and, when it fails, throws the step's own line in place of Playwright's: a bare "locator.waitFor:
 * Timeout 15000ms exceeded" does not say which wait gave up. Playwright's first line follows in brackets, for how long the wait
 * was, or why the step failed when it was not a wait.
 */
async function step<T>(line: string, action: () => Promise<T>): Promise<T> {
  try {
    return await action();
  } catch (err) {
    const said = describeFailure(err);
    throw new RefreshStepError(said === '' ? line : `${line} (${said})`);
  }
}

/** `YYYYMMDD-HHmmss` on this computer's clock, for a copy's file name. */
function copyStamp(at: Date): string {
  const two = (value: number): string => String(value).padStart(2, '0');
  return `${at.getFullYear()}${two(at.getMonth() + 1)}${two(at.getDate())}-${two(at.getHours())}${two(at.getMinutes())}${two(at.getSeconds())}`;
}

/**
 * Removes the oldest copies of the page from `dir` until `keep` are left. Only the refresh's own copies count, by their names,
 * which sort by the time they were made; anything else in the folder is left alone.
 */
export async function prunePageCopies(dir: string, keep: number): Promise<void> {
  const copies = (await readdir(dir)).filter((name) => COPY_NAME.test(name)).sort();
  for (const name of copies.slice(0, Math.max(0, copies.length - keep))) await rm(join(dir, name), { force: true });
}

/**
 * Keeps a copy of the page as it was when a step failed, as `<captureDir>/naukri-<YYYYMMDD-HHmmss>.html`: the page's body with
 * scripts and tokens stripped and email addresses and phone numbers masked, as the Indeed captures are, under a line with the
 * page's address (without its query). Only the newest MAX_PAGE_COPIES are kept. Never throws, so a copy that cannot be made
 * never hides the step's own failure; nothing is kept without a folder.
 */
async function keepPageCopy(page: Page, options: NaukriRefreshOptions): Promise<void> {
  const dir = options.captureDir;
  if (!dir) return;
  try {
    // The callback below runs in the browser. Keep named functions out of it: tsx rewrites them with a helper the page lacks.
    const html = await within(page.evaluate(() => document.body?.outerHTML ?? ''), COPY_READ_MS);
    if (html === undefined) throw new Error(`the page could not be read within ${COPY_READ_MS / 1000} seconds`);
    const address = new URL(page.url());
    await mkdir(dir, { recursive: true });
    const file = join(dir, `naukri-${copyStamp((options.now ?? (() => new Date()))())}.html`);
    await writeFile(file, redact(`<!-- ${address.origin}${address.pathname} -->\n${stripHtml(html)}`), 'utf8');
    options.log.info(`naukri refresh: saved a copy of the page to ${file} for inspection`);
    await prunePageCopies(dir, MAX_PAGE_COPIES);
  } catch (err) {
    options.log.debug(`naukri refresh: could not save a copy of the page (${describeFailure(err)})`);
  }
}

/**
 * Opens the profile page and resolves with the figures of the account reply its own scripts fetch. The wait starts before the
 * navigation, so the reply cannot slip past it, and reading its body is bounded too. Throws SessionLostError when Naukri sends
 * the browser to its login page or shows a captcha, AccessDeniedError when it refuses the browser, and `line` when the page
 * does not open.
 */
async function openProfile(page: Page, log: Logger, line: string): Promise<DashboardFigures | undefined> {
  await step(line, () => page.goto('about:blank'));
  const reply = page
    .waitForResponse((response: Response) => new URL(response.url()).pathname.endsWith(NAUKRI_URLS.dashboardApiPathSuffix) && response.status() === 200, {
      timeout: DASHBOARD_WAIT_MS,
    })
    .then((response) => within(response.json() as Promise<unknown>, DASHBOARD_READ_MS))
    .then(readDashboard)
    .catch((err: unknown) => {
      log.debug(`naukri refresh: no account reply from the profile page (${describeFailure(err)})`);
      return undefined;
    });
  await step(line, () => page.goto(NAUKRI_URLS.profilePage, { waitUntil: 'domcontentloaded' }));
  if (isLoginRedirect(page.url())) throw new SessionLostError('login');
  if (await isAccessDenied(page)) throw new AccessDeniedError();
  if (await isCaptchaVisible(page)) throw new SessionLostError('captcha');
  return reply;
}

/** Text with its runs of spaces and line breaks made one space, for comparing the headline shown with the one in the box. */
const oneLine = (text: string): string => text.replace(/\s+/g, ' ').trim();

/**
 * What the refresh does to the headline: a full stop added at its end, or, when it ends with one full stop (as after the last
 * refresh), that full stop taken away; so the headline alternates between two versions that read the same. Undefined, with
 * the reason, when neither can be done: a headline ending in more than one full stop (an ellipsis is left alone), or one already
 * at the box's limit with nothing to take away.
 */
export function toggledHeadline(
  headline: string,
  maxLength: number,
): { text: string; change: 'added_full_stop' | 'removed_full_stop' } | { problem: string } {
  const trimmed = headline.replace(/\s+$/, '');
  if (/\.\.$/.test(trimmed)) return { problem: 'your resume headline ends with more than one full stop, which the refresh leaves alone; end it with a word or a single full stop' };
  if (trimmed.endsWith('.')) return { text: trimmed.slice(0, -1).replace(/\s+$/, ''), change: 'removed_full_stop' };
  if (trimmed.length + 1 <= maxLength) return { text: `${trimmed}.`, change: 'added_full_stop' };
  return { problem: `your resume headline is at Naukri's ${maxLength}-character limit; shorten it by one character so the refresh can add a full stop` };
}

/**
 * Brings the resume-headline widget into view, as Naukri loads it only once it is scrolled to. While it is not on the page yet,
 * the page is scrolled down a screen at a time, so the sections above it load and it comes. Never throws: a widget that does
 * not come is left to the wait for its edit control, which names the step.
 */
async function bringHeadlineIntoView(page: Page, log: Logger): Promise<void> {
  const widget = page.locator(PROFILE_SELECTORS.headlineWidget).first();
  const onPage = async (): Promise<boolean> => (await widget.count().catch(() => 0)) > 0;
  for (let n = 0; n < SCROLL_STEPS && !(await onPage()); n += 1) {
    // The callback below runs in the browser. Keep named functions out of it: tsx rewrites them with a helper the page lacks.
    await page.evaluate(() => window.scrollBy(0, Math.round(window.innerHeight * 0.8))).catch(() => undefined);
    await page.waitForTimeout(SCROLL_PAUSE_MS).catch(() => undefined);
  }
  if (!(await onPage())) {
    log.debug(`naukri refresh: the resume headline widget was not on the page after ${SCROLL_STEPS} scrolls down it`);
    return;
  }
  // The callback below runs in the browser. Keep named functions out of it: tsx rewrites them with a helper the page lacks.
  await widget
    .evaluate((element) => element.scrollIntoView({ block: 'center' }), undefined, { timeout: SCROLL_MS })
    .catch((err: unknown) => log.debug(`naukri refresh: could not scroll the resume headline widget into view (${describeFailure(err)})`));
}

/**
 * Edits the resume headline and saves it. The headline the page shows is read first; the drawer's box must hold the same
 * text when it opens (anything typed into the window while the refresh runs would show as a difference, and nothing is saved
 * then), and must hold exactly the new text just before Save is pressed. Throws, with a line for the owner, when a step does
 * not match; and with the step's own line when one does not show, cannot be done, or the drawer stays open after Save.
 */
async function saveToggledHeadline(page: Page, log: Logger): Promise<'added_full_stop' | 'removed_full_stop'> {
  await bringHeadlineIntoView(page, log);
  const edit = page.locator(PROFILE_SELECTORS.headlineEdit).first();
  await step("the headline's edit control did not show", () => edit.waitFor({ state: 'visible', timeout: EDIT_WAIT_MS }));
  const shownText = await page
    .locator(PROFILE_SELECTORS.headlineShown)
    .first()
    .textContent({ timeout: 3000 })
    .catch(() => null);
  await step("the headline's edit control could not be pressed", () => edit.click());
  const box = page.locator(PROFILE_SELECTORS.headlineBox).first();
  const close = async (): Promise<void> => {
    await page.locator(PROFILE_SELECTORS.headlineClose).first().click({ timeout: 3000 }).catch(() => undefined);
  };
  const readBox = (): Promise<string> => step('the headline box could not be read', () => box.inputValue());
  await step('the headline box did not open', () => box.waitFor({ state: 'visible', timeout: STEP_WAIT_MS }));
  await page.waitForTimeout(SETTLE_MS);
  const current = await readBox();
  if (current.trim() === '') {
    await close();
    throw new Error('the resume headline is empty; write one on Naukri first');
  }
  if (shownText === null) {
    log.debug('naukri refresh: the profile page did not show the headline outside the drawer, so the box is not compared with it');
  } else if (oneLine(shownText) !== oneLine(current)) {
    await close();
    throw new Error('the headline box held something other than the headline the page shows (was something typed into the window?), so nothing was saved');
  }
  const limit = Number(await step('the headline box could not be read', () => box.getAttribute('maxlength'))) || 250;
  const planned = toggledHeadline(current, limit);
  if ('problem' in planned) {
    await close();
    throw new Error(planned.problem);
  }
  await step('the headline box could not be filled', () => box.fill(planned.text));
  // Checked again at the last moment: nothing may have been typed into the box since it was filled.
  if ((await readBox()) !== planned.text) {
    await close();
    throw new Error('the headline box did not hold the change just before Save (was something typed into the window?), so nothing was saved');
  }
  await step("the headline's Save could not be pressed", () => page.locator(PROFILE_SELECTORS.headlineSave).first().click());
  // The drawer closes once Naukri has taken the save; one still open means it refused (a rule on the headline, say).
  await step('the headline box did not close after Save', () =>
    page.locator(`${PROFILE_SELECTORS.headlineDrawer} textarea`).first().waitFor({ state: 'hidden', timeout: STEP_WAIT_MS }),
  );
  log.debug(`naukri refresh: headline saved (${planned.change.replace(/_/g, ' ')})`);
  await page.waitForTimeout(SETTLE_MS);
  return planned.change;
}

/**
 * Refreshes the Naukri profile: reads when Naukri last recorded a change to it, saves the resume headline with a full stop
 * added or taken away (unless `changeHeadline` is off), and reads the time again. The refresh counts only when Naukri's time
 * moved past the one read before, or, when that first read was missed, reads as no earlier than this refresh. Nothing personal
 * is returned: not the headline, only what was done to it. Throws SessionLostError and AccessDeniedError as the profile page
 * does, and the step's own line when the page does not open; any other failure comes back as `failed` with one line on it.
 * A step that fails leaves a copy of the page in `captureDir`.
 */
export async function refreshNaukriProfile(page: Page, options: NaukriRefreshOptions): Promise<NaukriRefreshOutcome> {
  const { log } = options;
  const startedMs = (options.now ?? (() => new Date()))().getTime();
  // A step that fails leaves a copy of the page behind, so its cause can be studied; the failure itself goes on as before.
  const keepingCopy = async <T>(work: () => Promise<T>): Promise<T> => {
    try {
      return await work();
    } catch (err) {
      if (err instanceof RefreshStepError) await keepPageCopy(page, options);
      throw err;
    }
  };
  const before = await keepingCopy(() => openProfile(page, log, 'the profile page did not open'));
  const facts: NaukriRefreshFacts = {
    modifiedBefore: before?.modified,
    searchAppearances: before?.searchAppearances,
    profileViews: before?.profileViews,
  };
  if (!options.changeHeadline) {
    facts.headline = 'not_changed';
    return { result: 'visited', facts };
  }
  try {
    facts.headline = await keepingCopy(() => saveToggledHeadline(page, log));
  } catch (err) {
    if (err instanceof SessionLostError || err instanceof AccessDeniedError) throw err;
    facts.headline = 'not_changed';
    return { result: 'failed', detail: describeFailure(err), facts };
  }
  const after = await keepingCopy(() => openProfile(page, log, 'the headline was saved, but the profile page did not open again to check it'));
  facts.modifiedAfter = after?.modified;
  if (after?.searchAppearances !== undefined) facts.searchAppearances = after.searchAppearances;
  if (after?.profileViews !== undefined) facts.profileViews = after.profileViews;
  if (facts.modifiedAfter === undefined) {
    return { result: 'unchanged', detail: 'the headline was saved, but the profile page did not say when the profile last changed', facts };
  }
  const moved =
    facts.modifiedBefore !== undefined
      ? facts.modifiedAfter !== facts.modifiedBefore
      : naukriTimeMs(facts.modifiedAfter) >= startedMs - 60_000;
  if (!moved) return { result: 'unchanged', detail: "the headline was saved, but Naukri kept the profile's last-change time", facts };
  return { result: 'refreshed', facts };
}
