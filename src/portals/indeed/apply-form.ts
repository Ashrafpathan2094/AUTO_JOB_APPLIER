import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import type { Page } from 'playwright';
import type { Profile } from '../../config/profile';
import type { ResumeText } from '../../config/resume';
import { redact, safeFilePart, stripHtml } from '../../core/captures';
import { describeFailure } from '../../core/failure-text';
import type { Logger } from '../../core/logger';
import { normalizeText } from '../../core/question-key';
import type { Answer, JobRef, Question, QuestionAnswerer } from '../../core/types';
import type { QaPair } from '../portal';
import { fillField, pressApplyAnyway, pressContinue, pressSubmit, profileValueFor, readSubmitState, stepSignature, waitForBoxTicked, type SubmitState } from './form-fill';
import { describeStep, questionOf, readFormStep, type FormField, type FormStep } from './form-read';
import { isApplySuccessVisible, isCheckPage, isIndeedUrl, isLoginPage, SessionLostError } from './page-state';
import { BEHAVIOUR, SELECTORS, TEXT } from './selectors';
import { passCheck, type CheckCounter } from './session';

export type FormEnd =
  | 'submitted'
  /** The form showed its confirmation before anything was pressed: the job was applied to already. */
  | 'already_applied'
  | 'dry_run'
  | 'skip_job'
  | 'stop_run'
  | 'unanswered'
  | 'fill_not_accepted'
  | 'no_resume'
  | 'needs_document'
  | 'unknown_step'
  | 'external'
  | 'refused'
  /**
   * Submit stayed disabled under reCAPTCHA's "I'm not a robot" box, which the tool never ticks, and nobody ticked it in the
   * window in time (or the run does not wait for it): nothing was sent.
   */
  | 'captcha_box'
  /** Submit stayed disabled with no box in sight: nothing was sent. */
  | 'submit_disabled'
  | 'timeout';

export interface FormResult {
  end: FormEnd;
  qa: QaPair[];
  /** With the `unanswered` end: the question no tier could answer, or the required field the profile could not fill. */
  unanswered?: Question;
  /** With the `refused` end: the text of the message Indeed showed instead of taking the application. */
  refusal?: string;
  /** With the `unknown_step` end: the step's own heading, else its address path. */
  step?: string;
  /** True once Submit was pressed: from then on the application may have gone in, whatever the end says. */
  submitPressed: boolean;
  /** With the `captcha_box` end: the run stops, as the box came back after one went unticked and nobody is at the window. */
  stopRun?: boolean;
}

/**
 * What a walk has done so far, held by its caller so that nothing of it is lost when the walk ends in an error: whether
 * Submit was pressed, whether anything that moves the form on was pressed, and the answers given.
 */
export interface FormProgress {
  submitPressed: boolean;
  pressed: boolean;
  qa: QaPair[];
}

export function newFormProgress(): FormProgress {
  return { submitPressed: false, pressed: false, qa: [] };
}

