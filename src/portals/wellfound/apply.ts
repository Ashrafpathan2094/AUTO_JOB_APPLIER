import type { Page } from 'playwright';
import { isOpenQuestion, type WriteNote } from '../../answering/note-writer';
import type { Profile } from '../../config/profile';
import type { ResumeText } from '../../config/resume';
import { describeFailure } from '../../core/failure-text';
import type { Logger } from '../../core/logger';
import type { Answer, JobMatch, JobRef, QuestionAnswerer } from '../../core/types';
import type { MatchJob } from '../../matching/job-matcher';
import { CAPTCHA_BOX_REASON } from '../indeed/apply';
import { fillField, profileValueFor } from '../indeed/form-fill';
import { questionOf, type FormField } from '../indeed/form-read';
import { SessionLostError } from '../indeed/page-state';
import type { CheckCounter } from '../indeed/session';
import { captureScreenshot } from '../naukri/apply';
import { excerptOf } from '../naukri/job-details';
import { companySiteSkip, skipForMatch } from '../match-gate';
import { DRY_RUN_REASON, type ApplyOutcome, type QaPair } from '../portal';
import {
  awaitSubmitOutcome,
  capturePopup,
  closePopup,
  disabledFields,
  openJobPopup,
  outcomeBefore,
  popupJobId,
  pressSubmit,
  readJobRecord,
  readPopup,
  showsProfileNotice,
  type JobRecord,
} from './popup';
import { BEHAVIOUR, TEXT, WELLFOUND_HOST } from './selectors';
import { isCheckPage, passCheck } from './session';

/** Why the run stops when Wellfound's popup shows the box for the second time in a run. */
export const WELLFOUND_BOX_STOP = 'Wellfound asked for "I\'m not a robot" a second time in this run. Run again in a few hours.';
/** The reason recorded when no note could be written: nothing was sent, and a later run tries the job again. */
export const NO_NOTE_REASON = 'no_note';
/** The reason recorded for a job asking more years than WELLFOUND_MAX_YEARS_REQUIRED (or the owner's own): nothing was sent. */
export const TOO_SENIOR_REASON = 'too_senior';
/** The reason recorded for a job that asks for Wellfound's own AI assessment before applying: nothing was sent. */
export const AI_ASSESSMENT_REASON = 'ai_assessment';
/**
 * The reason recorded for a job whose form Wellfound has turned off, its boxes disabled (often until the owner's Wellfound
 * profile is complete): nothing was filled or sent, and a later run tries the job again.
 */
export const FORM_DISABLED_REASON = 'form_disabled';
/**
 * Why a run stops when Wellfound has disabled the forms of two jobs in a row: the rest would very likely be disabled too. The
 * first wording is used when the popup showed its "update your profile" notice; the second when it showed none.
 */
export const FORM_DISABLED_STOP =
  'Wellfound disabled the application form of two jobs in a row and asks you to complete your Wellfound profile. Complete it at wellfound.com/profile/edit, then run again.';
export const FORM_DISABLED_STOP_NO_NOTICE =
  'Wellfound disabled the application form of two jobs in a row. Open one of them on Wellfound to see why, then run again.';
/** The pause before the boxes are looked at a second time, so a form still loading is not taken for one Wellfound turned off. */
const DISABLED_RECHECK_MS = 1500;

export interface WellfoundApplyOptions {
  answer: QuestionAnswerer;
  /** The owner's profile, and resume text when there is one: a name, email, or phone box is filled from these alone. */
  profile: Profile;
  resume?: ResumeText;
  /** Writes the note for an open question; without it, a job that asks one is left as `no_note`. */
  writeNote?: WriteNote;
  /** A job asking more years than this is skipped as too_senior, read from its popup. No limit when left out. */
  maxYearsRequired?: number;
  dryRun: boolean;
  checks: CheckCounter;
  /**
   * Jobs in a row whose form Wellfound had disabled, kept by the portal for the whole run: a second one in a row stops the run,
   * and a job whose form is not disabled sets it back to 0.
   */
  formDisabled?: { inARow: number };
  waitForEnter: (message: string) => Promise<void>;
  captureDir: string;
  screenshotDir: string;
  runId: string;
  /** The pause before Learn more and before the form's Apply (WELLFOUND_STEP_DELAY_*). No pause when left out. */
  pace?: () => Promise<void>;
  log?: Logger;
  /** How long a page gets to settle; checks shorten it. */
  settleMs?: number;
  /** How long, after Apply, the page gets to show how it ended; checks shorten it. */
  afterSendMs?: number;
  /** How long the popup's job record gets to arrive; checks shorten it. */
  recordWaitMs?: number;
  /** Scores the job against the resume before its form is filled. Left undefined, no job is scored. */
  matchJob?: MatchJob;
  /**
   * Scores a job whose popup shows it is applied to on the company's own site, from the description the popup's record gave
   * (AI_MATCH_COMPANY_SITE_JOBS). Nothing is pressed for it, and the job is skipped as before. Left undefined, none is scored.
   */
  scoreCompanySite?: MatchJob;
}

