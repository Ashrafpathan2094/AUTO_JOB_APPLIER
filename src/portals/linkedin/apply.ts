import type { Page } from 'playwright';
import type { Profile } from '../../config/profile';
import type { ResumeText } from '../../config/resume';
import { safeFilePart } from '../../core/captures';
import { describeFailure } from '../../core/failure-text';
import { descriptionText } from '../../core/jd-contacts';
import type { Logger } from '../../core/logger';
import type { JobMatch, JobRef, QuestionAnswerer } from '../../core/types';
import type { MatchJob } from '../../matching/job-matcher';
import { SessionLostError } from '../indeed/page-state';
import type { CheckCounter } from '../indeed/session';
import { pause, SMALL_PAUSE } from '../../runner/delays';
import { companySiteSkip, skipForMatch } from '../match-gate';
import { captureScreenshot } from '../naukri/apply';
import { firstVisible } from '../naukri/page-state';
import { DRY_RUN_REASON, FatalPortalError, type ApplyOutcome, type QaPair } from '../portal';
import { captureLinkedInPage, newFormProgress, runLinkedInForm, type FormResult } from './apply-form';
import { discardForm, formDialog } from './form-fill';
import { enrichJob, jobStateFrom, readJobPage, waitForJobMarkers, type JobPageRead } from './job-page';
import { isLinkedInLoginUrl, LINKEDIN_JOBS } from './selectors';
import { passCheck } from './session';

export interface ApplyOptions {
  answer: QuestionAnswerer;
  dryRun: boolean;
  profile: Profile;
  resume?: ResumeText;
  /** Whether the tiers may answer a Work experience or Education page beyond what the profile states (LINKEDIN_FILL_PROFILE_SECTIONS). */
  fillProfileSections: boolean;
  /** Whether a required consent box is ticked (LINKEDIN_TICK_REQUIRED_CONSENTS). */
  tickRequiredConsents: boolean;
  /** Whether the review page's follow-company box stays ticked (LINKEDIN_FOLLOW_COMPANIES). */
  followCompanies: boolean;
  /** The pause before each big press: Easy Apply, Next, Review, Submit, Discard (LINKEDIN_STEP_DELAY_*). */
  pace: () => Promise<void>;
  screenshotDir: string;
  /** Folder for masked copies of pages the tool cannot place or get past. Optional. */
  captureDir?: string;
  runId: string;
  waitForEnter: (message: string) => Promise<void>;
  checks: CheckCounter;
  log?: Logger;
  shouldStop?: () => boolean;
  /** Scores the job against the resume before Easy Apply is pressed. Left undefined, no job is scored. */
  matchJob?: MatchJob;
  /** Whether the dry run saves a masked copy of the review page (it holds the owner's name and place, so only while debugging). */
  captureReview?: boolean;
  /** How long the job page may take to load before the attempt fails. Defaults to 30 seconds. */
  navigationTimeoutMs?: number;
}

const DEFAULT_NAVIGATION_TIMEOUT_MS = 30_000;
const MARKER_WAIT_MS = 10_000;
const CLICK_TIMEOUT_MS = 10_000;
/** How long Easy Apply gets to open the form's dialog. */
const FORM_OPEN_MS = 10_000;
const MAX_REASON_CHARS = 160;
/** Why the run stops when LinkedIn says the day's Easy Apply limit is reached. */
export const LIMIT_STOP_REASON =
  "LinkedIn's Easy Apply limit for the day is reached; nothing was sent for this job, and a later run tries it again.";

/** A message cut to one line of at most `max` characters, with terminal controls gone. */
function oneLine(message: string, max = MAX_REASON_CHARS): string {
  return describeFailure(message).slice(0, max);
}

/**
 * The outcome of a job that LinkedIn refused with its daily-limit message (the job page's or the form's): a failure with the
 * message as its refusal and the run asked to stop. Nothing was sent, so the job carries no `submitAttempted` and a later run
 * tries it again; the runner's refusal count is bypassed by the stop request (src/runner/run.ts).
 */
export function limitOutcome(message: string, qa: QaPair[], job: JobRef): ApplyOutcome {
  const line = oneLine(message);
  return { status: 'failed', reason: `apply_refused: ${line}`, refusal: line, stopRequested: true, stopReason: LIMIT_STOP_REASON, qa, job };
}

/**
 * The outcome of a job from how its form ended. Every outcome after a Submit press says the application may have gone in, except
 * a refusal, which LinkedIn itself said it did not take. The reasons are the other sites' where the meaning is the same.
 */
