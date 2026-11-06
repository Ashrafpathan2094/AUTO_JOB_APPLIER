import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import type { Page } from 'playwright';
import type { Profile } from '../../config/profile';
import type { ResumeText } from '../../config/resume';
import { describeFailure } from '../../core/failure-text';
import type { Logger } from '../../core/logger';
import { normalizeText } from '../../core/question-key';
import type { Answer, JobRef, Question, QuestionAnswerer } from '../../core/types';
import type { QaPair } from '../portal';
import { fillField, pressApplyAnyway, pressContinue, pressSubmit, profileValueFor, stepSignature } from './form-fill';
import { describeStep, questionOf, readFormStep, type FormField, type FormStep } from './form-read';
import { isApplySuccessVisible, isIndeedUrl, isLoginPage, SessionLostError } from './page-state';
import { BEHAVIOUR, SELECTORS, TEXT } from './selectors';
import { passCheck, type CheckCounter } from './session';

export type FormEnd =
  | 'submitted'
  /** The form showed its confirmation before anything was submitted: the job was applied to already. */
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
  | 'timeout';

export interface FormResult {
  end: FormEnd;
  qa: QaPair[];
  /** With the `unanswered` end: the question no tier could answer, or the required field the profile could not fill. */
  unanswered?: Question;
  /** With the `refused` end: the text of the message Indeed showed instead of taking the application. */
  refusal?: string;
  /** With the `unknown_step` end: the heading (else the path) of the step the tool could not place. */
  step?: string;
  /** True once Submit was pressed: from then on the application may have gone in, whatever the end says. */
  submitPressed: boolean;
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
  /** How long to wait, after Continue or Submit, for the step to change or an error to show. Defaults to BEHAVIOUR.afterContinueMs. */
  afterContinueMs?: number;
}

const PHONE_MESSAGE = 'Indeed asks you to verify your phone number. Do it in the browser window.';
const CHANGE_POLL_MS = 250;
const MAX_SHOWN = 100;

const shortText = (text: string): string => {
  const squashed = text.replace(/\s+/g, ' ').trim();
  return squashed.length > MAX_SHOWN ? `${squashed.slice(0, MAX_SHOWN - 1)}...` : squashed;
};