export interface FormOptions {
  answer: QuestionAnswerer;
  job: JobRef;
  dryRun: boolean;
  profile: Profile;
  resume?: ResumeText;
  domain: string;
  waitForEnter: (message: string) => Promise<void>;
  checks: CheckCounter;
  log?: Logger;
  /** Folder for copies of steps the loop cannot place or get past; nothing is saved without it. */
  captureDir?: string;
  /** How long a page gets to settle before a read. Defaults to BEHAVIOUR.settleMs; checks shorten it. */
  settleMs?: number;
  /** How long to wait, after Continue, for the step to change or an error to show. Defaults to BEHAVIOUR.afterContinueMs. */
  afterContinueMs?: number;
  /** How long, after Submit, the page gets to show how the application ended. Defaults to AFTER_SUBMIT_MS. */
  afterSubmitMs?: number;
  /** Where the walk keeps what it has done; the caller reads it after an error. A fresh one is made when left out. */
  progress?: FormProgress;
  /**
   * A pause taken before each button press (Continue, Apply anyway, Submit), so the walk moves at a steady pace
   * (INDEED_STEP_DELAY_MIN_MS and INDEED_STEP_DELAY_MAX_MS). No pause when left out.
   */
  pace?: () => Promise<void>;
  /** How long Submit gets, once it shows, to turn enabled by itself. Defaults to BEHAVIOUR.submitEnableMs; checks shorten it. */
  submitEnableMs?: number;
  /**
   * How long the run waits, pressing nothing, for the owner to tick reCAPTCHA's "I'm not a robot" box in the window when it
   * holds Submit back (INDEED_CAPTCHA_WAIT_SECONDS; the owner's decision, 2026-11-07). 0, or left out, skips such a job at once.
   */
  boxWaitMs?: number;
  /** Set once a box went unticked in this run: later boxes are skipped at once, since nobody is at the window. */
  boxAway?: { away: boolean };
  /** Called with the form's page when the run starts waiting on a box: it brings the window up and rings the terminal bell. */
  onBox?: (page: Page) => Promise<void>;
  /** Whether the run has been asked to stop (Ctrl+C): a wait for the box then ends at once, with nothing sent. */
  shouldStop?: () => boolean;
}

const PHONE_MESSAGE = 'Indeed asks you to verify your phone number. Do it in the browser window.';
/** What a dry run says it saw on the review step, where a live run would press Submit. */
const DRY_RUN_SUBMIT_SEEN: Record<SubmitState, string> = {
  enabled: `Submit is enabled, no "I'm not a robot" box`,
  box: `Indeed shows its "I'm not a robot" box above Submit`,
  disabled: 'Submit stays disabled, with no box in sight',
  missing: 'no Submit button in sight',
};
const CHANGE_POLL_MS = 250;
const MAX_SHOWN = 100;
/** How long, after Submit, the page gets to show how the application ended before the outcome counts as unknown. */
const AFTER_SUBMIT_MS = 30000;
const AFTER_SUBMIT_POLL_MS = 500;
/**
 * A field on a questions step that asks for a contact detail, by its whole label: it is filled from the profile, never by
 * the AI or a guess (spec 7.5). Only such plain labels count, so "Why do you want to join our company?" is a question.
 */
const CONTACT_LABEL = /^((full|first|last|your) )?name$|^surname$|^e-?mail( address)?$|^(mobile|phone)( number)?$/i;
const CONTACT_KINDS: ReadonlySet<string> = new Set(['text', 'email', 'tel']);

const shortText = (text: string): string => {
  const squashed = text.replace(/\s+/g, ' ').trim();
  return squashed.length > MAX_SHOWN ? `${squashed.slice(0, MAX_SHOWN - 1)}...` : squashed;
};

/** What a step is called in a reason or a log line: its own heading (the job's title is never one), else its address path. */
function stepName(step: FormStep): string {
  return step.headings[0] ?? step.path;
}

/**
 * Saves a copy of the step (the page body with scripts and tokens stripped and contact details masked, and the step as it
 * was read) to `<captureDir>/<jobKey>-<n>-<tag>.html` and `.json`, so an unplaced or stuck step can be studied and the
 * selectors corrected. Never throws; nothing is saved without a capture folder.
 */
export async function captureStep(
  page: Page,
  step: FormStep,
  options: Pick<FormOptions, 'captureDir' | 'job' | 'log'>,
  n: number,
  tag: string,
): Promise<void> {
  if (!options.captureDir) return;
  try {
    const html = await page.evaluate(() => document.body?.outerHTML ?? '').catch(() => '');
    await mkdir(options.captureDir, { recursive: true });
    const name = `${safeFilePart(options.job.id)}-${n}-${safeFilePart(tag)}`;
    await writeFile(join(options.captureDir, `${name}.html`), redact(stripHtml(html)), 'utf8');
    await writeFile(join(options.captureDir, `${name}.json`), redact(JSON.stringify(step, null, 2)), 'utf8');
    options.log?.info(`indeed: saved the ${tag} step of job ${options.job.id} to ${join(options.captureDir, `${name}.html`)} for inspection`);
  } catch (err) {
    options.log?.debug(`indeed: could not save the step (${describeFailure(err)})`);
  }
}

