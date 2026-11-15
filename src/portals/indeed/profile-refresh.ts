import type { Page } from 'playwright';
import type { Logger } from '../../core/logger';
import type { IndeedRefreshFacts, RefreshResult } from '../../storage/profile-refresh-store';
import { isCheckPage, isLoginPage, SessionLostError } from './page-state';
import { probeSession } from './session';

/** Indeed's profile page, which shows the resume and its "Sourcing status" (seen 2026-11-15). */
export const INDEED_PROFILE_URL = 'https://profile.indeed.com/';
/**
 * The profile page's sourcing-status control: its label reads "Sourcing status: Employers can find you" while the resume is
 * searchable (seen 2026-11-15). Indeed lets employers find and invite only searchable resumes, and its "Ready to work"
 * works only on one.
 */
const SOURCING_STATUS = 'button[aria-label^="Sourcing status" i]';
/** How long the profile page gets to show the control. */
const STATUS_WAIT_MS = 15000;

export interface IndeedRefreshOutcome {
  result: Extract<RefreshResult, 'visited' | 'login_needed'>;
  detail?: string;
  facts: IndeedRefreshFacts;
}

/** True for a sourcing status that lets employers find the resume; false for one that says they cannot. */
export function sourcingStatusFindable(status: string): boolean {
  return /can find you/i.test(status) && !/can(?:'|’)?t find|cannot find|can not find/i.test(status);
}

/**
 * Visits Indeed while logged in, which Indeed counts as recent activity when it matches job seekers for employers, and reads
 * the profile's sourcing status. Nothing on Indeed is changed. Throws SessionLostError of kind `check` when Indeed shows a
 * check, for the caller to record; a login that has expired comes back as `login_needed`.
 */
export async function refreshIndeedProfile(page: Page, options: { domain: string; log: Logger }): Promise<IndeedRefreshOutcome> {
  const facts: IndeedRefreshFacts = {};
  if (!(await probeSession(page, { domain: options.domain, log: options.log }))) return { result: 'login_needed', facts };
  await page.goto(INDEED_PROFILE_URL, { waitUntil: 'domcontentloaded' });
  if (await isCheckPage(page)) throw new SessionLostError('check');
  if (await isLoginPage(page)) return { result: 'login_needed', facts };
  const control = page.locator(SOURCING_STATUS).first();
  const label = await control
    .waitFor({ state: 'attached', timeout: STATUS_WAIT_MS })
    .then(() => control.getAttribute('aria-label'))
    .catch(() => null);
  if (label === null) return { result: 'visited', detail: 'the profile page showed no Sourcing status', facts };
  facts.sourcingStatus = label.replace(/^\s*sourcing status\s*:?\s*/i, '').trim().slice(0, 80);
  facts.employersCanFindYou = sourcingStatusFindable(facts.sourcingStatus);
  return { result: 'visited', facts };
}