/** True only for an https address on wellfound.com: a link read from a page is not opened unless it passes. */
export function isWellfoundUrl(url: string): boolean {
  try {
    const parsed = new URL(url);
    return parsed.protocol === 'https:' && (parsed.hostname === WELLFOUND_HOST || parsed.hostname.endsWith(`.${WELLFOUND_HOST}`));
  } catch {
    return false;
  }
}

/** Text as one paragraph: every run of spaces, tabs, and line breaks becomes one space. */
const oneParagraph = (text: string): string => text.replace(/\s+/g, ' ').trim();

/** A description's markup as plain text, for the note when the record has no text of its own. */
const plainText = (html: string): string =>
  html
    .replace(/<\/?(?:br|p|div|li|ul|ol|tr|h[1-6])\b[^<>]*>/gi, ' ')
    .replace(/<[^<>]*>/g, '')
    .replace(/&nbsp;/gi, ' ')
    .replace(/&amp;/gi, '&')
    .replace(/\s+/g, ' ')
    .trim();

/**
 * A box asking only for the owner's name, email, or phone: by its input type, or by its whole label ("Phone number",
 * "Email *"). A question that only mentions such a word ("Have you built mobile apps? Tell us about one.") is not one.
 */
const CONTACT_LABEL = /^(e-?mail( address| id)?|phone( number| no\.?)?|mobile( number| no\.?)?|whatsapp( number)?|contact number)$/i;
const NAME_LABEL = /^((full|first|last|your) )?name$|^surname$/i;
const bareLabel = (label: string): string => label.replace(/[\s*:?]+$/, '').replace(/\s+/g, ' ').trim();
const isContactField = (field: FormField): boolean =>
  field.kind === 'email' || field.kind === 'tel' || CONTACT_LABEL.test(bareLabel(field.label)) || NAME_LABEL.test(bareLabel(field.label));

/**
 * Whether applyInPopup's loop may type in or choose on a box: never a file box (nothing is uploaded), nor a name, email, or
 * phone box the profile has nothing for (that one is left as it is, or fails the job as an unanswered question).
 */
const mayFill = (field: FormField, options: Pick<WellfoundApplyOptions, 'profile' | 'resume'>): boolean =>
  field.kind !== 'file' && (!isContactField(field) || (profileValueFor(field, options.profile, options.resume) ?? '').trim() !== '');

/** The boxes whose text is read back after filling; a choice, a date, or a number is the filler's to check. */
const READ_BACK_KINDS: ReadonlySet<FormField['kind']> = new Set(['text', 'textarea', 'email', 'tel']);

const sameText = (a: string, b: string): boolean => oneParagraph(a).toLowerCase() === oneParagraph(b).toLowerCase();

/**
 * Why the popup is not the job's own, or undefined when it is: a popup can only ever be applied in for the job it was opened
 * for. Its address must name the job's id, the job's own record must have come, and its title must be the record's (else the
 * job's) word for word. Anything less, and nothing in it is touched.
 */
function popupNotForJob(page: Page, title: string, record: JobRecord | undefined, job: JobRef): string | undefined {
  const named = popupJobId(page);
  if (named !== job.id) return `its address names ${named === undefined ? 'no job' : `job ${named}`}`;
  if (record === undefined) return "the job's own record never came";
  const wanted = record.title ?? job.title;
  if (title.trim() === '' || !sameText(title, wanted)) return `its title reads "${title || 'nothing'}"`;
  return undefined;
}

/** The slug of a job's own address (`/jobs/<id>-<slug>`), for the popup's address. Empty when the address has none. */
function slugOf(job: JobRef): string {
  try {
    const path = new URL(job.url).pathname;
    const prefix = `/jobs/${job.id}-`;
    return path.startsWith(prefix) ? decodeURIComponent(path.slice(prefix.length)) : '';
  } catch {
    return '';
  }
}

