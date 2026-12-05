import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import type { Page } from 'playwright';
import { safeFilePart } from '../../core/captures';
import { describeFailure } from '../../core/failure-text';
import { describeKeys } from '../../core/json-fields';
import type { Logger } from '../../core/logger';
import { descriptionText } from '../../core/jd-contacts';
import type { JobMatch, JobRef, QuestionAnswerer } from '../../core/types';
import type { MatchJob } from '../../matching/job-matcher';
import { companySiteSkip, skipForMatch } from '../match-gate';
import { DRY_RUN_REASON, FatalPortalError, type ApplyOutcome } from '../portal';
import { descriptionHtmlOf, enrichJobFromApi, listenForJobReply, readJobReply } from './job-details';
import {
  AccessDeniedError,
  detectJobPageState,
  firstVisible,
  isAccessDenied,
  isCaptchaVisible,
  isLoginRedirect,
  isNaukriJobUrl,
  SessionLostError,
} from './page-state';
import { runQuestionnaire, type QuestionnaireResult } from './questionnaire';
import { BEHAVIOUR, SELECTORS } from './selectors';

export { SessionLostError } from './page-state';
export { describeFailure } from '../../core/failure-text';

const DEFAULT_NAVIGATION_TIMEOUT_MS = 30000;
const SCREENSHOT_TIMEOUT_MS = 5000;
/** Longest the Apply click may wait for its button when no step timeout is given. Playwright's default is 30 seconds. */
const APPLY_CLICK_TIMEOUT_MS = 10000;
/** The three job-page markers. Whichever one is visible first settles the page state, so none of them is waited for alone. */
const JOB_PAGE_MARKERS = [SELECTORS.applyButton, SELECTORS.externalApplyButton, SELECTORS.alreadyAppliedMarker].join(', ');

export interface ApplyOptions {
  answer: QuestionAnswerer;
  dryRun: boolean;
  screenshotDir: string;
  /** Folder for copies of the questionnaire drawer when it shows a widget kind not yet proven live. Optional. */
  captureDir?: string;
  runId: string;
  log?: Logger;
  stepTimeoutMs?: number;
  /** How long the job page may take to load before the attempt fails. Defaults to 30 seconds. */
  navigationTimeoutMs?: number;
  /**
   * When true, a job page that ends up anywhere but an https naukri.com address after its redirects is skipped as
   * `redirected_off_site` before anything on it is clicked. NaukriPortal sets it; tests that use local pages leave it off.
   */
  requireTrustedLanding?: boolean;
  /** Scores the job against the resume before its Apply click. Left undefined, no job is scored. */
  matchJob?: MatchJob;
  /**
   * Scores a job whose page shows it is applied to on the company's own site, from the description the page already gave
   * (AI_MATCH_COMPANY_SITE_JOBS). Nothing is pressed for it, and the job is skipped as before. Left undefined, none is scored.
   */
  scoreCompanySite?: MatchJob;
  /** Waits the site's step pace (NAUKRI_STEP_DELAY_*) right before the Apply click and each question's Save or Send. Optional. */
  pace?: () => Promise<void>;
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
    case 'unanswered': {
      const { unanswered } = result;
      const blockedBy = unanswered && {
        text: unanswered.text,
        type: unanswered.type,
        ...(unanswered.options ? { options: unanswered.options } : {}),
      };
      return { status: 'failed', reason: 'unanswered_question', qa, ...(blockedBy ? { blockedBy } : {}) };
    }
    case 'refused': {
      const refusal = result.refusal ?? 'an error message';
      return { status: 'failed', reason: `apply_refused: ${refusal}`, qa, refusal };
    }
    case 'fill_not_accepted':
      return { status: 'failed', reason: 'fill_not_accepted', qa };
    case 'drawer_closed':
    case 'timeout':
      return { status: 'failed', reason: 'no_outcome', qa };
  }
}

/**
 * The last word on an application whose end the drawer did not show, or that Naukri's error message said was refused: the
 * job page is loaded again and read. Naukri marks a job applied to with its "Applied" state (confirmed 2026-10-30), so that
 * state means the application went through.
 */
