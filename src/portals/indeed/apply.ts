import type { BrowserContext, Page } from 'playwright';
import type { Profile } from '../../config/profile';
import type { ResumeText } from '../../config/resume';
import { safeFilePart } from '../../core/captures';
import { describeFailure } from '../../core/failure-text';
import type { Logger } from '../../core/logger';
import { descriptionText } from '../../core/jd-contacts';
import type { JobMatch, JobRef, QuestionAnswerer } from '../../core/types';
import type { MatchJob } from '../../matching/job-matcher';
import { captureScreenshot } from '../naukri/apply';
import { companySiteSkip, skipForMatch } from '../match-gate';
import { DRY_RUN_REASON, EXTERNAL_APPLY_REASON, FatalPortalError, type ApplyOutcome } from '../portal';
import { captureStep, newFormProgress, runApplyForm, type FormResult } from './apply-form';
import { readFormStep } from './form-read';
import { detectJobPageState, firstVisible, isIndeedUrl, isLoginPage, readDescriptionHtml, SessionLostError } from './page-state';
import { SELECTORS } from './selectors';
import { passCheck, type CheckCounter } from './session';

export interface ApplyOptions {
  answer: QuestionAnswerer;
  dryRun: boolean;
  profile: Profile;
  resume?: ResumeText;
  domain: string;
  screenshotDir: string;
  /** Folder for copies of form steps the tool cannot place or get past. Optional. */
  captureDir?: string;
  runId: string;
  waitForEnter: (message: string) => Promise<void>;
  checks: CheckCounter;
  log?: Logger;
  /** How long the job page may take to load before the attempt fails. Defaults to 30 seconds. */
  navigationTimeoutMs?: number;
  /** Passed to the form loop; checks shorten them. */
  settleMs?: number;
  afterContinueMs?: number;
  afterSubmitMs?: number;
  submitEnableMs?: number;
  /** The pause before each button press, Apply now included (INDEED_STEP_DELAY_*). No pause when left out. */
  pace?: () => Promise<void>;
  /** How long to wait for the owner to tick the "I'm not a robot" box, the run's away mark, and the call that brings the window up (see FormOptions). */
  boxWaitMs?: number;
  boxAway?: { away: boolean };
  onBox?: (page: Page) => Promise<void>;
  /** Whether the run has been asked to stop (Ctrl+C), so a wait for the box ends at once. */
  shouldStop?: () => boolean;
  /** Scores the job against the resume before Apply now. Left undefined, no job is scored. */
  matchJob?: MatchJob;
  /**
   * Scores a job that turns out to be applied to on the company's own site, from the description its page already gave
   * (AI_MATCH_COMPANY_SITE_JOBS). Nothing is pressed for it, and the job is skipped as before. Left undefined, none is scored.
   */
  scoreCompanySite?: MatchJob;
}

/**
 * The reason recorded when reCAPTCHA's "I'm not a robot" box held Submit back and nobody ticked it in time: nothing was sent,
 * and a later run tries again.
 */
export const CAPTCHA_BOX_REASON = 'captcha_box';
/** Why the run stops when the box comes back after one went unticked: nobody is at the window to tick it. */
export const CAPTCHA_AWAY_STOP = 'Indeed asked for "I\'m not a robot" again after an earlier box went unticked. Run again when you are at the window to tick it.';

const DEFAULT_NAVIGATION_TIMEOUT_MS = 30000;
/** How long Apply now gets to open the form, in a new tab or in the same one. */
const FORM_OPEN_TIMEOUT_MS = 8000;
/** Longest the Apply now click may wait for its control. */
const CLICK_TIMEOUT_MS = 10000;
/** The three job-page markers. Whichever one is visible first settles the page state, so none of them is waited for alone. */
const JOB_PAGE_MARKERS = [SELECTORS.applyNow, SELECTORS.companySiteApply, SELECTORS.appliedMarker].join(', ');
const MARKER_WAIT_MS = 10000;