/** Masks email addresses and Indian mobile numbers, as the study script does, so a capture holds no contact details. */
function redact(text: string): string {
  return text
    .replace(/[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/g, 'candidate@example.com')
    .replace(/(?<!\d)(?:\+?91[-\s]?)?[6-9]\d{9}(?!\d)/g, '9999999999');
}

/** Drops script blocks and hidden inputs (which can carry tokens) from an HTML capture. */
function stripHtml(html: string): string {
  return html.replace(/<script[\s\S]*?<\/script>/gi, '').replace(/<input\b[^>]*type=["']?hidden["']?[^>]*>/gi, '');
}

/** Anything outside letters, digits, underscore, and hyphen becomes an underscore, so a job key cannot add a path segment. */
function safeFilePart(value: string): string {
  return value.replace(/[^A-Za-z0-9_-]/g, '_');
}

/**
 * Saves a copy of the step (the page body with scripts stripped and contact details masked, and the step as it was read)
 * to `<captureDir>/<jobKey>-<n>-<tag>.html` and `.json`, so an unplaced or stuck step can be studied and the selectors
 * corrected. Never throws; nothing is saved without a capture folder.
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
 * (Continue, Review, Submit), or a confirmation. Indeed's loading page (TEXT.loadingPath) is never one: seen 2026-11-06, read
 * 1.5 seconds after Apply now, it held no field and no button, and the first step came a moment later. Returns at once when
 * the page leaves Indeed or shows its sign-in, which the loop deals with.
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
 * Walks Indeed's application form (spec section 7.4): read the step, act on it by its kind, press Continue, and read what
 * comes next, until the confirmation, the review step of a dry run, or an end the job cannot get past. Required questions
 * go through the answer pipeline; optional ones are asked too, and left empty when the rules and the saved answers have
 * nothing (the pipeline's AI and guess tiers do not answer optional questions). Fields Indeed filled in are left alone.
 */
export async function runApplyForm(page: Page, options: FormOptions): Promise<FormResult> {
  const settleMs = options.settleMs ?? BEHAVIOUR.settleMs;
  const afterContinueMs = options.afterContinueMs ?? BEHAVIOUR.afterContinueMs;
  const qa: QaPair[] = [];
  let submitPressed = false;
  let phoneAsked = false;
  let previousSignature: string | undefined;
  /** One more Continue is tried when a step does not move on and shows no error. */
  let continueRetried = false;
  /** The fields re-answered once on the current step after Indeed marked them wrong. */
  let reasked = new Set<string>();
  /** The fields answered on the current step, with the position of their pair in `qa`. */
  let answeredHere = new Map<string, number>();
  const result = (end: FormEnd, extra: Partial<FormResult> = {}): FormResult => ({ end, qa, submitPressed, ...extra });
  const checkOptions = { waitForEnter: options.waitForEnter, log: options.log, checks: options.checks };

  const rejectPair = (selector: string): void => {
    const index = answeredHere.get(selector);
    if (index !== undefined) qa[index] = { ...qa[index], rejected: true };
  };

  /** Asks the pipeline for a field's answer and fills it. Undefined when the step can go on; a result when the job ends here. */
  const answerField = async (field: FormField): Promise<StepOutcome> => {
    if (field.kind === 'file') return field.required ? result('needs_document') : undefined;
    const question = questionOf(field);
    if (field.kind === 'other' || question.text === '') {
      if (field.required) return result('unanswered', { unanswered: question });
      options.log?.debug(`indeed: leaving an optional ${field.kind} field with no label empty`);
      return undefined;
    }
    options.log?.debug(`indeed: question (${question.type}${question.required ? '' : ', optional'}): ${question.text}`);
    const answered = await options.answer(question, { job: options.job });
    if (answered.kind === 'skip_job') return result('skip_job');
    if (answered.kind === 'stop_run') return result('stop_run');
    if (answered.kind === 'unanswered') {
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

  /** Fills a required empty contact or experience field from the profile alone (spec 7.5). */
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

  /** Indeed marked fields wrong after Continue: each is answered once more; a second rejection of a field ends the job. */
  const retryInvalid = async (step: FormStep): Promise<StepOutcome> => {
    const wrong = step.fields.filter((field) => field.invalid);
    // No field is marked: whatever was answered on this step is tried again.
    const targets = wrong.length > 0 ? wrong : step.fields.filter((field) => answeredHere.has(field.selector));
    if (targets.length === 0) return undefined;
    for (const field of targets) {
      if (reasked.has(field.selector)) {
        options.log?.warn(`indeed: "${shortText(field.label)}" was refused twice, giving up on the job`);
        rejectPair(field.selector);
        return result('fill_not_accepted');
      }
      reasked.add(field.selector);
      rejectPair(field.selector);
      options.log?.warn(`indeed: Indeed did not take the answer to "${shortText(field.label)}", answering it once more`);
      // A field Indeed refuses is one it needs, whatever its marks said: seen 2026-11-06, a question labelled
      // "... *required" with no required attribute was left empty as optional, and refused. So it is answered as required.
      const outcome = await answerField({ ...field, prefilled: false, empty: true, required: true });
      if (outcome) return outcome;
    }
    return undefined;
  };

  for (let n = 1; n <= BEHAVIOUR.maxStepsPerJob; n += 1) {
    await page.waitForTimeout(settleMs);
    await waitForReadyStep(page, options.domain);
    await passCheck(page, checkOptions);
    if (await isLoginPage(page)) throw new SessionLostError('login', { submitAttempted: submitPressed });
    const url = page.url();
    if (!isIndeedUrl(url, options.domain)) {
      options.log?.warn(`indeed: the form left Indeed, skipping job ${options.job.id}`);
      return result('external');
    }
    const step = await readFormStep(page);
    options.log?.info(`indeed: step ${n}, ${describeStep(step)}`);
    const signature = stepSignature(step);

    // The confirmation is read from the step's kind, or from the page's title and headings too, so a confirmation at an
    // address the rules do not know still counts. Before Submit it can only be an earlier application, and the page must
    // then hold no field, so a question that mentions applying cannot end the job. Before Submit it is that earlier one.
    const saysApplied = (submitPressed || step.fields.length === 0) && (await isApplySuccessVisible(page));
    if (step.kind === 'confirmation' || saysApplied) {
      if (submitPressed) return result('submitted');
      options.log?.info(`indeed: the form of job ${options.job.id} says it was applied to already`);
      return result('already_applied');
    }

    if (signature === previousSignature) {
      // Continue, or Submit, did not move on.
      if (submitPressed) {
        const refusal = step.alerts.find((alert) => TEXT.refusal.test(alert)) ?? step.alerts[0];
        if (refusal !== undefined) return result('refused', { refusal });
        await captureStep(page, step, options, n, 'after-submit');
        return result('timeout');
      }
      const errored = step.alerts.length > 0 || step.fields.some((field) => field.invalid);
      if (errored) {
        const outcome = await retryInvalid(step);
        if (outcome) return outcome;
      } else if (continueRetried) {
        options.log?.warn(`indeed: step ${n} did not move on after Continue twice, giving up on the job`);
        await captureStep(page, step, options, n, 'stuck');
        return result('timeout');
      } else {
        continueRetried = true;
      }
      if (!(await pressContinue(page))) {
        await captureStep(page, step, options, n, 'no-continue');
        return result('timeout');
      }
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
          return result('unknown_step', { step: step.headings[0] ?? step.path });
        }
        phoneAsked = true;
        options.log?.warn('indeed: a phone verification step is showing, asking you to deal with it');
        await options.waitForEnter(PHONE_MESSAGE);
        // Whatever the owner did, the next read decides; the same step again ends the job above.
        continue;
      }
      case 'review': {
        if (options.dryRun) {
          options.log?.info(`indeed: dry run, stopping at the review step of job ${options.job.id} without submitting`);
          return result('dry_run');
        }
        if (!(await pressSubmit(page))) {
          await captureStep(page, step, options, n, 'review');
          return result('timeout');
        }
        submitPressed = true;
        await waitForChange(page, signature, url, afterContinueMs);
        continue;
      }
      case 'resume': {
        if (!(await resumeChosen(page, step))) {
          options.log?.warn(`indeed: no resume is chosen for job ${options.job.id}; add a resume to your Indeed profile`);
          return result('no_resume');
        }
        break;
      }
      case 'documents': {
        if (step.fields.some((field) => field.kind === 'file' && field.required && field.empty)) return result('needs_document');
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
          if (field.prefilled) continue;
          const outcome = await answerField(field);
          if (outcome) return outcome;
        }
        break;
      }
      case 'requirements': {
        // The owner's decision (2026-11-06): when Indeed warns that the answers may not meet the employer's requirements,
        // apply anyway. In a dry run this only moves on to the review step, which still stops before Submit.
        options.log?.info(`indeed: Indeed says the answers may not meet the employer's requirements; applying anyway, as you chose`);
        if (!(await pressApplyAnyway(page))) {
          await captureStep(page, step, options, n, 'requirements');
          return result('timeout');
        }
        await waitForChange(page, signature, url, afterContinueMs);
        continue;
      }
      case 'unknown': {
        await captureStep(page, step, options, n, 'unknown');
        if (step.fields.some((field) => field.required && field.empty)) {
          return result('unknown_step', { step: step.headings[0] ?? step.path });
        }
        options.log?.warn(`indeed: step ${n} is not one the tool knows, but nothing on it is required, so pressing Continue`);
        break;
      }
    }

    if (!(await pressContinue(page))) {
      await captureStep(page, step, options, n, 'no-continue');
      return result('timeout');
    }
    await waitForChange(page, signature, url, afterContinueMs);
  }
  options.log?.warn(`indeed: the form of job ${options.job.id} ran past ${BEHAVIOUR.maxStepsPerJob} steps, giving up`);
  return result('timeout');
}
