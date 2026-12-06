import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import type { Page } from 'playwright';
import type { Profile } from '../../config/profile';
import type { ResumeText } from '../../config/resume';
import { redact, safeFilePart, stripHtml } from '../../core/captures';
import { redactContacts } from '../../core/contacts';
import { describeFailure } from '../../core/failure-text';
import type { Logger } from '../../core/logger';
import type { Answer, JobRef, Question, QuestionAnswerer } from '../../core/types';
import type { QaPair } from '../portal';
import { SessionLostError } from '../indeed/page-state';
import type { CheckCounter } from '../indeed/session';
import {
  closeAfterSubmit,
  contactValueFor,
  countryCodeOption,
  factValueFor,
  fillField,
  tickLoneBox,
  formDialog,
  isContactField,
  isReviewPage,
  optionFor,
  pressLastButton,
  sentWordShows,
  untickFollow,
} from './form-fill';
import { normalizeText, questionKey } from '../../core/question-key';
import { describePage, isConsentBox, isDateSelect, isProfileSectionPage, footerKind, isResumeField, lastButton, entryNumbers, pageSignature, questionOf, readFormPage, type FormField, type FormPage } from './form-read';
import { isCheckPage, passCheck } from './session';
import { isLinkedInLoginUrl, LINKEDIN_JOB_TEXT } from './selectors';

export type FormEnd =
  | 'submitted'
  | 'dry_run'
  | 'skip_job'
  | 'stop_run'
  | 'unanswered'
  | 'fill_not_accepted'
  | 'no_resume'
  | 'needs_document'
  | 'unknown_step'
  /** A Work experience or Education page LinkedIn did not prefill wants more than profile.yaml states, and the AI is not to invent it. */
  | 'needs_profile_section'
  /** A required box that is not a consent (or any required box, with ticking switched off) is left to the owner: the job is skipped. */
  | 'required_box'
  /** LinkedIn's daily-limit message showed in the form. */
  | 'refused'
  /** Submit was pressed and LinkedIn's word that the application was sent did not show in time. */
  | 'timeout';

export interface FormResult {
  end: FormEnd;
  qa: QaPair[];
  /** With the `unanswered` end: the question no tier could answer. */
  unanswered?: Question;
  /** With the `unknown_step` end: the page and its heading, `page 4/5 "Additional Questions"`, or why the walk stopped. */
  step?: string;
  /** With the `refused` end: LinkedIn's message, as one line. */
  refusal?: string;
  /** True once Submit was pressed: from then on the application may have gone in, whatever the end says. */
  submitPressed: boolean;
}

/** What a walk has done so far, held by its caller so that nothing of it is lost when the walk ends in an error. */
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
  /** Whether the tiers may answer what a Work experience or Education page asks beyond what the profile states (LINKEDIN_FILL_PROFILE_SECTIONS). */
  fillProfileSections: boolean;
  /** Whether a required consent box is ticked (LINKEDIN_TICK_REQUIRED_CONSENTS); off, any required box ends the job as skipped. */
  tickRequiredConsents: boolean;
  /** Whether the review page's follow-company box stays ticked (LINKEDIN_FOLLOW_COMPANIES). */
  followCompanies: boolean;
  /** The pause before each big press: Next, Review, Submit, Discard (LINKEDIN_STEP_DELAY_*). */
  pace: () => Promise<void>;
  waitForEnter: (message: string) => Promise<void>;
  checks: CheckCounter;
  log?: Logger;
  /** Folder for masked copies of pages the walk cannot place; nothing is saved without it. */
  captureDir?: string;
  /** Whether a dry run saves a masked copy of the review page. It holds the owner's name and place, so it is saved only while debugging. */
  captureReview?: boolean;
  runId: string;
  shouldStop?: () => boolean;
  /** Where the walk keeps what it has done; the caller reads it after an error. A fresh one is made when left out. */
  progress?: FormProgress;
  /** Shortens the waits; checks use them. */
  readyMs?: number;
  advanceMs?: number;
  sentMs?: number;
}

/** The most pages one form may show before the walk gives up on it. */
export const MAX_FORM_PAGES = 15;
/** The most turns (a page's first visit and each retry of it) one form may take. */
const MAX_TURNS = 45;
/** How long the form gets to draw its first page after Easy Apply was pressed. */
const FORM_READY_MS = 10_000;
/** How long a page gets, after Next or Review, to change, show errors, or close. */
const ADVANCE_MS = 8_000;
/** How long, after Submit, LinkedIn gets to say the application was sent. */
const SENT_MS = 20_000;
const POLL_MS = 300;
const MAX_SHOWN = 100;