/**
 * The outcome of a job from how its form ended (spec sections 7.4 and 7.6). Every outcome after a Submit press says the
 * application may have gone in, except a refusal, which Indeed itself said it did not take.
 */
export function outcomeFromForm(result: FormResult, job: JobRef): ApplyOutcome {
  const { qa } = result;
  const base = { qa, job, ...(result.submitPressed ? { submitAttempted: true } : {}) };
  switch (result.end) {
    case 'submitted':
      return { status: 'applied', qa, job, submitAttempted: true };
    case 'already_applied':
      return { status: 'skipped', reason: 'already_applied', ...base };
    case 'dry_run':
      return { status: 'skipped', reason: DRY_RUN_REASON, ...base };
    case 'skip_job':
      return { status: 'skipped', reason: 'skipped_by_user', ...base };
    case 'stop_run':
      return { status: 'skipped', reason: 'stopped_by_user', stopRequested: true, ...base };
    case 'unanswered': {
      const { unanswered } = result;
      const blockedBy = unanswered && { text: unanswered.text, type: unanswered.type, ...(unanswered.options ? { options: unanswered.options } : {}) };
      return { status: 'failed', reason: 'unanswered_question', ...base, ...(blockedBy ? { blockedBy } : {}) };
    }
    case 'fill_not_accepted':
      return { status: 'failed', reason: 'fill_not_accepted', ...base };
    case 'no_resume':
      return { status: 'skipped', reason: 'no_resume', ...base };
    case 'needs_document':
      return { status: 'skipped', reason: 'needs_document', ...base };
    case 'external':
      return { status: 'skipped', reason: EXTERNAL_APPLY_REASON, ...base };
    case 'unknown_step':
      return { status: 'failed', reason: `unknown_step: ${result.step ?? 'no heading'}`, ...base };
    case 'refused': {
      const refusal = result.refusal ?? 'an error message';
      return { status: 'failed', reason: `apply_refused: ${refusal}`, refusal, qa, job };
    }
    case 'captcha_box':
      return { status: 'skipped', reason: CAPTCHA_BOX_REASON, ...base, ...(result.stopRun ? { stopRequested: true, stopReason: CAPTCHA_AWAY_STOP } : {}) };
    case 'submit_disabled':
      return { status: 'failed', reason: 'submit_disabled', ...base };
    case 'timeout':
      return { status: 'failed', reason: 'no_outcome', ...base };
  }
}

/**
 * The last word on an application whose end the form did not show, or that Indeed's message said was refused: the job page
 * is loaded again and read. A job applied to reads "Applied" there (hypothesis 2026-11-06), so that state means the
 * application went through. Any failure to load or read the page is a no.
 */
export async function confirmAppliedAfterReload(
  page: Page,
  job: JobRef,
  options: Pick<ApplyOptions, 'domain' | 'log' | 'navigationTimeoutMs'>,
): Promise<boolean> {
  try {
    await page.goto(job.url, { waitUntil: 'domcontentloaded', timeout: options.navigationTimeoutMs ?? DEFAULT_NAVIGATION_TIMEOUT_MS });
    await page.locator(JOB_PAGE_MARKERS).filter({ visible: true }).first().waitFor({ timeout: MARKER_WAIT_MS }).catch(() => {});
    const applied = (await detectJobPageState(page, options.domain)) === 'already_applied';
    if (applied) options.log?.info(`indeed: job ${job.id} shows as applied after a reload`);
    else options.log?.debug(`indeed: job ${job.id} does not show as applied after a reload`);
    return applied;
  } catch (err) {
    options.log?.debug(`indeed: could not load job ${job.id} again to confirm the outcome (${describeFailure(err)})`);
    return false;
  }
}

/**
 * Waits for Apply now to open the form: a new tab (resolves with it), or a navigation of the job page itself (resolves with
 * undefined). Resolves with undefined too when neither happens in time, and the job page is read as it is.
 */
