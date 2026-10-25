import { mkdir } from 'node:fs/promises';
import { join } from 'node:path';
import type { Page } from 'playwright';
import type { Logger } from '../../core/logger';
import type { JobRef, QuestionAnswerer } from '../../core/types';
import { DRY_RUN_REASON, type ApplyOutcome } from '../portal';
import { detectJobPageState, isCaptchaVisible, isLoginRedirect, SessionLostError } from './page-state';
import { runQuestionnaire, type QuestionnaireResult } from './questionnaire';
import { BEHAVIOUR, SELECTORS } from './selectors';

export { SessionLostError } from './page-state';

export interface ApplyOptions {
  answer: QuestionAnswerer;
  dryRun: boolean;
  screenshotDir: string;
  runId: string;
  log?: Logger;
  stepTimeoutMs?: number;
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

export async function captureScreenshot(page: Page, dir: string, fileName: string): Promise<string | undefined> {
  try {
    await mkdir(dir, { recursive: true });
    await page.screenshot({ path: join(dir, fileName), fullPage: false });
    return `screenshots/${fileName}`;
  } catch {
    return undefined;
  }
}

export async function applyToJob(page: Page, job: JobRef, options: ApplyOptions): Promise<ApplyOutcome> {
  const shotName = `${options.runId}-${job.id}.png`;
  try {
    await page.goto(job.url, { waitUntil: 'domcontentloaded', timeout: 30000 });
    if (isLoginRedirect(page.url())) throw new SessionLostError();
    if (await isCaptchaVisible(page)) throw new SessionLostError();
    await page
      .locator(SELECTORS.applyButton)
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
    if (outcome.status === 'failed') outcome.screenshot = await captureScreenshot(page, options.screenshotDir, shotName);
    return outcome;
  } catch (err) {
    if (err instanceof SessionLostError) throw err;
    const screenshot = await captureScreenshot(page, options.screenshotDir, shotName);
    return { status: 'failed', reason: `error: ${err instanceof Error ? err.message : String(err)}`, qa: [], screenshot };
  } finally {
    await page.goto('about:blank').catch(() => {});
  }
}