const shortText = (text: string): string => {
  const squashed = text.replace(/\s+/g, ' ').trim();
  return squashed.length > MAX_SHOWN ? `${squashed.slice(0, MAX_SHOWN - 1)}...` : squashed;
};

/** What a page is called in a reason: its counter and its own heading, `page 4/5 "Additional Questions"`. */
export function stepName(page: Pick<FormPage, 'counter' | 'section' | 'dialogHeading'>): string {
  const counter = page.counter ? `page ${page.counter.current}/${page.counter.total}` : 'a page';
  return `${counter} "${shortText(page.section || page.dialogHeading)}"`;
}

/**
 * Saves a masked copy of the page, or of the form's dialog alone, to `<captureDir>/<runId>-<jobId>-<tag>.html`, so a page the walk
 * cannot place can be studied and the selectors corrected. The masking is the study's own (stripHtml, redact, redactContacts): no
 * script, token, email address, or phone number is kept. Never throws; nothing is saved without a folder.
 */
export async function captureLinkedInPage(
  page: Page,
  options: { captureDir?: string; runId: string; jobId: string; log?: Logger },
  tag: string,
  scope: 'page' | 'dialog' = 'page',
): Promise<void> {
  if (!options.captureDir) return;
  try {
    const html =
      scope === 'dialog'
        ? await formDialog(page).first().evaluate((el) => el.outerHTML, undefined, { timeout: 5_000 })
        : await page.evaluate(() => document.body?.outerHTML ?? '');
    await mkdir(options.captureDir, { recursive: true });
    const file = join(options.captureDir, `${safeFilePart(options.runId)}-${safeFilePart(options.jobId)}-${safeFilePart(tag)}.html`);
    await writeFile(file, redactContacts(redact(stripHtml(html))), 'utf8');
    options.log?.info(`linkedin: saved the ${tag} page of job ${options.jobId} to ${file} for inspection`);
  } catch (err) {
    options.log?.debug(`linkedin: could not save the ${tag} page (${describeFailure(err)})`);
  }
}

/** Waits, within `timeoutMs`, for the form's first page to be drawn: a dialog with a footer button. Returns the read. */
async function waitForFormReady(page: Page, timeoutMs: number): Promise<FormPage> {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const read = await readFormPage(page);
    if (read.open && read.buttons.length > 0) return read;
    if (Date.now() >= deadline) return read;
    await page.waitForTimeout(POLL_MS);
  }
}

/** Waits, within `timeoutMs`, for the page to change (counter, progress, heading, last button), the dialog to close, the limit message to show, or a field error to appear. */
async function waitForChange(page: Page, signature: string, timeoutMs: number): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const read = await readFormPage(page);
    if (!read.open || read.limitMessage !== undefined || pageSignature(read) !== signature) return;
    // A refused press shows an error on a field: no reason to wait out the rest of the time.
    if (read.fields.some((field) => field.error !== '')) return;
    if (Date.now() >= deadline) return;
    await page.waitForTimeout(POLL_MS);
  }
}

/** True when a page's field needs the walk's attention: it is required and empty, or LinkedIn shows an error on it. */
export function needsAttention(field: FormField): boolean {
  return field.error !== '' || (field.required && !field.filled);
}

/**
 * What a field is told apart by on one page: its kind, its place, and its text. Two fields can share a text (a From month and a From
 * year), so the place is in it; and when answering one field reveals another above the rest, the places shift, so the text is in
 * it too: an entry kept for a field is found only by a field that still has that text at that place, and a stale one is never met.
 */
export function fieldKey(field: Pick<FormField, 'kind' | 'ordinal' | 'question'>): string {
  return `${field.kind}:${field.ordinal}:${normalizeText(field.question)}`;
}

/**
 * The fields of a page the walk asks about, in page order: those that need attention, less the resume choice, files, and lone boxes.
 * `widened` adds every other empty field the tiers may answer (not a contact field): used when a press was refused and nothing is
 * starred or marked, since LinkedIn can refuse a page over fields it never starred (the month and year selects of a work history).
 */
