import type { Page, Response } from 'playwright';
import { describeFailure } from '../../core/failure-text';
import type { Logger } from '../../core/logger';
import type { NaukriRefreshFacts, RefreshResult } from '../../storage/profile-refresh-store';
import { AccessDeniedError, isAccessDenied, isCaptchaVisible, isLoginRedirect, SessionLostError } from './page-state';
import { NAUKRI_URLS, PROFILE_SELECTORS } from './selectors';

/** How long the profile page gets to send its account reply, and how long reading that reply's body may take. */
const DASHBOARD_WAIT_MS = 20000;
const DASHBOARD_READ_MS = 5000;
/** How long the headline widget, its drawer, and the drawer's closing after Save each get. */
const STEP_WAIT_MS = 15000;
/** A pause after the drawer opens or closes, as a person's would be, and for the page to settle. */
const SETTLE_MS = 1500;

export interface NaukriRefreshOptions {
  /** Whether to change the resume headline (NAUKRI_REFRESH_HEADLINE); false only opens the profile and reads its figures. */
  changeHeadline: boolean;
  log: Logger;
  now?: () => Date;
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

/**
 * Opens the profile page and resolves with the figures of the account reply its own scripts fetch. The wait starts before the
 * navigation, so the reply cannot slip past it, and reading its body is bounded too. Throws SessionLostError when Naukri sends
 * the browser to its login page or shows a captcha, and AccessDeniedError when it refuses the browser.
 */
async function openProfile(page: Page, log: Logger): Promise<DashboardFigures | undefined> {
  await page.goto('about:blank');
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
  await page.goto(NAUKRI_URLS.profilePage, { waitUntil: 'domcontentloaded' });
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
 * Edits the resume headline and saves it. The headline the page shows is read first; the drawer's box must hold the same
 * text when it opens (anything typed into the window while the refresh runs would show as a difference, and nothing is saved
 * then), and must hold exactly the new text just before Save is pressed. Throws, with a line for the owner, when any step
 * does not show, does not match, or the drawer stays open after Save.
 */
async function saveToggledHeadline(page: Page, log: Logger): Promise<'added_full_stop' | 'removed_full_stop'> {
  const edit = page.locator(PROFILE_SELECTORS.headlineEdit).first();
  await edit.waitFor({ state: 'visible', timeout: STEP_WAIT_MS });
  const shownText = await page
    .locator(PROFILE_SELECTORS.headlineShown)
    .first()
    .textContent({ timeout: 3000 })
    .catch(() => null);
  await edit.click();
  const box = page.locator(PROFILE_SELECTORS.headlineBox).first();
  const close = async (): Promise<void> => {
    await page.locator(PROFILE_SELECTORS.headlineClose).first().click({ timeout: 3000 }).catch(() => undefined);
  };
  await box.waitFor({ state: 'visible', timeout: STEP_WAIT_MS });
  await page.waitForTimeout(SETTLE_MS);
  const current = await box.inputValue();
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
  const limit = Number(await box.getAttribute('maxlength')) || 250;
  const planned = toggledHeadline(current, limit);
  if ('problem' in planned) {
    await close();
    throw new Error(planned.problem);
  }
  await box.fill(planned.text);
  // Checked again at the last moment: nothing may have been typed into the box since it was filled.
  if ((await box.inputValue()) !== planned.text) {
    await close();
    throw new Error('the headline box did not hold the change just before Save (was something typed into the window?), so nothing was saved');
  }
  await page.locator(PROFILE_SELECTORS.headlineSave).first().click();
  // The drawer closes once Naukri has taken the save; one still open means it refused (a rule on the headline, say).
  await page
    .locator(`${PROFILE_SELECTORS.headlineDrawer} textarea`)
    .first()
    .waitFor({ state: 'hidden', timeout: STEP_WAIT_MS })
    .catch(() => {
      throw new Error('the headline drawer stayed open after Save, so Naukri did not take it');
    });
  log.debug(`naukri refresh: headline saved (${planned.change.replace(/_/g, ' ')})`);
  await page.waitForTimeout(SETTLE_MS);
  return planned.change;
}

/**
 * Refreshes the Naukri profile: reads when Naukri last recorded a change to it, saves the resume headline with a full stop
 * added or taken away (unless `changeHeadline` is off), and reads the time again. The refresh counts only when Naukri's time
 * moved past the one read before, or, when that first read was missed, reads as no earlier than this refresh. Nothing personal
 * is returned: not the headline, only what was done to it. Throws SessionLostError and AccessDeniedError as the profile page
 * does; any other failure comes back as `failed` with one line on it.
 */
export async function refreshNaukriProfile(page: Page, options: NaukriRefreshOptions): Promise<NaukriRefreshOutcome> {
  const { log } = options;
  const startedMs = (options.now ?? (() => new Date()))().getTime();
  const before = await openProfile(page, log);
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
    facts.headline = await saveToggledHeadline(page, log);
  } catch (err) {
    if (err instanceof SessionLostError || err instanceof AccessDeniedError) throw err;
    facts.headline = 'not_changed';
    return { result: 'failed', detail: describeFailure(err), facts };
  }
  const after = await openProfile(page, log);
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
