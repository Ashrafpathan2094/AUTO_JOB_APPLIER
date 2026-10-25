import { mkdir } from 'node:fs/promises';
import { join } from 'node:path';
import type { Page } from 'playwright';
import type { Logger } from '../../core/logger';
import { stripTerminalControls } from '../../core/terminal-text';
import type { JobRef, QuestionAnswerer } from '../../core/types';
import { DRY_RUN_REASON, type ApplyOutcome } from '../portal';
import { detectJobPageState, isCaptchaVisible, isLoginRedirect, SessionLostError } from './page-state';
import { runQuestionnaire, type QuestionnaireResult } from './questionnaire';
import { BEHAVIOUR, SELECTORS } from './selectors';

export { SessionLostError } from './page-state';

const DEFAULT_NAVIGATION_TIMEOUT_MS = 30000;
const SCREENSHOT_TIMEOUT_MS = 5000;
const FAILURE_REASON_MAX_LENGTH = 200;
/** The three job-page markers. Whichever one is visible first settles the page state, so none of them is waited for alone. */
const JOB_PAGE_MARKERS = [SELECTORS.applyButton, SELECTORS.externalApplyButton, SELECTORS.alreadyAppliedMarker].join(', ');

export interface ApplyOptions {
  answer: QuestionAnswerer;
  dryRun: boolean;
  screenshotDir: string;
  runId: string;
  log?: Logger;
  stepTimeoutMs?: number;
  /** How long the job page may take to load before the attempt fails. Defaults to 30 seconds. */
  navigationTimeoutMs?: number;
}

export function outcomeFromQuestionnaire(result: QuestionnaireResult): ApplyOutcome {
  const { qa } = result;
  switch (result.end) {
    case 'success':
      return { status: 'applied', qa };
    case 'dry_run':
      return { status: 'skipped', reason: DRY_RUN_REASON, qa };
    case 'skip_job':
      return { status: 'skipped', reason: 'skipped_by_user', qa };
    case 'stop_run':
      return { status: 'skipped', reason: 'stopped_by_user', qa, stopRequested: true };
    case 'unanswered':
      return { status: 'failed', reason: 'unanswered_question', qa };
    case 'fill_not_accepted':
      return { status: 'failed', reason: 'fill_not_accepted', qa };
    case 'drawer_closed':
    case 'timeout':
      return { status: 'failed', reason: 'no_outcome', qa };
  }
}

/**
 * A short, single-line reason for a failure. Playwright messages can carry a multi-line call log that echoes what was
 * typed into a field, so only the first line is kept, with terminal controls removed and the length capped.
 */
export function describeFailure(err: unknown): string {
  const message = err instanceof Error ? err.message : String(err);
  const [firstLine = ''] = message.split(/\r\n|\r|\n/, 1);
  return stripTerminalControls(firstLine).trim().slice(0, FAILURE_REASON_MAX_LENGTH);
}

/** Anything outside letters, digits, underscore, and hyphen becomes an underscore, so a scraped id cannot add a path segment. */
function safeFilePart(value: string): string {
  return value.replace(/[^A-Za-z0-9_-]/g, '_');
}

export async function captureScreenshot(page: Page, dir: string, fileName: string): Promise<string | undefined> {
  try {
    await mkdir(dir, { recursive: true });
    await page.screenshot({ path: join(dir, fileName), fullPage: false, timeout: SCREENSHOT_TIMEOUT_MS });
    return `screenshots/${fileName}`;
  } catch {
    return undefined;
  }
}

export async function applyToJob(page: Page, job: JobRef, options: ApplyOptions): Promise<ApplyOutcome> {
  const shotName = `${safeFilePart(options.runId)}-${safeFilePart(job.id)}.png`;
  let keepPage = false;
  try {
    await page.goto(job.url, {
      waitUntil: 'domcontentloaded',
      timeout: options.navigationTimeoutMs ?? DEFAULT_NAVIGATION_TIMEOUT_MS,
    });
    if (isLoginRedirect(page.url())) throw new SessionLostError('login');
    if (await isCaptchaVisible(page)) throw new SessionLostError('captcha');
    await page
      .locator(JOB_PAGE_MARKERS)
      .filter({ visible: true })
      .first()
      .waitFor({ timeout: Math.min(options.stepTimeoutMs ?? 15000, 10000) })
      .catch(() => {});

    const state = await detectJobPageState(page);
    if (state !== 'can_apply') return { status: 'skipped', reason: state, qa: [] };

    if (options.dryRun && BEHAVIOUR.applyClickSubmitsImmediately) {
      options.log?.info(`naukri: dry run, would click Apply on ${job.id}`);
      return { status: 'skipped', reason: DRY_RUN_REASON, qa: [] };
    }

    await page.locator(SELECTORS.applyButton).first().click();
    const result = await runQuestionnaire(page, {
      answer: options.answer,
      job,
      dryRun: options.dryRun,
      stepTimeoutMs: options.stepTimeoutMs,
      log: options.log,
    });
    const outcome = outcomeFromQuestionnaire(result);
    if (outcome.status === 'failed') {
      // A session can end after the Apply click, so it is checked again before a failure is recorded.
      if (isLoginRedirect(page.url())) throw new SessionLostError('login');
      if (await isCaptchaVisible(page)) throw new SessionLostError('captcha');
      outcome.screenshot = await captureScreenshot(page, options.screenshotDir, shotName);
    }
    return outcome;
  } catch (err) {
    if (err instanceof SessionLostError) {
      // The person needs this page to log in or solve the captcha, so the tab is left where it is.
      keepPage = true;
      throw err;
    }
    const screenshot = await captureScreenshot(page, options.screenshotDir, shotName);
    return { status: 'failed', reason: `error: ${describeFailure(err)}`, qa: [], screenshot };
  } finally {
    if (!keepPage) await page.goto('about:blank').catch(() => {});
  }
}