/** How long a step gets to be drawn: the loading page Apply now opens first, or a step whose fields come a moment late. */
const STEP_READY_MS = 15000;
const STEP_READY_POLL_MS = 500;

/**
 * Waits, within STEP_READY_MS, for the page to show a step the loop can act on: one with a field, a button that moves on
 * (Continue, Review, Submit, Apply anyway), or a confirmation. Indeed's loading page (TEXT.loadingPath) is never one: seen
 * 2026-11-06, read 1.5 seconds after Apply now, it held no field and no button, and the first step came a moment later.
 * Returns at once when the page leaves Indeed or shows its sign-in, which the loop deals with.
 */
async function waitForReadyStep(page: Page, domain: string): Promise<void> {
  const deadline = Date.now() + STEP_READY_MS;
  for (;;) {
    const url = page.url();
    if (!isIndeedUrl(url, domain) || (await isLoginPage(page))) return;
    let path = '';
    try {
      path = new URL(url).pathname;
    } catch {
      path = '';
    }
    if (!TEXT.loadingPath.test(path)) {
      const step = await readFormStep(page);
      const movesOn = step.buttons.some(
        (text) => TEXT.continueButton.test(text) || TEXT.reviewButton.test(text) || TEXT.submitButton.test(text) || TEXT.applyAnyway.test(text),
      );
      if (step.fields.length > 0 || movesOn || step.kind === 'confirmation' || (await isApplySuccessVisible(page))) return;
    }
    const remaining = deadline - Date.now();
    if (remaining <= 0) return;
    await page.waitForTimeout(Math.min(STEP_READY_POLL_MS, remaining));
  }
}

/** Waits, within `timeoutMs`, for the step to move on, or to show an error: a new signature, an alert, a field marked wrong, or a new address. */
async function waitForChange(page: Page, signature: string, url: string, timeoutMs: number): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    if (page.url() !== url) return;
    const step = await readFormStep(page);
    if (stepSignature(step) !== signature || step.alerts.length > 0 || step.fields.some((field) => field.invalid)) return;
    const remaining = deadline - Date.now();
    if (remaining <= 0) return;
    await page.waitForTimeout(Math.min(CHANGE_POLL_MS, remaining));
  }
}

/**
 * True when the resume step has a resume chosen: a resume choice that is checked or selected, a choice field already filled,
 * or no choice to make at all (the step shows the one resume on the profile). False when choices are offered and none is
 * taken, or the only field is a file to upload.
 */
async function resumeChosen(page: Page, step: FormStep): Promise<boolean> {
  // The callback below runs in the browser. Keep named functions out of it: tsx rewrites them with a helper the page lacks.
  const marked = await page
    .evaluate(
      (selector) =>
        Array.from(document.querySelectorAll(selector)).some(
          (el) =>
            (el instanceof HTMLInputElement && el.checked) ||
            el.getAttribute('aria-checked') === 'true' ||
            el.getAttribute('aria-pressed') === 'true' ||
            el.getAttribute('aria-selected') === 'true' ||
            /selected|checked|active/i.test(el.getAttribute('data-state') ?? ''),
        ),
      SELECTORS.resumeChoice,
    )
    .catch(() => false);
  if (marked) return true;
  const choices = step.fields.filter((field) => field.kind === 'radio' || field.kind === 'checkbox');
  if (choices.length > 0) return choices.some((field) => !field.empty);
  const files = step.fields.filter((field) => field.kind === 'file');
  return !(files.length > 0 && files.length === step.fields.length);
}

/** An answer for a contact or experience field from the profile's text: a choice field takes the option whose text matches it. */
function profileAnswer(field: FormField, value: string): Answer | undefined {
  if (field.kind === 'radio' || field.kind === 'checkbox' || field.kind === 'select') {
    const wanted = normalizeText(value);
    const index = (field.options ?? []).findIndex((option) => normalizeText(option.text) === wanted);
    return index >= 0 ? { optionIndexes: [index], source: 'rule' } : undefined;
  }
  return { text: value, source: 'rule' };
}