export function outcomeFromForm(result: FormResult, job: JobRef): ApplyOutcome {
  const { qa } = result;
  const base = { qa, job, ...(result.submitPressed ? { submitAttempted: true } : {}) };
  switch (result.end) {
    case 'submitted':
      return { status: 'applied', qa, job, submitAttempted: true };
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
    case 'required_box':
      return { status: 'skipped', reason: 'required_box', ...base };
    case 'needs_profile_section':
      return { status: 'skipped', reason: 'needs_profile_section', ...base };
    case 'unknown_step':
      return { status: 'failed', reason: `unknown_step: ${result.step ?? 'no heading'}`, ...base };
    case 'refused':
      return limitOutcome(result.refusal ?? 'LinkedIn refused the application', qa, job);
    case 'timeout':
      return { status: 'failed', reason: 'no_outcome', ...base };
  }
}

/**
 * The last word on an application whose end the form did not show: the job page is loaded again and read. A job applied to reads
 * as applied there (an expected wording, not seen), so that state means the application went through. Any failure to load or read
 * the page is a no.
 */
export async function confirmAppliedAfterReload(page: Page, job: JobRef, options: Pick<ApplyOptions, 'log' | 'navigationTimeoutMs'>): Promise<boolean> {
  try {
    await pause(SMALL_PAUSE);
    await page.goto(job.url, { waitUntil: 'domcontentloaded', timeout: options.navigationTimeoutMs ?? DEFAULT_NAVIGATION_TIMEOUT_MS });
    await waitForJobMarkers(page, MARKER_WAIT_MS);
    const applied = jobStateFrom(await readJobPage(page)) === 'already_applied';
    if (applied) options.log?.info(`linkedin: job ${job.id} shows as applied after a reload`);
    else options.log?.debug(`linkedin: job ${job.id} does not show as applied after a reload`);
    return applied;
  } catch (err) {
    options.log?.debug(`linkedin: could not load job ${job.id} again to confirm the outcome (${describeFailure(err)})`);
    return false;
  }
}

/** True for an https address on linkedin.com or one of its subdomains. */
function isLinkedInAddress(url: string): boolean {
  try {
    const parsed = new URL(url);
    return parsed.protocol === 'https:' && (parsed.hostname === 'linkedin.com' || parsed.hostname.endsWith('.linkedin.com'));
  } catch {
    return false;
  }
}

/**
 * Applies to one job: opens its page, reads what it offers and its description, scores it, presses Easy Apply, and walks the form
 * that opens. A failed outcome takes a screenshot of the page as it was; any end before a Submit press closes the form and discards
 * it, and the page is left blank at the end, unless the session was lost: the page the person needs to log in on, or to pass a check
 * on, is left in front of them. The description is handed over with whatever outcome follows, for the links and email addresses it
 * holds, and the job with what its page said about it.
 */
export async function applyToLinkedInJob(page: Page, job: JobRef, options: ApplyOptions): Promise<ApplyOutcome> {
  const read: { description?: string; match?: JobMatch } = {};
  const outcome = await applyOnPage(page, job, options, read);
  const withMatch = read.match === undefined || outcome.match !== undefined ? outcome : { ...outcome, match: read.match };
  return read.description === undefined ? withMatch : { ...withMatch, description: { html: read.description } };
}

