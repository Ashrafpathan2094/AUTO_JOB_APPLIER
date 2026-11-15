import type { Page, Response } from 'playwright';
import { describeFailure } from '../../core/failure-text';
import type { Logger } from '../../core/logger';
import type { NaukriRefreshFacts, RefreshResult } from '../../storage/profile-refresh-store';
import { AccessDeniedError, isAccessDenied, isLoginRedirect, SessionLostError } from './page-state';
import { NAUKRI_URLS, PROFILE_SELECTORS } from './selectors';

/** How long the profile page gets to send its account reply. */
const DASHBOARD_WAIT_MS = 20000;
/** How long the headline widget, its drawer, and the drawer's closing after Save each get. */
const STEP_WAIT_MS = 15000;
/** A pause after the drawer opens or closes, as a person's would be, and for the page to settle. */
const SETTLE_MS = 1500;

export interface NaukriRefreshOptions {
  /** Whether to change the resume headline (NAUKRI_REFRESH_HEADLINE); false only opens the profile and reads its figures. */
  changeHeadline: boolean;
  log: Logger;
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

/**
 * Opens the profile page and resolves with the figures of the account reply its own scripts fetch. The wait starts before the
 * navigation, so the reply cannot slip past it. Throws SessionLostError when Naukri sends the browser to its login page, and
 * AccessDeniedError when it refuses the browser.
 */
async function openProfile(page: Page, log: Logger): Promise<DashboardFigures | undefined> {
  await page.goto('about:blank');
  const reply = page
    .waitForResponse((response: Response) => new URL(response.url()).pathname.endsWith(NAUKRI_URLS.dashboardApiPathSuffix) && response.status() === 200, {
      timeout: DASHBOARD_WAIT_MS,
    })
    .then((response) => response.json())
    .then(readDashboard)
    .catch((err: unknown) => {
      log.debug(`naukri refresh: no account reply from the profile page (${describeFailure(err)})`);
      return undefined;
    });
  await page.goto(NAUKRI_URLS.profilePage, { waitUntil: 'domcontentloaded' });
  if (isLoginRedirect(page.url())) throw new SessionLostError('login');
  if (await isAccessDenied(page)) throw new AccessDeniedError();
  return reply;
}

/**
 * The headline with a full stop added at its end, or with the one at its end taken away, whichever keeps it within the box's
 * limit; the same headline when neither can be done. A headline that ends with a full stop of its own loses it on one refresh
 * and gets it back on the next, so it alternates between two versions that read the same.
 */
export function toggledHeadline(headline: string, maxLength: number): { text: string; change: NonNullable<NaukriRefreshFacts['headline']> } {
  const trimmed = headline.replace(/\s+$/, '');
  if (trimmed.endsWith('.')) return { text: trimmed.slice(0, -1).replace(/\s+$/, ''), change: 'removed_full_stop' };
  if (trimmed.length + 1 <= maxLength) return { text: `${trimmed}.`, change: 'added_full_stop' };
  return { text: headline, change: 'saved_as_is' };
}

/**
 * Edits the resume headline and saves it: opens the drawer, puts the toggled headline in its box, checks the box took it, and
 * presses Save. Resolves with what was done. Throws when a step does not show or the drawer stays open after Save.
 */
async function saveToggledHeadline(page: Page, log: Logger): Promise<NonNullable<NaukriRefreshFacts['headline']>> {
  const edit = page.locator(PROFILE_SELECTORS.headlineEdit).first();
  await edit.waitFor({ state: 'visible', timeout: STEP_WAIT_MS });
  await edit.click();
  const box = page.locator(PROFILE_SELECTORS.headlineBox).first();
  await box.waitFor({ state: 'visible', timeout: STEP_WAIT_MS });
  await page.waitForTimeout(SETTLE_MS);
  const current = await box.inputValue();
  if (current.trim() === '') {
    await page.locator(PROFILE_SELECTORS.headlineClose).first().click().catch(() => undefined);
    throw new Error('the resume headline is empty; write one on Naukri first');
  }
  const limit = Number(await box.getAttribute('maxlength')) || 250;
  const { text, change } = toggledHeadline(current, limit);
  if (text !== current) {
    await box.fill(text);
    if ((await box.inputValue()) !== text) throw new Error('the headline box did not take the change');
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
  log.debug(`naukri refresh: headline saved (${change.replace(/_/g, ' ')})`);
  await page.waitForTimeout(SETTLE_MS);
  return change;
}

/**
 * Refreshes the Naukri profile: reads when Naukri last recorded a change to it, saves the resume headline with a full stop
 * added or taken away (unless `changeHeadline` is off), and reads the time again. The refresh counts only when Naukri's
 * time moved. Nothing personal is returned: not the headline, only what was done to it. Throws SessionLostError and
 * AccessDeniedError as the profile page does; any other failure comes back as `failed` with one line on it.
 */
export async function refreshNaukriProfile(page: Page, options: NaukriRefreshOptions): Promise<NaukriRefreshOutcome> {
  const { log } = options;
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
    return { result: 'failed', detail: `could not save the resume headline: ${describeFailure(err)}`, facts };
  }
  const after = await openProfile(page, log);
  facts.modifiedAfter = after?.modified;
  if (after?.searchAppearances !== undefined) facts.searchAppearances = after.searchAppearances;
  if (after?.profileViews !== undefined) facts.profileViews = after.profileViews;
  if (facts.modifiedAfter === undefined) {
    return { result: 'unchanged', detail: 'the headline was saved, but the profile page did not say when the profile last changed', facts };
  }
  if (facts.modifiedAfter === facts.modifiedBefore) {
    return { result: 'unchanged', detail: 'the headline was saved, but Naukri kept the profile\'s last-change time', facts };
  }
  return { result: 'refreshed', facts };
}