type StepOutcome = FormResult | undefined;

/**
 * After Submit nothing more is pressed: the page is only read until it shows how the application ended. A confirmation, or
 * Indeed saying the job is already applied to, means it went in. A refusal counts only when it is new since the press and
 * reads as one (TEXT.refusal); an alert that was there before, or says anything else, does not. A sign-in page is a session
 * lost after the submit, and a check goes to the owner as everywhere else. Leaving Indeed, a closed page, or nothing
 * recognisable within the time is an unknown outcome, saved for study: counted toward the caps and never tried again.
 */
async function awaitSubmitOutcome(
  page: Page,
  options: FormOptions,
  alertsBefore: readonly string[],
  result: (end: FormEnd, extra?: Partial<FormResult>) => FormResult,
  n: number,
): Promise<FormResult> {
  const deadline = Date.now() + (options.afterSubmitMs ?? AFTER_SUBMIT_MS);
  const checkOptions = { waitForEnter: options.waitForEnter, log: options.log, checks: options.checks };
  const before = new Set(alertsBefore);
  let last: FormStep | undefined;
  for (;;) {
    if (page.isClosed()) {
      options.log?.warn(`indeed: the form of job ${options.job.id} closed after Submit; its outcome is unknown`);
      return result('timeout');
    }
    if (await isLoginPage(page)) throw new SessionLostError('login', { submitAttempted: true });
    if (!isIndeedUrl(page.url(), options.domain)) {
      options.log?.warn(`indeed: the form of job ${options.job.id} left Indeed after Submit; its outcome is unknown`);
      return result('timeout');
    }
    if (await isCheckPage(page)) await passCheck(page, checkOptions);
    if (await isApplySuccessVisible(page)) return result('submitted');
    const step = await readFormStep(page);
    last = step;
    if (step.kind === 'confirmation') return result('submitted');
    const fresh = step.alerts.filter((alert) => !before.has(alert));
    if (fresh.some((alert) => TEXT.alreadyAppliedNotice.test(alert))) {
      options.log?.info(`indeed: Indeed says job ${options.job.id} is applied to`);
      return result('submitted');
    }
    const refusal = fresh.find((alert) => TEXT.refusal.test(alert));
    if (refusal !== undefined) return result('refused', { refusal });
    const remaining = deadline - Date.now();
    if (remaining <= 0) break;
    await page.waitForTimeout(Math.min(AFTER_SUBMIT_POLL_MS, remaining));
  }
  options.log?.warn(`indeed: no confirmation showed for job ${options.job.id} after Submit; its outcome is unknown`);
  if (last) await captureStep(page, last, options, n, 'after-submit');
  return result('timeout');
}

/**
 * Walks Indeed's application form (spec section 7.4): read the step, act on it by its kind, press Continue, and read what
 * comes next, until the review step (where a dry run stops and a live run presses Submit and only watches), or an end the
 * job cannot get past. Employer questions go through the answer pipeline, those Indeed filled in from a draft or an earlier
 * application too, so the answers sent are the ones the rules and saved answers give now; optional ones are left as they are
 * when the rules and the saved answers have nothing. Contact and experience fields come from the profile alone.
 */