async function waitForForm(page: Page, context: BrowserContext, jobUrl: string): Promise<Page | undefined> {
  const popup = context.waitForEvent('page', { timeout: FORM_OPEN_TIMEOUT_MS }).then(
    (opened) => opened,
    () => undefined,
  );
  const navigated = page.waitForURL((url) => url.toString() !== jobUrl, { timeout: FORM_OPEN_TIMEOUT_MS, waitUntil: 'commit' }).then(
    () => undefined,
    () => undefined,
  );
  return Promise.race([popup, navigated]);
}

/**
 * Applies to one job: opens its page, reads what it offers, presses Apply now, and walks the form that opens (in a new tab
 * or in the same one). A failed outcome takes a screenshot of the form page; an unknown outcome also saves the page for
 * study. The tab is closed and the job page left blank at the end, unless the session was lost: the page the person needs
 * to log in on, or to pass a check on, is left in front of them. The job page's description is handed over with whatever
 * outcome follows, for the links and email addresses it holds (spec section 9).
 */
export async function applyToJob(page: Page, context: BrowserContext, job: JobRef, options: ApplyOptions): Promise<ApplyOutcome> {
  const read: { description?: string; match?: JobMatch } = {};
  const outcome = await applyOnPage(page, context, job, options, read);
  const withMatch = read.match === undefined ? outcome : { ...outcome, match: read.match };
  return read.description === undefined ? withMatch : { ...withMatch, description: { html: read.description } };
}