async function confirmAppliedAfterReload(page: Page, job: JobRef, options: ApplyOptions): Promise<boolean> {
  try {
    await page.goto(job.url, {
      waitUntil: 'domcontentloaded',
      timeout: options.navigationTimeoutMs ?? DEFAULT_NAVIGATION_TIMEOUT_MS,
    });
    await page
      .locator(JOB_PAGE_MARKERS)
      .filter({ visible: true })
      .first()
      .waitFor({ timeout: Math.min(options.stepTimeoutMs ?? 15000, 10000) })
      .catch(() => {});
    const applied = (await detectJobPageState(page)) === 'already_applied';
    if (applied) options.log?.info(`naukri: job ${job.id} shows as applied after a reload`);
    else options.log?.debug(`naukri: job ${job.id} does not show as applied after a reload`);
    return applied;
  } catch (err) {
    options.log?.debug(`naukri: could not load job ${job.id} again to confirm the outcome (${describeFailure(err)})`);
    return false;
  }
}

/**
 * Saves what the page shows when an application's end was not seen (the drawer, if it is still there, and the page text),
 * so the message or marker the tool missed can be found and added to the selectors.
 */
async function captureEndState(page: Page, job: JobRef, options: ApplyOptions): Promise<void> {
  if (!options.captureDir) return;
  try {
    const drawerHtml = await page
      .locator(SELECTORS.drawer)
      .first()
      .evaluate((el) => el.outerHTML)
      .catch(() => '(no drawer on the page)');
    const bodyText = await page.evaluate(() => (document.body?.innerText ?? '').slice(0, 6000)).catch(() => '');
    await mkdir(options.captureDir, { recursive: true });
    const file = join(options.captureDir, `${safeFilePart(job.id)}-end.txt`);
    await writeFile(file, `URL: ${page.url()}\n\n== drawer ==\n${drawerHtml}\n\n== page text ==\n${bodyText}\n`, 'utf8');
    options.log?.info(`naukri: saved the page state after an unknown outcome to ${file}`);
  } catch (err) {
    options.log?.debug(`naukri: could not save the page state (${describeFailure(err)})`);
  }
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

/**
 * Applies to one job, and hands over the job's description from its page's details reply, whatever the outcome, for the
 * links and email addresses it holds (spec section 9).
 */
export async function applyToJob(page: Page, job: JobRef, options: ApplyOptions): Promise<ApplyOutcome> {
  const read: { description?: string; match?: JobMatch } = {};
  const outcome = await applyOnPage(page, job, options, read);
  const withMatch = read.match === undefined ? outcome : { ...outcome, match: read.match };
  return read.description === undefined ? withMatch : { ...withMatch, description: { html: read.description } };
}

async function applyOnPage(
  page: Page,
  job: JobRef,
  options: ApplyOptions,
  read: { description?: string; match?: JobMatch },
): Promise<ApplyOutcome> {
  const shotName = `${safeFilePart(options.runId)}-${safeFilePart(job.id)}.png`;
  let keepPage = false;
  // Set once the Apply click has gone through. From then on the job may have been submitted, whatever the page shows, so
  // every outcome after it says so, failures included.
  let clicked = false;
  // The job as its page describes it, once the page's details reply has been read. Every outcome from then on carries it.
  let detailed = job;
  try {
    // Listening starts before the navigation, so the reply the page loads for its own details cannot slip past.
    const jobReply = listenForJobReply(page);
    await page.goto(job.url, {
      waitUntil: 'domcontentloaded',
      timeout: options.navigationTimeoutMs ?? DEFAULT_NAVIGATION_TIMEOUT_MS,
    });
    if (isLoginRedirect(page.url())) throw new SessionLostError('login');
    // The job link was checked before the navigation, but a redirect can still land elsewhere. Nothing there is clicked,
    // and its address is not logged.
    if (options.requireTrustedLanding && !isNaukriJobUrl(page.url())) {
      options.log?.warn(`naukri: job ${job.id} redirected away from naukri.com, skipping it`);
      return { status: 'skipped', reason: 'redirected_off_site', qa: [] };
    }
    // After the landing check on purpose: another site's own block page is not Naukri refusing the browser.
    if (await isAccessDenied(page)) throw new AccessDeniedError();
    if (await isCaptchaVisible(page)) throw new SessionLostError('captcha');
    await page
      .locator(JOB_PAGE_MARKERS)
      .filter({ visible: true })
      .first()
      .waitFor({ timeout: Math.min(options.stepTimeoutMs ?? 15000, 10000) })
      .catch(() => {});
    // Read after the checks above, so a page that was refused or left is never read. The read is bounded and never throws.
    const reply = await readJobReply(jobReply);
    detailed = enrichJobFromApi(job, reply);
    read.description = descriptionHtmlOf(reply, job.id);
    if (reply === undefined) options.log?.debug(`naukri: no details reply was read for job ${job.id}`);
    else if (detailed === job) {
      options.log?.debug(`naukri: the details reply for job ${job.id} held nothing that could be read (${describeKeys(reply)})`);
    }

    // The description as plain text, for the company-site score and the gate alike.
    const description = read.description === undefined ? '' : descriptionText({ html: read.description });
    const state = await detectJobPageState(page);
    if (state === 'external_apply') {
      // Never applied to: scored only when Naukri is listed in AI_MATCH_COMPANY_SITE_JOBS, from the description already read.
      return await companySiteSkip({ job: detailed, description, runId: options.runId, score: options.scoreCompanySite });
    }
    if (state !== 'can_apply') return { status: 'skipped', reason: state, qa: [], job: detailed };

    if (options.matchJob) {
      const verdict = await options.matchJob({ job: detailed, description, runId: options.runId });
      const skip = skipForMatch(verdict, detailed);
      if (skip) return skip;
      if (verdict.kind === 'apply') read.match = verdict.match;
    }

    if (options.dryRun && BEHAVIOUR.applyClickSubmitsImmediately) {
      options.log?.info(`naukri: dry run, would click Apply on ${job.id}`);
      return { status: 'skipped', reason: DRY_RUN_REASON, qa: [], job: detailed };
    }

    // After the dry-run return above, so a dry run waits for nothing it will not press.
    await options.pace?.();
    // The first visible button, as detectJobPageState found it: a hidden twin ahead of it would make the click wait in vain.
    await firstVisible(page.locator(SELECTORS.applyButton)).click({ timeout: options.stepTimeoutMs ?? APPLY_CLICK_TIMEOUT_MS });
    clicked = true;
    const result = await runQuestionnaire(page, {
      answer: options.answer,
      job,
      dryRun: options.dryRun,
      stepTimeoutMs: options.stepTimeoutMs,
      log: options.log,
      captureDir: options.captureDir,
      pace: options.pace,
    });
    // Naukri refused the application, so unlike every other end it was not submitted: a later run may try the job again.
    const refused = result.end === 'refused';
    let outcome: ApplyOutcome = { ...outcomeFromQuestionnaire(result), ...(refused ? {} : { submitAttempted: true }), job: detailed };
    const noOutcome = outcome.status === 'failed' && outcome.reason === 'no_outcome';
    // The page still shows how the application ended: it is saved before the reload below replaces it.
    if (noOutcome) await captureEndState(page, job, options);
    // Another request on the page could raise the same error message, so a refusal is checked against the job page too.
    if ((noOutcome || refused) && (await confirmAppliedAfterReload(page, job, options))) {
      outcome = { status: 'applied', qa: outcome.qa, submitAttempted: true, job: detailed };
    }
    if (outcome.status === 'failed') {
      // A session can end after the Apply click, so it is checked again before a failure is recorded.
      if (isLoginRedirect(page.url())) throw new SessionLostError('login', { submitAttempted: !refused });
      if (await isCaptchaVisible(page)) throw new SessionLostError('captcha', { submitAttempted: !refused });
      outcome.screenshot = await captureScreenshot(page, options.screenshotDir, shotName);
    }
    return outcome;
  } catch (err) {
    if (err instanceof SessionLostError || err instanceof FatalPortalError) {
      // The person needs this page to log in or solve the captcha, so the tab is left where it is. A fatal error ends the
      // run (no record, no screenshot), and the page it stopped on is left in front too.
      keepPage = true;
      throw err;
    }
    const screenshot = await captureScreenshot(page, options.screenshotDir, shotName);
    const failed: ApplyOutcome = { status: 'failed', reason: `error: ${describeFailure(err)}`, qa: [], screenshot, job: detailed };
    return clicked ? { ...failed, submitAttempted: true } : failed;
  } finally {
    if (!keepPage) await page.goto('about:blank').catch(() => {});
  }
}