async function applyOnPage(page: Page, job: JobRef, options: ApplyOptions, read: { description?: string; match?: JobMatch }): Promise<ApplyOutcome> {
  const shotName = `linkedin-${safeFilePart(options.runId)}-${safeFilePart(job.id)}.png`;
  const checkOptions = { waitForEnter: options.waitForEnter, log: options.log, checks: options.checks };
  const captureOptions = { captureDir: options.captureDir, runId: options.runId, jobId: job.id, log: options.log };
  let current = job;
  let keepPage = false;
  let formOpened = false;
  // Held here, not in the walk, so that an error after Submit still knows Submit was pressed and what was answered.
  const progress = newFormProgress();
  try {
    // Every page load waits a short random pause first.
    await pause(SMALL_PAUSE);
    await page.goto(job.url, { waitUntil: 'domcontentloaded', timeout: options.navigationTimeoutMs ?? DEFAULT_NAVIGATION_TIMEOUT_MS });
    if (isLinkedInLoginUrl(page.url())) throw new SessionLostError('login', { site: 'linkedin' });
    await passCheck(page, checkOptions);
    // The job link was checked before the navigation, but a redirect can still land elsewhere. Nothing there is pressed.
    if (!isLinkedInAddress(page.url())) {
      options.log?.warn(`linkedin: job ${job.id} redirected away from LinkedIn, skipping it`);
      return { status: 'skipped', reason: 'redirected_off_site', qa: [], job };
    }
    await waitForJobMarkers(page, MARKER_WAIT_MS);
    const pageRead: JobPageRead = await readJobPage(page);
    read.description = pageRead.descriptionHtml;
    current = enrichJob(job, pageRead);
    const description = (): string => (read.description === undefined ? '' : descriptionText({ html: read.description }));

    if (pageRead.limitMessage !== undefined) return limitOutcome(pageRead.limitMessage, [], current);

    const state = jobStateFrom(pageRead);
    if (state === 'external_apply') {
      // LinkedIn's search asks for Easy Apply only, so a job applied to on the company's site is skipped, never scored.
      return await companySiteSkip({ job: current, description: description(), runId: options.runId });
    }
    if (state !== 'can_apply') {
      // The applied and closed wordings are expected, not seen: a page with no apply control at all is saved so they can be learned.
      if (state === 'no_apply_button') await captureLinkedInPage(page, captureOptions, 'no-apply-button');
      return { status: 'skipped', reason: state, qa: [], job: current };
    }

    if (options.matchJob) {
      const verdict = await options.matchJob({ job: current, description: description(), runId: options.runId });
      const skip = skipForMatch(verdict, current);
      if (skip) return skip;
      if (verdict.kind === 'apply') read.match = verdict.match;
    }

    await options.pace();
    await firstVisible(page.locator(LINKEDIN_JOBS.page.easyApply)).click({ timeout: CLICK_TIMEOUT_MS });
    try {
      await formDialog(page).first().waitFor({ timeout: FORM_OPEN_MS });
    } catch {
      // No form: LinkedIn may have answered with its limit message instead; else the page is saved and photographed.
      const after = await readJobPage(page);
      if (after.limitMessage !== undefined) return limitOutcome(after.limitMessage, [], current);
      await captureLinkedInPage(page, captureOptions, 'form-not-opened');
      const screenshot = await captureScreenshot(page, options.screenshotDir, shotName);
      return { status: 'failed', reason: 'form_not_opened', qa: [], screenshot, job: current };
    }
    formOpened = true;

    const result = await runLinkedInForm(page, {
      answer: options.answer,
      job: current,
      dryRun: options.dryRun,
      profile: options.profile,
      resume: options.resume,
      fillProfileSections: options.fillProfileSections,
      tickRequiredConsents: options.tickRequiredConsents,
      followCompanies: options.followCompanies,
      pace: options.pace,
      waitForEnter: options.waitForEnter,
      checks: options.checks,
      log: options.log,
      captureDir: options.captureDir,
      captureReview: options.captureReview,
      runId: options.runId,
      shouldStop: options.shouldStop,
      progress,
    });
    let outcome = outcomeFromForm(result, current);
    if (outcome.status !== 'failed') return outcome;

    const noOutcome = result.end === 'timeout';
    // A session can end after Submit, so it is checked again before a failure is recorded.
    if (isLinkedInLoginUrl(page.url())) throw new SessionLostError('login', { submitAttempted: result.submitPressed && result.end !== 'refused', site: 'linkedin' });
    // The page still shows how the application ended: it is saved, and photographed, before the reload below replaces it.
    if (noOutcome) await captureLinkedInPage(page, captureOptions, 'no-outcome');
    const screenshot = await captureScreenshot(page, options.screenshotDir, shotName);
    // Only a form that reached Submit can have sent anything, so only then is the job page asked.
    if (noOutcome && result.submitPressed && (await confirmAppliedAfterReload(page, current, options))) {
      outcome = { status: 'applied', qa: outcome.qa, submitAttempted: true, job: current };
      return outcome;
    }
    outcome.screenshot = screenshot;
    return outcome;
  } catch (err) {
    if (err instanceof SessionLostError) {
      // The person needs this page to log in or pass the check, so it is left where it is. A loss after Submit says so, and
      // carries the answers, whichever step noticed it.
      keepPage = true;
      if (progress.submitPressed && !err.submitAttempted) throw new SessionLostError(err.kind, { submitAttempted: true, qa: progress.qa, site: 'linkedin' });
      if (err.qa.length === 0 && progress.qa.length > 0) {
        throw new SessionLostError(err.kind, { submitAttempted: err.submitAttempted, qa: progress.qa, site: 'linkedin' });
      }
      throw err;
    }
    if (err instanceof FatalPortalError) {
      keepPage = true;
      if (!progress.submitPressed) throw err;
      // A fatal error after Submit (a second check): the application may have gone in, so it is recorded as an unknown outcome,
      // counted and never tried again, and the run stops with the error's own message.
      options.log?.error(`linkedin: ${describeFailure(err)} (after Submit on job ${job.id}, recorded as an unknown outcome)`);
      return { status: 'failed', reason: 'no_outcome', qa: progress.qa, job: current, submitAttempted: true, stopRequested: true, stopReason: describeFailure(err) };
    }
    const screenshot = await captureScreenshot(page, options.screenshotDir, shotName);
    return {
      status: 'failed',
      reason: `error: ${describeFailure(err)}`,
      qa: progress.qa,
      screenshot,
      job: current,
      ...(progress.submitPressed ? { submitAttempted: true } : {}),
    };
  } finally {
    if (!keepPage) {
      // Every way out before a Submit press leaves no half-filled form open under the next job.
      if (formOpened && !progress.submitPressed) await discardForm(page, options.pace, options.log).catch(() => false);
      await page.goto('about:blank').catch(() => {});
    }
  }
}