async function applyOnPage(
  page: Page,
  context: BrowserContext,
  job: JobRef,
  options: ApplyOptions,
  read: { description?: string; match?: JobMatch },
): Promise<ApplyOutcome> {
  const shotName = `indeed-${safeFilePart(options.runId)}-${safeFilePart(job.id)}.png`;
  const checkOptions = { waitForEnter: options.waitForEnter, log: options.log, checks: options.checks };
  let popup: Page | undefined;
  let keepPages = false;
  // Held here, not in the walk, so that an error after Submit still knows Submit was pressed and what was answered.
  const progress = newFormProgress();
  try {
    await page.goto(job.url, { waitUntil: 'domcontentloaded', timeout: options.navigationTimeoutMs ?? DEFAULT_NAVIGATION_TIMEOUT_MS });
    if (await isLoginPage(page)) throw new SessionLostError('login');
    await passCheck(page, checkOptions);
    // The job link was checked before the navigation, but a redirect can still land elsewhere. Nothing there is clicked.
    if (!isIndeedUrl(page.url(), options.domain)) {
      options.log?.warn(`indeed: job ${job.id} redirected away from Indeed, skipping it`);
      return { status: 'skipped', reason: 'redirected_off_site', qa: [] };
    }
    await page.locator(JOB_PAGE_MARKERS).filter({ visible: true }).first().waitFor({ timeout: MARKER_WAIT_MS }).catch(() => {});
    read.description = await readDescriptionHtml(page);
    const description = (): string => (read.description === undefined ? '' : descriptionText({ html: read.description }));
    const state = await detectJobPageState(page, options.domain);
    if (state === 'external_apply') {
      // Never applied to: scored only when Indeed is listed in AI_MATCH_COMPANY_SITE_JOBS, from the description already read.
      return await companySiteSkip({ job, description: description(), runId: options.runId, score: options.scoreCompanySite });
    }
    if (state !== 'can_apply') return { status: 'skipped', reason: state, qa: [], job };

    if (options.matchJob) {
      const verdict = await options.matchJob({ job, description: description(), runId: options.runId });
      const skip = skipForMatch(verdict, job);
      if (skip) return skip;
      if (verdict.kind === 'apply') read.match = verdict.match;
    }

    await options.pace?.();
    const opening = waitForForm(page, context, page.url());
    await firstVisible(page.locator(SELECTORS.applyNow)).click({ timeout: CLICK_TIMEOUT_MS });
    popup = await opening;
    const formPage = popup ?? page;
    if (popup) await popup.waitForLoadState('domcontentloaded').catch(() => {});
    const result = await runApplyForm(formPage, {
      answer: options.answer,
      job,
      dryRun: options.dryRun,
      profile: options.profile,
      resume: options.resume,
      domain: options.domain,
      waitForEnter: options.waitForEnter,
      checks: options.checks,
      log: options.log,
      captureDir: options.captureDir,
      settleMs: options.settleMs,
      afterContinueMs: options.afterContinueMs,
      afterSubmitMs: options.afterSubmitMs,
      submitEnableMs: options.submitEnableMs,
      pace: options.pace,
      boxWaitMs: options.boxWaitMs,
      boxAway: options.boxAway,
      onBox: options.onBox,
      shouldStop: options.shouldStop,
      progress,
    });
    const submitPressed = result.submitPressed;
    let outcome = outcomeFromForm(result, job);
    if (result.end === 'external') {
      // The form left Indeed for the company's own site, so the job is a company-site one after all. A score the gate made
      // before Apply now is kept and no second one is asked for; only a job the gate did not score is scored now, from the
      // same description. The outcome stays the form's, with the score on it.
      const skip = await companySiteSkip({
        job,
        description: description(),
        runId: options.runId,
        score: options.scoreCompanySite,
        qa: outcome.qa,
        match: read.match,
      });
      return { ...outcome, ...skip };
    }
    if (outcome.status !== 'failed') return outcome;

    const refused = result.end === 'refused';
    // A session can end after Submit, so it is checked again before a failure is recorded.
    if (await isLoginPage(formPage)) throw new SessionLostError('login', { submitAttempted: submitPressed && !refused });
    // The page still shows how the application ended: it is saved, and photographed, before the reload below replaces it.
    const noOutcome = outcome.reason === 'no_outcome';
    if (noOutcome) await captureStep(formPage, await readFormStep(formPage), { ...options, job }, 0, 'end');
    const screenshot = await captureScreenshot(formPage, options.screenshotDir, shotName);
    // Only a form that reached Submit can have sent anything, so only then is the job page asked. A refusal is checked too:
    // another message on the page could read the same.
    if ((noOutcome || refused) && submitPressed && (await confirmAppliedAfterReload(page, job, options))) {
      outcome = { status: 'applied', qa: outcome.qa, submitAttempted: true, job };
      return outcome;
    }
    outcome.screenshot = screenshot;
    return outcome;
  } catch (err) {
    if (err instanceof SessionLostError) {
      // The person needs this page to log in or pass the check, so it is left where it is. A loss after Submit says so, and
      // carries the answers, whichever step noticed it.
      keepPages = true;
      if (progress.submitPressed && !err.submitAttempted) throw new SessionLostError(err.kind, { submitAttempted: true, qa: progress.qa });
      if (err.qa.length === 0 && progress.qa.length > 0) throw new SessionLostError(err.kind, { submitAttempted: err.submitAttempted, qa: progress.qa });
      throw err;
    }
    if (err instanceof FatalPortalError) {
      keepPages = true;
      if (!progress.submitPressed) throw err;
      // A fatal error after Submit (a second check): the application may have gone in, so it is recorded as an unknown
      // outcome, counted and never tried again, and the run stops with the error's own message.
      options.log?.error(`indeed: ${describeFailure(err)} (after Submit on job ${job.id}, recorded as an unknown outcome)`);
      return { status: 'failed', reason: 'no_outcome', qa: progress.qa, job, submitAttempted: true, stopRequested: true, stopReason: describeFailure(err) };
    }
    const screenshot = await captureScreenshot(popup ?? page, options.screenshotDir, shotName);
    return {
      status: 'failed',
      reason: `error: ${describeFailure(err)}`,
      qa: progress.qa,
      screenshot,
      job,
      ...(progress.submitPressed ? { submitAttempted: true } : {}),
    };
  } finally {
    if (!keepPages) {
      if (popup) await popup.close().catch(() => {});
      await page.goto('about:blank').catch(() => {});
    }
  }
}
