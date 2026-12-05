import { mkdir, readdir, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import type { Page, Response } from 'playwright';
import { redact, stripHtml } from '../../core/captures';
import { redactContacts } from '../../core/contacts';
import { describeFailure } from '../../core/failure-text';
import type { Logger } from '../../core/logger';
import { pause, SMALL_PAUSE } from '../../runner/delays';
import type { NaukriRefreshFacts, RefreshResult } from '../../storage/profile-refresh-store';
import { AccessDeniedError, isAccessDenied, isCaptchaVisible, isLoginRedirect, SessionLostError } from './page-state';
import { NAUKRI_URLS, PROFILE_LAYOUT_ORDER, PROFILE_LAYOUTS, type HeadlineSelectors } from './selectors';

type ProfileLayout = keyof typeof PROFILE_LAYOUTS;

/** How long the profile page gets to send its account reply, and how long reading that reply's body may take. */
const DASHBOARD_WAIT_MS = 20000;
const DASHBOARD_READ_MS = 5000;
/** How long the profile page gets to load, each time it is opened. */
const PAGE_LOAD_MS = 30000;
/** How long the page gets to show either layout's headline section, and then that section's edit control. */
const LAYOUT_WAIT_MS = 30000;
const EDIT_WAIT_MS = 30000;
/** How long the headline's box gets to open, Save to turn on, the box to close after Save, and each press or read in it. */
const STEP_WAIT_MS = 15000;
/** A pause after the box opens or closes, as a person's would be, and for the page to settle. */
const SETTLE_MS = 1500;
/** How long reading the headline the page shows may take. */
const SHOWN_READ_MS = 3000;
/** How long a box that opened empty is read again, and how often, for its text to arrive. */
const BOX_TEXT_WAIT_MS = 5000;
const BOX_TEXT_POLL_MS = 250;
/**
 * While neither layout's headline section is on the page, the page is looked at again every SCROLL_PAUSE_MS, and scrolled down
 * a screen before each of the first SCROLL_STEPS looks, in case a section is drawn only once it is scrolled to.
 */
const SCROLL_STEPS = 10;
const SCROLL_PAUSE_MS = 700;
/** How long scrolling the section into view, and reading the page for a copy, may each take. */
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
  /** Waits the site's step pace (NAUKRI_STEP_DELAY_*) before the headline's Save is pressed. Optional. */
  pace?: () => Promise<void>;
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
 * Runs one step of the refresh, giving it `waitMs`, and when it fails throws the step's own line in place of Playwright's: a
 * bare "locator.waitFor: Timeout 15000ms exceeded" does not say which wait gave up. A timeout reads as the line and how long
 * the step had (`... did not show within 30 seconds`); any other failure as the line, a colon, and the error's first line.
 */
async function step<T>(line: string, waitMs: number, action: (timeout: number) => Promise<T>): Promise<T> {
  try {
    return await action(waitMs);
  } catch (err) {
    // Playwright's timeouts are errors named TimeoutError.
    if (err instanceof Error && err.name === 'TimeoutError') throw new RefreshStepError(`${line} within ${waitMs / 1000} seconds`);
    const said = describeFailure(err);
    throw new RefreshStepError(said === '' ? line : `${line}: ${said}`);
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

/** A page copy's text with its contact details masked: the Indeed captures' masking, then the wider one of `redactContacts`. */
export function maskCopy(text: string): string {
  return redactContacts(redact(text));
}

/**
 * Keeps a copy of the page as it was when a step failed, as `<captureDir>/naukri-<YYYYMMDD-HHmmss>.html`: the page's body with
 * scripts and tokens stripped and email addresses and phone numbers masked, under a line with the page's address (without its
 * query). The masking is the Indeed captures' and, after it, the one for text that may hold contact details, which also takes
 * numbers written with spaces or dashes, as the profile page shows the owner's own. A browser on no web page (a first load
 * that failed leaves `about:blank`) leaves no copy. Only the newest MAX_PAGE_COPIES are kept. Never throws, so a copy that
 * cannot be made never hides the step's own failure; nothing is kept without a folder.
 */
async function keepPageCopy(page: Page, options: NaukriRefreshOptions): Promise<void> {
  const dir = options.captureDir;
  if (!dir) return;
  try {
    const address = new URL(page.url());
    if (address.protocol !== 'https:' && address.protocol !== 'http:') {
      options.log.debug(`naukri refresh: no copy of the page kept, as the browser is on no web page (${address.protocol})`);
      return;
    }
    // The callback below runs in the browser. Keep named functions out of it: tsx rewrites them with a helper the page lacks.
    const html = await within(page.evaluate(() => document.body?.outerHTML ?? ''), COPY_READ_MS);
    if (html === undefined) throw new Error(`the page could not be read within ${COPY_READ_MS / 1000} seconds`);
    await mkdir(dir, { recursive: true });
    const file = join(dir, `naukri-${copyStamp((options.now ?? (() => new Date()))())}.html`);
    await writeFile(file, maskCopy(`<!-- ${address.origin}${address.pathname} -->\n${stripHtml(html)}`), 'utf8');
    options.log.info(`naukri refresh: saved a copy of the page to ${file} for inspection`);
    await prunePageCopies(dir, MAX_PAGE_COPIES);
  } catch (err) {
    options.log.debug(`naukri refresh: could not save a copy of the page (${describeFailure(err)})`);
  }
}

/**
 * Throws SessionLostError when the browser is on Naukri's login page or a captcha shows, and AccessDeniedError when Naukri
 * refuses the browser: what can stand in place of the profile page.
 */
async function throwUnlessProfilePage(page: Page): Promise<void> {
  if (isLoginRedirect(page.url())) throw new SessionLostError('login');
  if (await isAccessDenied(page)) throw new AccessDeniedError();
  if (await isCaptchaVisible(page)) throw new SessionLostError('captcha');
}

/**
 * Opens the profile page and resolves with the figures of the account reply its own scripts fetch. The wait starts before the
 * navigation, so the reply cannot slip past it, and reading its body is bounded too. Throws SessionLostError when Naukri sends
 * the browser to its login page or shows a captcha, AccessDeniedError when it refuses the browser, and `line` when the page
 * does not open.
 */
async function openProfile(page: Page, log: Logger, line: string): Promise<DashboardFigures | undefined> {
  await step(line, PAGE_LOAD_MS, (timeout) => page.goto('about:blank', { timeout }));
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
  await step(line, PAGE_LOAD_MS, (timeout) => page.goto(NAUKRI_URLS.profilePage, { waitUntil: 'domcontentloaded', timeout }));
  await throwUnlessProfilePage(page);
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

/** The lines of steps that are not a wait: each is a failed step of its own, so a copy of the page is kept. */
const WINDOW_CLOSED = 'the browser window was closed while the refresh looked for the headline';
const SHOWN_UNREADABLE = 'the profile page did not show the headline outside its box, so nothing was typed';
const BOX_CHANGED = 'the headline box changed before the refresh typed anything, so nothing was saved';
/** The detail of a refresh whose reloaded page shows a headline that is neither the one saved nor the one before it. */
const OTHER_HEADLINE_SHOWN = 'Naukri shows a headline that is not the one the refresh saved: open your profile and check it';

/**
 * Finds which of its two layouts Naukri served the profile page in, by which one's marker is on the page, and brings that
 * layout's headline section into view. While neither marker is there, the page is looked at again every SCROLL_PAUSE_MS for
 * LAYOUT_WAIT_MS in all, and scrolled down a screen before each of the first SCROLL_STEPS looks. At each look the old layout
 * comes first (see PROFILE_LAYOUT_ORDER). Throws WINDOW_CLOSED when the window is closed during the search (a closed page
 * makes every look come back empty at once); SessionLostError or AccessDeniedError when, after all the looks, the browser is on
 * a login page, a captcha, or Naukri's refusal, as on opening the page; and the step's own line when neither layout shows.
 */
async function findHeadlineLayout(page: Page, log: Logger): Promise<ProfileLayout> {
  // One look at the page. A look that fails for any other reason (the page between two loads, say) counts as finding nothing.
  const look = async <T>(action: () => Promise<T>, nothing: T): Promise<T> => {
    if (page.isClosed()) throw new RefreshStepError(WINDOW_CLOSED);
    try {
      return await action();
    } catch {
      // A closed page, window, or browser shows as page.isClosed().
      if (page.isClosed()) throw new RefreshStepError(WINDOW_CLOSED);
      return nothing;
    }
  };
  for (let n = 0; ; n += 1) {
    for (const layout of PROFILE_LAYOUT_ORDER) {
      const selectors = PROFILE_LAYOUTS[layout];
      if ((await look(() => page.locator(selectors.marker).first().count(), 0)) === 0) continue;
      // The callback below runs in the browser. Keep named functions out of it: tsx rewrites them with a helper the page lacks.
      await page
        .locator(selectors.section)
        .first()
        .evaluate((element) => element.scrollIntoView({ block: 'center' }), undefined, { timeout: SCROLL_MS })
        .catch((err: unknown) => log.debug(`naukri refresh: could not scroll the resume headline section into view (${describeFailure(err)})`));
      log.debug(`naukri refresh: the profile page is in its ${layout} layout`);
      return layout;
    }
    if (n * SCROLL_PAUSE_MS >= LAYOUT_WAIT_MS) {
      // A login page, a check, or a refusal in place of the profile is no fault of the layouts, and is said as it is.
      await throwUnlessProfilePage(page);
      throw new RefreshStepError(`neither of Naukri's two profile page layouts showed its headline within ${LAYOUT_WAIT_MS / 1000} seconds`);
    }
    if (n < SCROLL_STEPS) {
      // The callback below runs in the browser. Keep named functions out of it: tsx rewrites them with a helper the page lacks.
      await look(() => page.evaluate(() => window.scrollBy(0, Math.round(window.innerHeight * 0.8))), undefined);
    }
    await look(() => page.waitForTimeout(SCROLL_PAUSE_MS), undefined);
  }
}

/**
 * How far the headline's edit got, filled in as it goes, so that what comes after it knows what was tried. The two texts are
 * the owner's headline: they are compared within this file and never leave it, in a record or a log line.
 */
interface HeadlineEdit {
  /** The headline as the box held it when it opened, and the text planned in its place. */
  before?: string;
  planned?: string;
  change?: 'added_full_stop' | 'removed_full_stop';
  /** True once Save has been pressed: from then on the change may have been saved, whatever fails after it. */
  savePressed: boolean;
}

/** The headline as the page shows it outside its box, in the layout of `selectors`; null when it cannot be read. */
function readShownHeadline(page: Page, selectors: HeadlineSelectors): Promise<string | null> {
  return page
    .locator(selectors.shown)
    .first()
    .textContent({ timeout: SHOWN_READ_MS })
    .catch(() => null);
}

/**
 * Edits the resume headline and saves it, with the selectors of the layout the page is in, recording in `edit` what it does.
 * Nothing is typed unless every check passes: the page shows the headline outside its box; the box's text does not change at
 * all between its opening and the moment before typing; it then reads as the headline the page shows; and it holds exactly the
 * new text just before Save is pressed. Anything typed into the window while the refresh runs shows as a difference, and nothing
 * is saved then. Throws, with a line for the owner, when a check fails, and with the step's own line when a step does not show,
 * cannot be done, or the box stays open after Save.
 */
async function saveToggledHeadline(
  page: Page,
  log: Logger,
  selectors: HeadlineSelectors,
  edit: HeadlineEdit,
  pace?: () => Promise<void>,
): Promise<'added_full_stop' | 'removed_full_stop'> {
  const editControl = page.locator(selectors.edit).first();
  await step("the headline's edit control did not show", EDIT_WAIT_MS, (timeout) => editControl.waitFor({ state: 'visible', timeout }));
  // Everything typed is checked against the headline the page shows, so without it the box is not even opened.
  const shownText = await readShownHeadline(page, selectors);
  if (shownText === null) throw new RefreshStepError(SHOWN_UNREADABLE);
  await pause(SMALL_PAUSE);
  await step("the headline's edit control could not be pressed", STEP_WAIT_MS, (timeout) => editControl.click({ timeout }));
  const box = page.locator(selectors.box).first();
  // Leaves the box without saving: its close control where the layout has one, else Escape pressed in the box.
  const close = async (): Promise<void> => {
    const leaving = selectors.close === undefined ? box.press('Escape', { timeout: 3000 }) : page.locator(selectors.close).first().click({ timeout: 3000 });
    await leaving.catch(() => undefined);
  };
  const readBox = (): Promise<string> => step('the headline box could not be read', STEP_WAIT_MS, (timeout) => box.inputValue({ timeout }));
  await step('the headline box did not open', STEP_WAIT_MS, (timeout) => box.waitFor({ state: 'visible', timeout }));
  // The box's text as it opened. A box can show a moment before its text arrives, so an empty box is read again for a while.
  let opened = await readBox();
  for (let waited = 0; opened === '' && waited < BOX_TEXT_WAIT_MS; waited += BOX_TEXT_POLL_MS) {
    await page.waitForTimeout(BOX_TEXT_POLL_MS).catch(() => undefined);
    opened = await readBox();
  }
  const limit = Number(await step('the headline box could not be read', STEP_WAIT_MS, (timeout) => box.getAttribute('maxlength', { timeout }))) || 250;
  await page.waitForTimeout(SETTLE_MS).catch(() => undefined);
  // Before the read below, never between it and the typing, so the check still covers everything up to the fill.
  await pause(SMALL_PAUSE);
  // Read again just before typing, with nothing awaited between this read and the typing: any change at all since the box
  // opened, a space or a line break included, was typed by someone, so nothing is typed or saved.
  const current = await readBox();
  if (current !== opened) {
    await close();
    throw new RefreshStepError(BOX_CHANGED);
  }
  if (current.trim() === '') {
    await close();
    throw new Error('the resume headline is empty; write one on Naukri first');
  }
  if (oneLine(shownText) !== oneLine(current)) {
    await close();
    throw new Error('the headline box held something other than the headline the page shows (was something typed into the window?), so nothing was saved');
  }
  const planned = toggledHeadline(current, limit);
  if ('problem' in planned) {
    await close();
    throw new Error(planned.problem);
  }
  edit.before = current;
  edit.planned = planned.text;
  edit.change = planned.change;
  await step('the headline box could not be filled', STEP_WAIT_MS, (timeout) => box.fill(planned.text, { timeout }));
  // On the new layout Save turns on only once the text has changed, and is busy while it saves.
  await step("the headline's Save did not turn on", STEP_WAIT_MS, (timeout) => page.locator(selectors.saveReady).first().waitFor({ state: 'visible', timeout }));
  // The step pace comes before the last check below, never between it and the press, so the check still covers the wait.
  await pace?.();
  // Checked again at the last moment, after every wait: nothing may have been typed into the box since it was filled. Nothing
  // is awaited between this check and the press of Save but the press itself.
  const save = page.locator(selectors.save).first();
  if ((await readBox()) !== planned.text) {
    await close();
    throw new Error('the headline box did not hold the change just before Save (was something typed into the window?), so nothing was saved');
  }
  await step("the headline's Save could not be pressed", STEP_WAIT_MS, (timeout) => save.click({ timeout }));
  edit.savePressed = true;
  // The box has closed after every save seen on both layouts. One still open may mean Naukri refused the save, or is slow to
  // take it, so the change may have gone through: the record says so (see refreshNaukriProfile).
  await step('the headline box did not close after Save', STEP_WAIT_MS, (timeout) => page.locator(selectors.open).first().waitFor({ state: 'hidden', timeout }));
  log.debug(`naukri refresh: headline saved (${planned.change.replace(/_/g, ' ')})`);
  await page.waitForTimeout(SETTLE_MS).catch(() => undefined);
  return planned.change;
}

/**
 * Reads the headline back from the reloaded profile page, in whichever layout it came in, and says whether Naukri shows a
 * headline that is neither the one saved nor the one before it (compared as the box is compared with the page: runs of spaces
 * and line breaks count as one space). Showing the one before the save, or nothing readable, changes nothing: the profile's
 * last-change time is the proof of a save. Never throws.
 */
async function showsOtherHeadline(page: Page, log: Logger, edit: HeadlineEdit): Promise<boolean> {
  if (edit.before === undefined || edit.planned === undefined) return false;
  let shown: string | null = null;
  try {
    shown = await readShownHeadline(page, PROFILE_LAYOUTS[await findHeadlineLayout(page, log)]);
  } catch (err) {
    log.debug(`naukri refresh: the reloaded profile page could not be looked at for the headline (${describeFailure(err)})`);
  }
  if (shown === null) {
    log.debug('naukri refresh: the reloaded profile page did not show the headline, so it was not read back');
    return false;
  }
  if (oneLine(shown) === oneLine(edit.planned)) {
    log.debug('naukri refresh: the reloaded profile page shows the headline saved');
    return false;
  }
  if (oneLine(shown) === oneLine(edit.before)) {
    log.debug('naukri refresh: the reloaded profile page still shows the headline as it was before the save');
    return false;
  }
  return true;
}

/**
 * Refreshes the Naukri profile: reads when Naukri last recorded a change to it, saves the resume headline with a full stop
 * added or taken away (unless `changeHeadline` is off) on whichever layout of the profile page Naukri served, saying which in
 * `facts.profileLayout`, and reads the time again. The refresh counts only when Naukri's time moved past the one read before,
 * or, when that first read was missed, reads as no earlier than this refresh; and the reloaded page must not show a headline
 * that is neither the one saved nor the one before it. Nothing personal is returned: not the headline, only what was done to
 * it. Throws SessionLostError and AccessDeniedError as the profile page does, and the step's own line when the page does not
 * open the first time; any other failure, the page not opening again after Save included, comes back as `failed` with one line
 * on it and the facts read so far, the change tried among them once Save was pressed. A step that fails leaves a copy of the
 * page in `captureDir`.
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
  const edit: HeadlineEdit = { savePressed: false };
  try {
    const layout = await keepingCopy(() => findHeadlineLayout(page, log));
    facts.profileLayout = layout;
    facts.headline = await keepingCopy(() => saveToggledHeadline(page, log, PROFILE_LAYOUTS[layout], edit, options.pace));
  } catch (err) {
    if (err instanceof SessionLostError || err instanceof AccessDeniedError) throw err;
    // Once Save was pressed the change may have gone through, whatever failed after it, so the record keeps the change tried.
    if (edit.savePressed && edit.change !== undefined) {
      facts.headline = edit.change;
      return { result: 'failed', detail: `${describeFailure(err)}; the change may have been saved`, facts };
    }
    facts.headline = 'not_changed';
    return { result: 'failed', detail: describeFailure(err), facts };
  }
  // A page that does not open again still leaves a record with the layout and the change that may have been saved.
  let after: DashboardFigures | undefined;
  try {
    after = await keepingCopy(() => openProfile(page, log, 'the headline was saved, but the profile page did not open again'));
  } catch (err) {
    if (err instanceof SessionLostError || err instanceof AccessDeniedError) throw err;
    return { result: 'failed', detail: describeFailure(err), facts };
  }
  facts.modifiedAfter = after?.modified;
  if (after?.searchAppearances !== undefined) facts.searchAppearances = after.searchAppearances;
  if (after?.profileViews !== undefined) facts.profileViews = after.profileViews;
  if (await showsOtherHeadline(page, log, edit)) return { result: 'failed', detail: OTHER_HEADLINE_SHOWN, facts };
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