/**
 * Applies to one Wellfound job in its popup on the jobs list (spec section 6): Learn more on the job's card, a note for each
 * open question and the answer pipeline for the rest, every filled box read back, then the popup closed in a dry run or the
 * form's Apply pressed in a live one. Every outcome carries the answers given, and the job's description (from the popup's
 * record) for its links and addresses. Any tab the job opened is closed before the next one.
 */
export async function applyToWellfoundJob(page: Page, job: JobRef, options: WellfoundApplyOptions): Promise<ApplyOutcome> {
  const read: { text?: string; html?: string; match?: JobMatch } = {};
  const context = page.context();
  const opened: Page[] = [];
  const onPage = (other: Page) => {
    if (other !== page) opened.push(other);
  };
  context.on('page', onPage);
  let applied: ApplyOutcome;
  try {
    applied = await applyInPopup(page, job, options, read);
  } finally {
    context.off('page', onPage);
    for (const other of opened) if (!other.isClosed()) await other.close().catch(() => {});
  }
  const outcome = read.match === undefined ? applied : { ...applied, match: read.match };
  const text = read.text?.trim() === '' ? undefined : read.text;
  const html = read.html?.trim() === '' ? undefined : read.html;
  if (text === undefined && html === undefined) return outcome;
  const excerpt = excerptOf(text ?? html);
  return {
    ...outcome,
    description: { ...(text === undefined ? {} : { text }), ...(html === undefined ? {} : { html }) },
    job: outcome.job ?? { ...job, ...(excerpt === undefined ? {} : { descriptionExcerpt: excerpt }) },
  };
}