export async function runApplyForm(page: Page, options: FormOptions): Promise<FormResult> {
  const settleMs = options.settleMs ?? BEHAVIOUR.settleMs;
  const afterContinueMs = options.afterContinueMs ?? BEHAVIOUR.afterContinueMs;
  const progress = options.progress ?? newFormProgress();
  const qa = progress.qa;
  let phoneAsked = false;
  let previousSignature: string | undefined;
  /** One more Continue is tried when a step does not move on, with no error, or with an error on no field the tool answered. */
  let continueRetried = false;
  /** The fields re-answered once on the current step after Indeed marked them wrong. */
  let reasked = new Set<string>();
  /** The fields answered on the current step, with the position of their pair in `qa`. */
  let answeredHere = new Map<string, number>();
  const result = (end: FormEnd, extra: Partial<FormResult> = {}): FormResult => ({ end, qa, submitPressed: progress.submitPressed, ...extra });
  const checkOptions = { waitForEnter: options.waitForEnter, log: options.log, checks: options.checks };

  const rejectPair = (selector: string): Answer | undefined => {
    const index = answeredHere.get(selector);
    if (index === undefined) return undefined;
    qa[index] = { ...qa[index], rejected: true };
    return qa[index].answer;
  };

  /** Fills a contact or experience field from the profile alone (spec 7.5). Undefined when the step can go on. */
  const fillFromProfile = async (field: FormField): Promise<StepOutcome> => {
    if (field.kind === 'file') return result('needs_document');
    const value = profileValueFor(field, options.profile, options.resume);
    const answer = value === undefined ? undefined : profileAnswer(field, value);
    if (answer === undefined) {
      options.log?.warn(`indeed: the profile has nothing for the required field "${shortText(field.label)}"`);
      return result('unanswered', { unanswered: questionOf(field) });
    }
    try {
      await fillField(page, field, answer);
    } catch (err) {
      options.log?.warn(`indeed: could not fill "${shortText(field.label)}" from the profile: ${describeFailure(err)}`);
      return result('fill_not_accepted');
    }
    return undefined;
  };

  /**
   * Answers an employer question through the pipeline and fills it. Undefined when the step can go on; a result when the job
   * ends here. A contact question goes to the profile instead. A field Indeed filled in keeps its value when the pipeline
   * has nothing for it. `rejected` is the answer Indeed has just refused, which the saved answers must not hand back.
   */
  const answerField = async (field: FormField, rejected?: Answer): Promise<StepOutcome> => {
    if (field.kind === 'file') return field.required ? result('needs_document') : undefined;
    if (CONTACT_KINDS.has(field.kind) && CONTACT_LABEL.test(field.label)) {
      if (field.prefilled && rejected === undefined) return undefined;
      return fillFromProfile(field);
    }
    const question = questionOf(field);
    if (field.kind === 'other' || question.text === '') {
      if (field.required && !field.prefilled) return result('unanswered', { unanswered: question });
      options.log?.debug(`indeed: leaving a ${field.kind} field with no label as it is`);
      return undefined;
    }
    options.log?.debug(`indeed: question (${question.type}${question.required ? '' : ', optional'}): ${question.text}`);
    const answered = await options.answer(question, { job: options.job, ...(rejected ? { rejected } : {}) });
    if (answered.kind === 'skip_job') return result('skip_job');
    if (answered.kind === 'stop_run') return result('stop_run');
    if (answered.kind === 'unanswered') {
      if (field.prefilled) {
        options.log?.debug(`indeed: nothing in the pipeline for "${shortText(question.text)}", keeping what Indeed filled in`);
        return undefined;
      }
      if (field.required) return result('unanswered', { unanswered: question });
      options.log?.info(`indeed: no rule or saved answer for the optional question "${shortText(question.text)}", leaving it empty`);
      return undefined;
    }
    qa.push({ question, answer: answered.answer });
    answeredHere.set(field.selector, qa.length - 1);
    try {
      await fillField(page, field, answered.answer);
    } catch (err) {
      options.log?.warn(`indeed: could not fill the answer to "${shortText(question.text)}": ${describeFailure(err)}`);
      rejectPair(field.selector);
      return result('fill_not_accepted');
    }
    return undefined;
  };

  /**
   * Indeed marked fields wrong after Continue: each is answered once more by the rules of its step's kind, and a second
   * refusal of a field ends the job. Contact and experience fields come from the profile alone; a refused field on a
   * documents step means a document is needed; on a step the tool does not know, the job stops there. When `retried` is 0,
   * no field could be named, and the caller treats the step as one that did not move on.
   */
  const retryInvalid = async (step: FormStep, n: number): Promise<{ outcome?: FormResult; retried: number }> => {
    const wrong = step.fields.filter((field) => field.invalid);
    // No field is marked: whatever was answered on this step is tried again.
    const targets = wrong.length > 0 ? wrong : step.fields.filter((field) => answeredHere.has(field.selector));
    if (targets.length === 0) return { retried: 0 };
    if (step.kind === 'documents') return { outcome: result('needs_document'), retried: targets.length };
    if (step.kind === 'unknown') {
      await captureStep(page, step, options, n, 'refused');
      return { outcome: result('unknown_step', { step: stepName(step) }), retried: targets.length };
    }
    for (const field of targets) {
      if (reasked.has(field.selector)) {
        options.log?.warn(`indeed: "${shortText(field.label)}" was refused twice, giving up on the job`);
        rejectPair(field.selector);
        return { outcome: result('fill_not_accepted'), retried: targets.length };
      }
      reasked.add(field.selector);
      const refused = rejectPair(field.selector);
      options.log?.warn(`indeed: Indeed did not take the answer to "${shortText(field.label)}", answering it once more`);
      // A field Indeed refuses is one it needs, whatever its marks said: seen 2026-11-06, a question labelled
      // "... *required" with no required attribute was left empty as optional, and refused. So it is answered as required.
      const needed: FormField = { ...field, prefilled: false, empty: true, required: true };
      const outcome = step.kind === 'contact' || step.kind === 'experience' ? await fillFromProfile(needed) : await answerField(needed, refused);
      if (outcome) return { outcome, retried: targets.length };
    }
    return { retried: targets.length };
  };

  for (let n = 1; n <= BEHAVIOUR.maxStepsPerJob; n += 1) {
    await page.waitForTimeout(settleMs);
    await waitForReadyStep(page, options.domain);
    await passCheck(page, checkOptions);
    if (await isLoginPage(page)) throw new SessionLostError('login', { submitAttempted: progress.submitPressed });
    const url = page.url();
    if (!isIndeedUrl(url, options.domain)) {
      options.log?.warn(`indeed: the form left Indeed, skipping job ${options.job.id}`);
      return result('external');
    }
    const step = await readFormStep(page);
    options.log?.info(`indeed: step ${n}, ${describeStep(step)}`);
    const signature = stepSignature(step);

    // The confirmation is read from the step's kind, or from the page's title and headings too, so a confirmation at an
    // address the rules do not know still counts. With nothing pressed in this walk it can only be an earlier application,
    // and the page must then hold no field, so a question that mentions applying cannot end the job. Once anything was
    // pressed, a confirmation means this walk sent the application, whichever button did it.
    const saysApplied = (progress.pressed || step.fields.length === 0) && (await isApplySuccessVisible(page));
    if (step.kind === 'confirmation' || saysApplied) {
      if (progress.pressed) return result('submitted');
      options.log?.info(`indeed: the form of job ${options.job.id} says it was applied to already`);
      return result('already_applied');
    }

    if (signature === previousSignature) {
      // Continue did not move on.
      if (step.kind === 'phone' && phoneAsked) {
        // The owner was asked once and the step is still there.
        await captureStep(page, step, options, n, 'phone');
        return result('unknown_step', { step: stepName(step) });
      }
      const errored = step.alerts.length > 0 || step.fields.some((field) => field.invalid);
      const retry = errored ? await retryInvalid(step, n) : { retried: 0 };
      if (retry.outcome) return retry.outcome;
      if (retry.retried === 0) {
        if (continueRetried) {
          options.log?.warn(`indeed: step ${n} did not move on after Continue twice, giving up on the job`);
          await captureStep(page, step, options, n, 'stuck');
          return result('timeout');
        }
        continueRetried = true;
      }
      await options.pace?.();
      if (!(await pressContinue(page))) {
        await captureStep(page, step, options, n, 'no-continue');
        return result('timeout');
      }
      progress.pressed = true;
      await waitForChange(page, signature, url, afterContinueMs);
      continue;
    }

    // A new step.
    previousSignature = signature;
    continueRetried = false;
    reasked = new Set();
    answeredHere = new Map();

    switch (step.kind) {
      case 'phone': {
        if (phoneAsked) {
          await captureStep(page, step, options, n, 'phone');
          return result('unknown_step', { step: stepName(step) });
        }
        phoneAsked = true;
        options.log?.warn('indeed: a phone verification step is showing, asking you to deal with it');
        await options.waitForEnter(PHONE_MESSAGE);
        // Whatever the owner did, the next read decides; the same step again ends the job above.
        continue;
      }
      case 'review': {
        if (options.dryRun) {
          // Submit and the box are only looked at, never pressed, so a dry run tells whether a live one would meet the box. A
          // form that closes while it is looked at still ends the job as a dry run, not an error.
          const state = await readSubmitState(page, options.submitEnableMs ?? BEHAVIOUR.submitEnableMs).catch((): SubmitState => 'missing');
          const seen = DRY_RUN_SUBMIT_SEEN[state];
          options.log?.info(`indeed: dry run, stopping at the review step of job ${options.job.id} without submitting (${seen})`);
          return result('dry_run');
        }
        if (!progress.pressed) {
          // Indeed opened the form straight on review: a job with no questions, or a draft an earlier walk left, sent as it is.
          options.log?.info(`indeed: job ${options.job.id} opened on its review step (no questions, or a saved draft); submitting it as it is`);
        }
        await options.pace?.();
        let submit = await readSubmitState(page, options.submitEnableMs ?? BEHAVIOUR.submitEnableMs);
        let alertsBefore = step.alerts;
        let boxTicked = false;
        if (submit === 'box') {
          // The tool never ticks the box. The owner ticks it in the window, if they are there, and the tool then presses
          // Submit (the owner's decision, 2026-11-07). Unticked in time, the job goes unsent and a later run tries it again,
          // and a box after that, with nobody at the window, stops the run.
          if (options.boxAway?.away) {
            options.log?.warn(
              `indeed: Indeed showed its "I'm not a robot" box again on job ${options.job.id}, after an earlier one went unticked; nothing was sent, and the run stops`,
            );
            return result('captcha_box', { stopRun: true });
          }
          const waitMs = options.boxWaitMs ?? 0;
          if (waitMs <= 0) {
            if (options.boxAway) options.boxAway.away = true;
            options.log?.warn(
              `indeed: Indeed showed its "I'm not a robot" box above Submit on job ${options.job.id}, and the run does not wait for it; nothing was sent, a later run tries the job again, and another box in this run stops it`,
            );
            return result('captcha_box');
          }
          const minutes = Math.round((waitMs / 60000) * 10) / 10;
          options.log?.warn(
            `indeed: Indeed shows its "I'm not a robot" box above Submit on job ${options.job.id}. Tick it in the browser window (and any picture puzzle it shows), and leave Submit to the tool: it presses Submit as soon as Indeed enables it. Waiting up to ${minutes} minute${minutes === 1 ? '' : 's'}.`,
          );
          await options.onBox?.(page).catch(() => {});
          const waited = await waitForBoxTicked(page, waitMs, {
            confirmed: async () => (await isApplySuccessVisible(page)) || (await readFormStep(page)).kind === 'confirmation',
            shouldStop: options.shouldStop,
          });
          if (waited === 'confirmed') {
            // Indeed's own confirmation, with the tool having pressed nothing: the owner pressed Submit.
            options.log?.info(`indeed: Indeed confirmed the application to job ${options.job.id} while the box showed (you pressed Submit)`);
            progress.submitPressed = true;
            progress.pressed = true;
            return result('submitted');
          }
          if (waited === 'stopped') {
            options.log?.warn(`indeed: stopping as asked while the box showed on job ${options.job.id}; nothing was sent`);
            return result('captcha_box');
          }
          if (waited === 'closed') {
            options.log?.warn(`indeed: the form of job ${options.job.id} closed while the box showed; nothing is counted as sent, and a later run looks at the job again`);
            return result('captcha_box');
          }
          if (waited === 'timeout') {
            if (options.boxAway) options.boxAway.away = true;
            options.log?.warn(`indeed: the box on job ${options.job.id} was not ticked in time, so nothing was sent; another box in this run stops it`);
            return result('captcha_box');
          }
          options.log?.info(`indeed: the box on job ${options.job.id} is ticked; pressing Submit`);
          boxTicked = true;
          submit = 'enabled';
          // What the page shows now, so an alert that came during the wait is not taken for Indeed's answer to the press.
          alertsBefore = (await readFormStep(page).catch(() => step)).alerts;
        }
        if (submit === 'disabled') {
          options.log?.warn(`indeed: Submit stayed disabled on job ${options.job.id}, so nothing was sent`);
          await captureStep(page, step, options, n, 'submit-disabled');
          return result('submit_disabled');
        }
        let pressed = false;
        if (submit !== 'missing') {
          try {
            pressed = await pressSubmit(page);
          } catch (err) {
            // Submit went between the tick and the press: the owner pressed it as the tool did. Indeed's answer decides below.
            if (!boxTicked) throw err;
          }
        }
        if (!pressed) {
          if (boxTicked) {
            progress.submitPressed = true;
            progress.pressed = true;
            return awaitSubmitOutcome(page, options, alertsBefore, result, n);
          }
          await captureStep(page, step, options, n, 'review');
          return result('timeout');
        }
        progress.submitPressed = true;
        progress.pressed = true;
        return awaitSubmitOutcome(page, options, alertsBefore, result, n);
      }
      case 'resume': {
        if (!(await resumeChosen(page, step))) {
          options.log?.warn(`indeed: no resume is chosen for job ${options.job.id}; add a resume to your Indeed profile`);
          return result('no_resume');
        }
        break;
      }
      case 'documents': {
        // A required document of any kind (a file, or a cover letter written in a box) skips the job: nothing is uploaded or written.
        if (step.fields.some((field) => field.required && field.empty)) return result('needs_document');
        break;
      }
      case 'contact':
      case 'experience': {
        for (const field of step.fields) {
          if (!field.required || !field.empty) continue;
          const outcome = await fillFromProfile(field);
          if (outcome) return outcome;
        }
        break;
      }
      case 'questions': {
        for (const field of step.fields) {
          const outcome = await answerField(field);
          if (outcome) return outcome;
        }
        break;
      }
      case 'requirements': {
        // The owner's decision (2026-11-06): when Indeed warns that the answers may not meet the employer's requirements,
        // apply anyway. Where Apply anyway leads has not been seen live, so a dry run stops here rather than press it.
        if (options.dryRun) {
          options.log?.info(`indeed: dry run, stopping at the employer's requirements warning of job ${options.job.id}; a live run presses Apply anyway`);
          return result('dry_run');
        }
        options.log?.info(`indeed: Indeed says the answers may not meet the employer's requirements; applying anyway, as you chose`);
        await options.pace?.();
        if (!(await pressApplyAnyway(page))) {
          await captureStep(page, step, options, n, 'requirements');
          return result('timeout');
        }
        progress.pressed = true;
        await waitForChange(page, signature, url, afterContinueMs);
        continue;
      }
      case 'unknown': {
        await captureStep(page, step, options, n, 'unknown');
        if (step.fields.some((field) => field.required && field.empty)) {
          return result('unknown_step', { step: stepName(step) });
        }
        options.log?.warn(`indeed: step ${n} is not one the tool knows, but nothing on it is required, so pressing Continue`);
        break;
      }
    }

    await options.pace?.();
    if (!(await pressContinue(page))) {
      await captureStep(page, step, options, n, 'no-continue');
      return result('timeout');
    }
    progress.pressed = true;
    await waitForChange(page, signature, url, afterContinueMs);
  }
  options.log?.warn(`indeed: the form of job ${options.job.id} ran past ${BEHAVIOUR.maxStepsPerJob} steps, giving up`);
  return result('timeout');
}
