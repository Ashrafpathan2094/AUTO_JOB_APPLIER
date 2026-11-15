import type { Page, Response } from 'playwright';
import type { Logger } from '../../core/logger';
import type { RefreshResult, WellfoundRefreshFacts } from '../../storage/profile-refresh-store';
import { probeSession } from './session';

/**
 * The GraphQL operations the jobs page sends for a signed-in person (seen 2026-11-15): `LastActiveUpdate` records the visit
 * and answers `candidateLastActiveUpdate.lastActive`; `ProfileCompletenessWidget` answers the profile steps still pending.
 */
const LAST_ACTIVE_OPERATION = 'LastActiveUpdate';
const COMPLETENESS_OPERATION = 'ProfileCompletenessWidget';
/** How long, after the jobs page loads, the refresh waits for Wellfound to record the visit. */
const LAST_ACTIVE_WAIT_MS = 15000;
/**
 * The job-search statuses Wellfound shows on its status button (help.wellfound.com article 1029): "Ready to interview" and
 * "Open to offers" show the profile to recruiters, "Closed" hides it; "Not looking" is taken the same way as Closed.
 */
const STATUS_WORDS = /ready to interview|open to offers|actively looking|not looking|closed/i;
const VISIBLE_STATUS = /ready to interview|open to offers|actively looking/i;

export interface WellfoundRefreshOutcome {
  result: Extract<RefreshResult, 'visited' | 'login_needed'>;
  detail?: string;
  facts: WellfoundRefreshFacts;
}

function operationOf(response: Response): string | undefined {
  try {
    const body = response.request().postDataJSON() as { operationName?: unknown } | null;
    return body && typeof body.operationName === 'string' ? body.operationName : undefined;
  } catch {
    return undefined;
  }
}

/** Wellfound's `lastActive` as ISO text; it gives epoch seconds, and milliseconds are taken as such. */
export function lastActiveIso(value: unknown): string | undefined {
  if (typeof value !== 'number' || !Number.isFinite(value) || value <= 0) return undefined;
  return new Date(value > 1e12 ? value : value * 1000).toISOString();
}

/**
 * Visits Wellfound's jobs page while logged in, which Wellfound records as the person's last activity (its page sends
 * `LastActiveUpdate`), and reads the job-search status and the profile steps still pending. Nothing on Wellfound is changed.
 * Throws SessionLostError of kind `check` when Wellfound shows a check, for the caller to record.
 */
export async function refreshWellfoundProfile(page: Page, options: { log: Logger }): Promise<WellfoundRefreshOutcome> {
  const facts: WellfoundRefreshFacts = {};
  let recorded: () => void = () => undefined;
  const lastActiveSeen = new Promise<void>((resolve) => {
    recorded = resolve;
  });
  const onResponse = async (response: Response): Promise<void> => {
    if (!response.url().includes('/graphql') || response.request().method() !== 'POST') return;
    const operation = operationOf(response);
    if (operation !== LAST_ACTIVE_OPERATION && operation !== COMPLETENESS_OPERATION) return;
    const body = (await response.json().catch(() => undefined)) as { data?: Record<string, unknown> } | undefined;
    if (operation === LAST_ACTIVE_OPERATION) {
      const update = body?.data?.candidateLastActiveUpdate as { lastActive?: unknown } | undefined;
      facts.lastActive = lastActiveIso(update?.lastActive) ?? facts.lastActive;
      recorded();
    } else {
      const candidate = body?.data?.candidate as { pendingProfileCompletenessSteps?: unknown } | undefined;
      if (Array.isArray(candidate?.pendingProfileCompletenessSteps)) facts.pendingProfileSteps = candidate.pendingProfileCompletenessSteps.length;
    }
  };
  page.on('response', onResponse);
  try {
    if (!(await probeSession(page, { log: options.log }))) return { result: 'login_needed', facts };
    await Promise.race([lastActiveSeen, page.waitForTimeout(LAST_ACTIVE_WAIT_MS)]);
    const status = await page
      .evaluate((pattern) => {
        // The status button's whole text ends with the status (an icon's name can come first, as in "openOpen to offers", seen
        // 2026-11-15) and is short; a longer text that merely holds a status word, such as "Show closed jobs", is not it.
        const words = new RegExp(`(?:${pattern})$`, 'i');
        for (const button of Array.from(document.querySelectorAll('button'))) {
          const text = (button.textContent ?? '').replace(/\s+/g, ' ').trim();
          const match = text.length <= 40 ? words.exec(text) : null;
          if (match) return match[0];
        }
        return null;
      }, STATUS_WORDS.source)
      .catch(() => null);
    if (status !== null) {
      facts.status = status.replace(/\b\w/g, (letter, index) => (index === 0 ? letter.toUpperCase() : letter.toLowerCase()));
      facts.visibleToRecruiters = VISIBLE_STATUS.test(status);
    }
    const detail = facts.lastActive === undefined ? 'Wellfound did not confirm the visit as activity this time' : undefined;
    return { result: 'visited', ...(detail ? { detail } : {}), facts };
  } finally {
    page.off('response', onResponse);
  }
}