async function applyInPopup(
  page: Page,
  job: JobRef,
  options: WellfoundApplyOptions,
  read: { text?: string; html?: string; match?: JobMatch },
): Promise<ApplyOutcome> {
  if (!isWellfoundUrl(job.url)) {
    options.log?.warn(`wellfound: skipping job ${job.id}, its link is not an https Wellfound address`);
    return { status: 'skipped', reason: 'untrusted_job_url', qa: [], job };
  }
  const qa: QaPair[] = [];
  const shot = `wellfound-${options.runId}-${job.id}.png`.replace(/[^A-Za-z0-9_.-]/g, '_');
  const failed = async (reason: string, tag?: string): Promise<ApplyOutcome> => {
    if (tag !== undefined) await capturePopup(page, options.captureDir, job.id, tag, options.log);
    const screenshot = await captureScreenshot(page, options.screenshotDir, shot);
    return { status: 'failed', reason, qa, job, ...(screenshot ? { screenshot } : {}) };
  };
  const leave = async (outcome: ApplyOutcome): Promise<ApplyOutcome> => {
    await closePopup(page, options.log);
    return outcome;
  };

  await options.pace?.();
  const slug = slugOf(job);
  let how = await openJobPopup(page, job, slug);
  if (await isCheckPage(page)) {
    await passCheck(page, { checks: options.checks, waitForEnter: options.waitForEnter, log: options.log });
    how = await openJobPopup(page, job, slug);
  }
  if (!isWellfoundUrl(page.url())) return { status: 'skipped', reason: 'redirected_off_site', qa: [], job };
  if (TEXT.loginPath.test(new URL(page.url()).pathname)) throw new SessionLostError('login', { site: 'wellfound' });
  if (how === undefined) return failed("unknown_step: the job's popup did not open", 'no-popup');
  await page.waitForTimeout(options.settleMs ?? BEHAVIOUR.settleMs);

  const record = await readJobRecord(page, job.id, options.recordWaitMs);
  read.text = record?.description;
  read.html = record?.descriptionHtml;
  const popup = await readPopup(page);
  const notForJob = popupNotForJob(page, popup.title, record, job);
  if (notForJob !== undefined || record === undefined) {
    // The copy is taken with the popup still open, then the popup is closed: nothing in it is touched.
    const outcome = await failed(`unknown_step: the popup was not this job's own (${notForJob ?? "no record"})`, 'other-job-popup');
    await closePopup(page, options.log);
    return outcome;
  }
  if (record.applied || record.held) return leave({ status: 'skipped', reason: 'already_applied', qa, job });
  if (record.closed) {
    options.log?.info(`wellfound: job ${job.id} is closed (no longer live), so it is skipped`);
    return leave({ status: 'skipped', reason: 'no_apply_button', qa, job });
  }
  // The job as the gate is handed it: the record's own text, else its markup as plain text.
  const description = read.text ?? (read.html === undefined ? '' : plainText(read.html));
  if (record.offsiteUrl !== undefined) {
    // Never applied to: scored only when Wellfound is listed in AI_MATCH_COMPANY_SITE_JOBS, with the popup still open as for
    // the gate, and nothing in it pressed.
    const minYears = record.yearsExperienceMin;
    return leave(await companySiteSkip({ job, description, runId: options.runId, score: options.scoreCompanySite, qa, minYears }));
  }
  const maxYears = options.maxYearsRequired;
  if (maxYears !== undefined && record.yearsExperienceMin !== undefined && record.yearsExperienceMin > maxYears) {
    options.log?.info(`wellfound: job ${job.id} asks ${record.yearsExperienceMin} years or more, above ${maxYears}, so it is skipped`);
    return leave({ status: 'skipped', reason: TOO_SENIOR_REASON, qa, job });
  }
  if (record.aiAssessmentRequired) return leave({ status: 'skipped', reason: AI_ASSESSMENT_REASON, qa, job });
  if (popup.box) {
    // A check, counted with the page checks: the box is never ticked, so the job goes unsent and a later run tries it again.
    options.checks.seen += 1;
    const repeated = options.checks.seen > 1;
    await closePopup(page, options.log);
    options.log?.warn(`wellfound: the popup of job ${job.id} shows a check's box; the tool does not tick it, so nothing was sent`);
    return { status: 'skipped', reason: CAPTCHA_BOX_REASON, qa, job, ...(repeated ? { stopRequested: true, stopReason: WELLFOUND_BOX_STOP } : {}) };
  }
  if (!popup.hasSubmit && popup.fields.length === 0) return leave(await failed('unknown_step: the popup has no application form', 'no-form'));

  // Wellfound can turn a job's form off, every box in it disabled, beside a notice linking to "update your profile" (seen
  // 2026-11-07 on five jobs, each of which failed as unknown_step on a box that could not be filled). Before anything is
  // filled, scored, or written, such a form skips the job instead: nothing is sent, and a later run tries it again. The form
  // counts as turned off only when every box the loop below would fill is disabled, or some are and the notice shows, and still
  // so a moment later: a form with one box that opens after an earlier answer, or one still loading, goes through the loop.
  const fillable = popup.fields.filter((field) => mayFill(field, options));
  const turnedOff = async (): Promise<{ disabled: number; notice: boolean } | undefined> => {
    const disabled = (await disabledFields(page, fillable)).length;
    if (disabled === 0) return undefined;
    const notice = await showsProfileNotice(page);
    return disabled === fillable.length || notice ? { disabled, notice } : undefined;
  };
  let off = await turnedOff();
  if (off) {
    await page.waitForTimeout(DISABLED_RECHECK_MS);
    off = await turnedOff();
  }
  if (off) {
    options.log?.warn(
      `wellfound: Wellfound has disabled the form of job ${job.id} (${off.disabled} of ${fillable.length} boxes), so nothing was filled or sent; a later run tries it again` +
        (off.notice ? '. Wellfound asks you to complete your Wellfound profile: its notice in the popup links to "update your profile"' : ''),
    );
    // A copy of the popup, so the first real case shows what the notice says and where it links (its selector is a guess).
    await capturePopup(page, options.captureDir, job.id, 'form-disabled', options.log);
    // A second disabled form in a row means very likely every job's is: the run stops, saying what to do.
    const inARow = options.formDisabled ? (options.formDisabled.inARow += 1) : 1;
    const stop = inARow >= 2 ? { stopRequested: true, stopReason: off.notice ? FORM_DISABLED_STOP : FORM_DISABLED_STOP_NO_NOTICE } : {};
    return leave({ status: 'skipped', reason: FORM_DISABLED_REASON, qa, job, ...stop });
  }
  if (options.formDisabled) options.formDisabled.inARow = 0;

  if (options.matchJob) {
    const verdict = await options.matchJob({ job, description, minYears: record.yearsExperienceMin, runId: options.runId });
    const skip = skipForMatch(verdict, job, qa);
    if (skip) return leave(skip);
    if (verdict.kind === 'apply') read.match = verdict.match;
  }

  const typed: Array<{ field: FormField; text: string }> = [];
  const fill = async (field: FormField, answer: Answer): Promise<boolean> => {
    try {
      await fillField(page, field, answer);
      if (READ_BACK_KINDS.has(field.kind)) typed.push({ field, text: answer.text ?? '' });
      return true;
    } catch (err) {
      options.log?.warn(`wellfound: could not fill "${field.label}" (${describeFailure(err)})`);
      return false;
    }
  };
  const couldNotFill = async (field: FormField): Promise<ApplyOutcome> => leave(await failed(`unknown_step: the box "${field.label}" could not be filled`, 'popup'));

  for (const field of popup.fields) {
    if (field.kind === 'file') {
      if (field.required && field.empty) return leave({ status: 'skipped', reason: 'needs_document', qa, job });
      continue;
    }
    if (isContactField(field)) {
      // A name, email, or phone box takes the owner's own details from the profile, never from the AI or a guess (spec
      // section 6). Like Indeed's contact fields, it is not recorded as an answer.
      const value = profileValueFor(field, options.profile, options.resume);
      if (value === undefined || value.trim() === '') {
        if (!field.required || field.prefilled) continue;
        options.log?.warn(`wellfound: the profile has nothing for the required box "${field.label}" of job ${job.id}`);
        return leave({ status: 'failed', reason: 'unanswered_question', qa, job, blockedBy: { text: field.label, type: 'text' } });
      }
      if (!(await fill(field, { text: value, source: 'rule' }))) return couldNotFill(field);
      continue;
    }
    const question = questionOf(field);
    if (field.kind === 'textarea' && isOpenQuestion(field.label)) {
      const note = options.writeNote ? await options.writeNote({ question: field.label, job, description, maxLength: field.maxLength }) : undefined;
      if (note === undefined) {
        options.log?.info(`wellfound: no note could be written for job ${job.id}, so it is left for a later run`);
        return leave({ status: 'skipped', reason: NO_NOTE_REASON, qa, job });
      }
      // One paragraph, as the box is filled with it (the filler turns line breaks into spaces), so what is recorded is what was typed.
      const answer: Answer = { text: oneParagraph(note.text), source: 'note', provider: note.provider, model: note.model };
      if (!(await fill(field, answer))) return couldNotFill(field);
      qa.push({ question, answer });
      continue;
    }
    const result = await options.answer(question, { job });
    if (result.kind === 'skip_job') return leave({ status: 'skipped', reason: 'skipped_by_user', qa, job });
    if (result.kind === 'stop_run') return leave({ status: 'skipped', reason: 'stopped_by_user', qa, job, stopRequested: true });
    if (result.kind !== 'answer') {
      // An optional field, or one Wellfound filled in already, is left as it is when nothing can answer it.
      if (!field.required || field.prefilled) continue;
      return leave({ status: 'failed', reason: 'unanswered_question', qa, job, blockedBy: { text: question.text, type: question.type, ...(question.options ? { options: question.options } : {}) } });
    }
    if (!(await fill(field, result.answer))) return couldNotFill(field);
    qa.push({ question, answer: result.answer });
  }

  // Every typed box is read back: a box whose limit cut an answer short, or that took something else, is never sent.
  for (const { field, text } of typed) {
    const took = await page.locator(field.selector).inputValue({ timeout: 2000 }).catch(() => '');
    if (oneParagraph(took) !== oneParagraph(text)) {
      options.log?.warn(`wellfound: the box "${field.label}" of job ${job.id} did not take the answer in full, so nothing was sent`);
      return leave(await failed(`unknown_step: the box "${field.label}" did not take the answer in full`, 'popup'));
    }
  }

  if (options.dryRun) {
    options.log?.info(`wellfound: dry run, closing the popup of job ${job.id} without applying`);
    return leave({ status: 'skipped', reason: DRY_RUN_REASON, qa, job });
  }

  await options.pace?.();
  const before = await outcomeBefore(page);
  if (!(await pressSubmit(page))) {
    // An Apply that is missing or stays disabled, as a form asking for more than the tool can see may be.
    return leave(await failed(`unknown_step: the form's Apply did not show or stayed disabled (${popup.title || 'no title'})`, 'popup'));
  }
  const sent = await awaitSubmitOutcome(page, job.id, options.afterSendMs ?? BEHAVIOUR.afterSendMs, before);
  if (sent.outcome === 'sent') return leave({ status: 'applied', qa, job, submitAttempted: true });
  if (sent.outcome === 'refused') {
    await capturePopup(page, options.captureDir, job.id, 'refused', options.log);
    return leave({ status: 'failed', reason: `apply_refused: ${sent.refusal}`, refusal: sent.refusal, qa, job });
  }
  // Apply was pressed: the application may have gone in, so it counts toward the limits and is never tried again.
  await capturePopup(page, options.captureDir, job.id, 'after-apply', options.log);
  const screenshot = await captureScreenshot(page, options.screenshotDir, shot);
  options.log?.warn(`wellfound: no confirmation after Apply for job ${job.id}; check it on Wellfound's applications page`);
  return leave({ status: 'failed', reason: 'no_outcome', qa, job, submitAttempted: true, ...(screenshot ? { screenshot } : {}) });
}