export function targetsOf(page: Pick<FormPage, 'fields'>, widened = false): FormField[] {
  return page.fields.filter(
    (field) =>
      field.kind !== 'file' &&
      field.kind !== 'checkbox' &&
      !isResumeField(field) &&
      (needsAttention(field) || (widened && !field.filled && !isContactField(field))),
  );
}

type Outcome = FormResult | undefined;

/**
 * Walks LinkedIn's Easy Apply form (spec 2026-12-06, section 4.4): each turn reads the open dialog, then answers what its page
 * needs and presses its last button, until the review page (where a dry run stops, and a live run presses Submit and waits for
 * LinkedIn's word that the application was sent) or an end the job cannot get past. A field that already holds a value is left as
 * it is (LinkedIn fills contact details and earlier answers), unless LinkedIn then shows an error on it. Every other required
 * field is asked through the answer tiers, once more with the refused answer when LinkedIn refuses it, and a second refusal ends
 * the job. The empty email and phone fields, if any, come from the profile. It stops at once when LinkedIn's limit message shows.
 */
export async function runLinkedInForm(page: Page, options: FormOptions): Promise<FormResult> {
  const progress = options.progress ?? newFormProgress();
  const qa = progress.qa;
  const result = (end: FormEnd, extra: Partial<FormResult> = {}): FormResult => ({ end, qa, submitPressed: progress.submitPressed, ...extra });
  const log = options.log;
  const capture = (tag: string, scope: 'page' | 'dialog' = 'page'): Promise<void> =>
    captureLinkedInPage(page, { captureDir: options.captureDir, runId: options.runId, jobId: options.job.id, log }, tag, scope);

  /** The questions asked on the current page: how many times, the last answer, and where its pair is in `qa`. */
  let asked = new Map<string, { count: number; answer: Answer; pair: number }>();
  /** Text boxes of the current page found to take whole numbers only (they refused text with "Invalid input"); asked as numbers from then on. */
  let numeric = new Set<string>();
  /** Fields of the current page whose profile fact was tried once (a Work experience or Education page). */
  let factsTried = new Set<string>();
  /** Required boxes of the current page already ticked once; one that comes back unticked is not ticked again. */
  let boxesTicked = new Set<string>();
  /** Fields of the current page already filled from the profile; one is filled that way once, then it goes to the tiers. */
  let fromProfile = new Set<string>();

  const sessionChecks = async (): Promise<void> => {
    if (isLinkedInLoginUrl(page.url())) throw new SessionLostError('login', { submitAttempted: progress.submitPressed, site: 'linkedin' });
    if (await isCheckPage(page)) await passCheck(page, { waitForEnter: options.waitForEnter, log, checks: options.checks });
  };

  /** Fills an empty email or phone field from the profile, with nothing recorded in `qa` and nothing logged of the value. */
  const fillContact = async (field: FormField): Promise<boolean> => {
    if (!isContactField(field) || (field.kind !== 'text' && field.kind !== 'select')) return false;
    const value = contactValueFor(field, options.profile);
    if (field.kind === 'select' && LINKEDIN_JOB_TEXT.countryCodeLabel.test(field.question.trim())) {
      // The option holding the dialling prefix of the profile's phone; none, or several, and the job ends as fill_not_accepted.
      const prefixed = countryCodeOption(field, options.profile.personal.phone);
      if (prefixed === undefined) return false;
      await fillField(page, field, { optionIndexes: [prefixed], source: 'rule' }, { type: 'select', log });
      return true;
    }
    if (value === undefined) return false;
    if (field.kind === 'select') {
      const index = optionFor(field, value);
      if (index === undefined) return false;
      await fillField(page, field, { optionIndexes: [index], source: 'rule' }, { type: 'select', log });
    } else {
      await fillField(page, field, { text: value, source: 'rule' }, { type: 'text', log });
    }
    return true;
  };

  /**
   * Fills a field of a Work experience or Education page with what the profile states for it, and records the answer in `qa` under
   * the section-prefixed text with source `rule` (these are the owner's own facts, not contact details). False when the profile
   * states nothing for the field.
   */
  const fillFact = async (field: FormField, section: string, entry: number): Promise<boolean> => {
    // A later entry of a repeated label (a second position) is not the current job: the profile states nothing for it.
    if (entry > 1) return false;
    const value = factValueFor(field.question, options.profile, options.resume);
    if (value === undefined || value.trim() === '') return false;
    const question = questionOf(field, section, false, entry);
    let answer: Answer;
    if (field.kind === 'select') {
      const index = optionFor(field, value);
      if (index === undefined) return false;
      answer = { optionIndexes: [index], source: 'rule' };
    } else if (field.kind === 'text' || field.kind === 'typeahead') {
      answer = { text: value, source: 'rule' };
    } else {
      return false;
    }
    await fillField(page, field, answer, { type: question.type, log });
    qa.push({ question, answer });
    return true;
  };

  /** Asks the tiers about one field and fills the answer. Undefined when the page can go on; a result when the job ends here. */
  const answerField = async (field: FormField, section: string, entry: number): Promise<Outcome> => {
    // A contact field is never asked of the tiers, never recorded in `qa`, and nothing of its value or options is logged.
    if (isContactField(field)) {
      log?.warn('linkedin: a contact field could not be filled from the profile, giving up on the job');
      return result('fill_not_accepted');
    }
    const key = fieldKey(field);
    const before = asked.get(key);
    // A text box that refused with "Invalid input" wants a number, whatever its wording said: it is asked again as one.
    if (before !== undefined && field.kind === 'text' && LINKEDIN_JOB_TEXT.invalidInput.test(field.error)) numeric.add(key);
    const question = questionOf(field, section, numeric.has(key), entry);
    if (before !== undefined && before.count >= 2) {
      log?.warn(`linkedin: "${shortText(field.question)}" was refused twice, giving up on the job`);
      return result('fill_not_accepted');
    }
    let rejected: Answer | undefined;
    if (before !== undefined) {
      qa[before.pair] = { ...qa[before.pair], rejected: true };
      rejected = before.answer;
      log?.warn(`linkedin: LinkedIn did not take the answer to "${shortText(field.question)}", answering it once more`);
    }
    log?.debug(`linkedin: question (${question.type}): ${shortText(question.text)}`);
    const answered = await options.answer(question, { job: options.job, ...(rejected ? { rejected } : {}) });
    if (answered.kind === 'skip_job') return result('skip_job');
    if (answered.kind === 'stop_run') return result('stop_run');
    if (answered.kind === 'unanswered') return result('unanswered', { unanswered: question });
    qa.push({ question, answer: answered.answer });
    asked.set(key, { count: (before?.count ?? 0) + 1, answer: answered.answer, pair: qa.length - 1 });
    try {
      const typed = await fillField(page, field, answered.answer, { type: question.type, log });
      // The record holds what was typed: a number answer goes in as the whole number.
      if (typed !== undefined && question.type === 'number' && typed !== answered.answer.text) {
        qa[qa.length - 1] = { question, answer: { ...answered.answer, text: typed } };
        asked.set(key, { count: (before?.count ?? 0) + 1, answer: qa[qa.length - 1].answer, pair: qa.length - 1 });
      }
    } catch (err) {
      log?.warn(`linkedin: could not fill the answer to "${shortText(question.text)}": ${describeFailure(err)}`);
      qa[qa.length - 1] = { ...qa[qa.length - 1], rejected: true };
      return result('fill_not_accepted');
    }
    return undefined;
  };

  /**
   * The required lone boxes of a page, the review page included: a consent is ticked (when the setting is on) and kept with the answers
   * as a multi-choice question whose one option is the box's label, chosen, from the rules; any other required box, or any with
   * ticking off, is left to the owner and the job is skipped. Undefined when the page can go on.
   */
  const tickOrSkipBoxes = async (read: FormPage): Promise<Outcome> => {
    for (const box of read.fields.filter((field) => field.kind === 'checkbox' && field.required && !field.filled)) {
      const key = fieldKey(box);
      if (!options.tickRequiredConsents || !isConsentBox(box) || boxesTicked.has(key)) {
        log?.warn(`linkedin: job ${options.job.id} has a required box the tool does not tick for you ("${shortText(box.question)}"), skipping it`);
        await capture('required-box');
        return result('required_box');
      }
      boxesTicked.add(key);
      try {
        await tickLoneBox(page, box);
      } catch (err) {
        log?.warn(`linkedin: could not tick the required box "${shortText(box.question)}": ${describeFailure(err)}`);
        return result('fill_not_accepted');
      }
      const question: Question = { key: questionKey(box.question, 'multi', [box.question]), text: box.question, type: 'multi', options: [box.question], required: true };
      qa.push({ question, answer: { optionIndexes: [0], source: 'rule' } });
    }
    return undefined;
  };

  /** The resume page: a ticked resume is kept, else the first is pressed; with none to press the job needs a resume LinkedIn does not have. */
  const chooseResume = async (read: FormPage): Promise<Outcome> => {
    const field = read.fields.find(isResumeField);
    if (field === undefined) return /^resume$/i.test(read.section.trim()) ? result('no_resume') : undefined;
    if (field.filled) return undefined;
    const first = field.options?.[0];
    if (first === undefined) return field.required ? result('no_resume') : undefined;
    try {
      await fillField(page, field, { optionIndexes: [0], source: 'rule' }, { type: 'single', log });
    } catch (err) {
      log?.warn(`linkedin: could not choose the resume: ${describeFailure(err)}`);
      return result('fill_not_accepted');
    }
    return undefined;
  };

  let signature: string | undefined;
  let pagesSeen = 0;
  let pressedHere = false;
  let read = await waitForFormReady(page, options.readyMs ?? FORM_READY_MS);

  for (let turn = 1; turn <= MAX_TURNS; turn += 1) {
    if (turn > 1) read = await readFormPage(page);
    await sessionChecks();
    if (!read.open) {
      log?.warn(`linkedin: the form of job ${options.job.id} is not open (it closed, or never drew)`);
      return result('unknown_step', { step: 'the form is not open' });
    }
    if (read.limitMessage !== undefined) return result('refused', { refusal: read.limitMessage });

    const now = pageSignature(read);
    if (now !== signature) {
      signature = now;
      pagesSeen += 1;
      pressedHere = false;
      asked = new Map();
      fromProfile = new Set();
      numeric = new Set();
      factsTried = new Set();
      boxesTicked = new Set();
      if (pagesSeen > MAX_FORM_PAGES) {
        log?.warn(`linkedin: the form of job ${options.job.id} ran past ${MAX_FORM_PAGES} pages, giving up`);
        await capture('unknown-step');
        return result('unknown_step', { step: `more than ${MAX_FORM_PAGES} pages` });
      }
      log?.info(`linkedin: ${describePage(read)}`);
    }

    // The resume and files first: a page that needs a document the account does not have ends here, before anything is typed.
    const needsFile = read.fields.some((field) => field.kind === 'file' && field.required && !read.fields.some(isResumeField));
    if (needsFile) {
      log?.warn(`linkedin: job ${options.job.id} asks for a document to upload, which the tool never does`);
      return result('needs_document');
    }

    const last = lastButton(read);
    const kind = footerKind(last);

    if (isReviewPage(read)) {
      // A required box that shows only on the review page is handled as on any other page, before the dry-run stop and any Submit.
      const reviewBox = await tickOrSkipBoxes(read);
      if (reviewBox) return reviewBox;
      if (!options.followCompanies && (await untickFollow(page, log).catch(() => false))) log?.debug('linkedin: unticked the follow-company box');
      if (options.dryRun) {
        log?.info(`linkedin: dry run, stopping at the review page of job ${options.job.id} without submitting`);
        if (options.captureReview === true) await capture('review', 'dialog');
        return result('dry_run');
      }
      if (options.shouldStop?.() === true) return result('stop_run');
      // Nothing is submitted over an empty required field, a field showing an error, or a required box left unticked.
      const reviewed = await readFormPage(page);
      if (reviewed.open && reviewed.fields.some(needsAttention)) {
        log?.warn(`linkedin: the review page of job ${options.job.id} still has an empty required field or an error, so nothing is submitted`);
        await capture('unknown-step');
        return result('unknown_step', { step: `${stepName(read)} with a field still open` });
      }
      await options.pace();
      // Submit counts as pressed only from the moment of the click: a press that fails before it sent nothing.
      await pressLastButton(page, last, () => {
        progress.submitPressed = true;
        progress.pressed = true;
      });
      return awaitSent(read);
    }

    const resumeOutcome = await chooseResume(read);
    if (resumeOutcome) return resumeOutcome;

    let targets = targetsOf(read);
    // A press that did not move on, with nothing starred, empty, or marked wrong: LinkedIn may want fields it never starred.
    if (pressedHere && targets.length === 0) targets = targetsOf(read, true);
    const boxOutcome = await tickOrSkipBoxes(read);
    if (boxOutcome) return boxOutcome;
    if (pressedHere && targets.length === 0) {
      log?.warn(`linkedin: ${stepName(read)} of job ${options.job.id} did not move on, and nothing on it is refused or empty`);
      await capture('unknown-step');
      return result('unknown_step', { step: stepName(read) });
    }
    const entries = entryNumbers(read.fields, read.section);
    // The fields of a Work experience or Education page, and, with filling off, the month and year selects of a history wherever they
    // are (whatever the page heading), are about the owner's history: what the profile states is typed from it, with no tier and no AI.
    // The rest is asked of the tiers only when the owner allows it; otherwise it stays empty, and a page LinkedIn then refuses ends
    // the job as skipped.
    const onProfilePage = isProfileSectionPage(read.section);
    const aboutHistory = (field: FormField): boolean => onProfilePage || (!options.fillProfileSections && isDateSelect(field));
    let toAsk = targets.filter((field) => !aboutHistory(field));
    const historyTargets = targets.filter(aboutHistory);
    if (historyTargets.length > 0) {
      const rest: FormField[] = [];
      for (const field of historyTargets) {
        const key = fieldKey(field);
        if (!factsTried.has(key)) {
          factsTried.add(key);
          let filled = false;
          try {
            filled = await fillFact(field, read.section, entries.get(field.ordinal) ?? 1);
          } catch (err) {
            log?.warn(`linkedin: could not fill "${shortText(field.question)}" from the profile: ${describeFailure(err)}`);
            return result('fill_not_accepted');
          }
          if (filled) continue;
        }
        rest.push(field);
      }
      if (!options.fillProfileSections) {
        if (pressedHere && rest.length > 0) {
          log?.warn(`linkedin: ${stepName(read)} of job ${options.job.id} wants more than the profile states, and filling it is off; skipping the job`);
          return result('needs_profile_section');
        }
      } else {
        toAsk = [...toAsk, ...rest];
      }
    }
    for (const field of toAsk) {
      const key = fieldKey(field);
      if (!fromProfile.has(key) && !asked.has(key) && !field.filled) {
        fromProfile.add(key);
        let filled = false;
        try {
          filled = await fillContact(field);
        } catch {
          // Nothing of the field, its value, or its options goes into the log.
          log?.warn('linkedin: a contact field could not be filled from the profile, giving up on the job');
          return result('fill_not_accepted');
        }
        if (filled) continue;
      }
      const outcome = await answerField(field, read.section, entries.get(field.ordinal) ?? 1);
      if (outcome) return outcome;
    }

    if (kind !== 'advance' && kind !== 'review') {
      log?.warn(`linkedin: ${stepName(read)} of job ${options.job.id} has no button the tool knows (${last === '' ? 'none' : `"${shortText(last)}"`})`);
      await capture('unknown-step');
      return result('unknown_step', { step: stepName(read) });
    }
    await options.pace();
    await pressLastButton(page, last);
    progress.pressed = true;
    pressedHere = true;
    await waitForChange(page, now, options.advanceMs ?? ADVANCE_MS);
  }
  log?.warn(`linkedin: the form of job ${options.job.id} took more than ${MAX_TURNS} turns, giving up`);
  await capture('unknown-step');
  return result('unknown_step', { step: `more than ${MAX_TURNS} turns` });

  /**
   * After Submit nothing more is pressed: the page is only read until LinkedIn says the application was sent. A sign-in page is a
   * session lost after the submit, a check goes to the owner. No word in time, a limit message included, is `timeout`, which the
   * caller looks into.
   */
  async function awaitSent(before: FormPage): Promise<FormResult> {
    const deadline = Date.now() + (options.sentMs ?? SENT_MS);
    for (;;) {
      await sessionChecks();
      if (await sentWordShows(page)) {
        log?.info(`linkedin: LinkedIn says the application to job ${options.job.id} was sent`);
        await closeAfterSubmit(page, log);
        return result('submitted');
      }
      // A limit message after Submit is not a refusal: the application may have gone in, so it is read as no word (the job page is
      // looked at, and the job is counted and never tried again).
      if (Date.now() >= deadline) break;
      await page.waitForTimeout(POLL_MS);
    }
    log?.warn(`linkedin: no word that the application to job ${options.job.id} was sent showed after Submit (${stepName(before)}); its outcome is unknown`);
    return result('timeout');
  }
}
