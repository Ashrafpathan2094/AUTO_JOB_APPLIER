import type { Page } from 'playwright';
import { isOpenQuestion, type WriteNote } from '../../answering/note-writer';
import type { Profile } from '../../config/profile';
import type { ResumeText } from '../../config/resume';
import { describeFailure } from '../../core/failure-text';
import type { Logger } from '../../core/logger';
import type { Answer, JobRef, QuestionAnswerer } from '../../core/types';
import { CAPTCHA_BOX_REASON } from '../indeed/apply';
import { fillField, profileValueFor } from '../indeed/form-fill';
import { questionOf, type FormField } from '../indeed/form-read';
import { SessionLostError } from '../indeed/page-state';
import type { CheckCounter } from '../indeed/session';
import { captureScreenshot } from '../naukri/apply';
import { DRY_RUN_REASON, EXTERNAL_APPLY_REASON, type ApplyOutcome, type QaPair } from '../portal';
import { readJobPage } from './job-page';
import { awaitSendOutcome, capturePanel, closePanel, openPanel, pressSend, readPanel, type PanelRead } from './panel';
import { BEHAVIOUR, WELLFOUND_HOST } from './selectors';
import { isCheckPage, passCheck } from './session';

/** Why the run stops when Wellfound's panel shows the box for the second time in a run. */
export const WELLFOUND_BOX_STOP = 'Wellfound asked for "I\'m not a robot" a second time in this run. Run again in a few hours.';
/** The reason recorded when no note could be written: nothing was sent, and a later run tries the job again. */
export const NO_NOTE_REASON = 'no_note';

export interface WellfoundApplyOptions {
  answer: QuestionAnswerer;
  /** The owner's profile, and resume text when there is one: a name, email, or phone box is filled from these alone. */
  profile: Profile;
  resume?: ResumeText;
  /** Writes the note for an open question; without it, a job that asks one is left as `no_note`. */
  writeNote?: WriteNote;
  /** The job's description, from the search, for the note. */
  description: string;
  dryRun: boolean;
  checks: CheckCounter;
  waitForEnter: (message: string) => Promise<void>;
  captureDir: string;
  screenshotDir: string;
  runId: string;
  /** The pause before Apply and before Send (WELLFOUND_STEP_DELAY_*). No pause when left out. */
  pace?: () => Promise<void>;
  log?: Logger;
  /** How long a page gets to settle; checks shorten it. */
  settleMs?: number;
  /** How long, after Send, the page gets to show how it ended; checks shorten it. */
  afterSendMs?: number;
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

const words = (text: string): string[] => text.toLowerCase().split(/[^a-z0-9]+/).filter((word) => word.length > 2);

/** Text as one paragraph: every run of spaces, tabs, and line breaks becomes one space. */
const oneParagraph = (text: string): string => text.replace(/\s+/g, ' ').trim();

/** A box asking for the owner's name, email, or phone: by its input type, or by its label. */
const CONTACT_WORDS = /\b(e-?mail|phone|mobile|whatsapp)\b/i;
const NAME_LABEL = /^((full|first|last|your) )?name$|^surname$/i;
const isContactField = (field: FormField): boolean =>
  field.kind === 'email' || field.kind === 'tel' || CONTACT_WORDS.test(field.label) || NAME_LABEL.test(field.label.trim());

/** True when the panel names the job or its company: Apply on a page can only ever be sent for the job the page is about. */
function panelIsForJob(panel: PanelRead, job: JobRef): boolean {
  const said = new Set(panel.headings.flatMap(words));
  const title = words(job.title);
  const company = words(job.company);
  const share = (list: string[]) => list.length > 0 && list.filter((word) => said.has(word)).length >= Math.ceil(list.length / 2);
  return share(title) || share(company);
}

/**
 * Applies to one Wellfound job (spec section 6): its page, its apply panel, a note for each open question and the answer
 * pipeline for the rest, then Cancel in a dry run or Send in a live one. Every outcome carries the answers given, and the
 * job's description (the search's text, and the job page's markup once it was read) for its links and addresses.
 */
export async function applyToWellfoundJob(page: Page, job: JobRef, options: WellfoundApplyOptions): Promise<ApplyOutcome> {
  const read: { html?: string } = {};
  const outcome = await applyOnPage(page, job, options, read);
  const text = options.description.trim() === '' ? undefined : options.description;
  if (text === undefined && read.html === undefined) return outcome;
  return { ...outcome, description: { ...(text === undefined ? {} : { text }), ...(read.html === undefined ? {} : { html: read.html }) } };
}

async function applyOnPage(page: Page, job: JobRef, options: WellfoundApplyOptions, read: { html?: string }): Promise<ApplyOutcome> {
  if (!isWellfoundUrl(job.url)) {
    options.log?.warn(`wellfound: skipping job ${job.id}, its link is not an https Wellfound address`);
    return { status: 'skipped', reason: 'untrusted_job_url', qa: [], job };
  }
  const settleMs = options.settleMs ?? BEHAVIOUR.settleMs;
  const qa: QaPair[] = [];
  const shot = `wellfound-${options.runId}-${job.id}.png`.replace(/[^A-Za-z0-9_.-]/g, '_');
  const failed = async (reason: string, tag?: string): Promise<ApplyOutcome> => {
    if (tag !== undefined) await capturePanel(page, options.captureDir, job.id, tag, options.log);
    const screenshot = await captureScreenshot(page, options.screenshotDir, shot);
    return { status: 'failed', reason, qa, job, ...(screenshot ? { screenshot } : {}) };
  };

  await page.goto(job.url, { waitUntil: 'domcontentloaded' });
  await page.waitForTimeout(settleMs);
  if (await isCheckPage(page)) await passCheck(page, { checks: options.checks, waitForEnter: options.waitForEnter, log: options.log });
  if (!isWellfoundUrl(page.url())) return { status: 'skipped', reason: 'redirected_off_site', qa: [], job };
  if (/^\/(login|users\/sign_in)/.test(new URL(page.url()).pathname)) throw new SessionLostError('login', { site: 'wellfound' });

  const { state, descriptionHtml } = await readJobPage(page, job.id);
  read.html = descriptionHtml;
  if (state === 'external_apply') return { status: 'skipped', reason: EXTERNAL_APPLY_REASON, qa: [], job };
  if (state !== 'can_apply') return { status: 'skipped', reason: state, qa: [], job };

  await options.pace?.();
  if (!(await openPanel(page))) return failed('unknown_step: the apply panel did not open', 'no-panel');
  const panel = await readPanel(page);
  if (!panelIsForJob(panel, job)) {
    // The copy is taken with the panel still open, then the panel is closed: nothing in it is touched.
    const outcome = await failed(`unknown_step: the panel was not for this job (${panel.heading || 'no heading'})`, 'other-job-panel');
    await closePanel(page);
    return outcome;
  }
  if (panel.box) {
    // A check, counted with the page checks: the box is never ticked, so the job goes unsent and a later run tries it again.
    options.checks.seen += 1;
    const repeated = options.checks.seen > 1;
    await closePanel(page);
    options.log?.warn(`wellfound: the panel of job ${job.id} shows a check's box; the tool does not tick it, so nothing was sent`);
    return { status: 'skipped', reason: CAPTCHA_BOX_REASON, qa, job, ...(repeated ? { stopRequested: true, stopReason: WELLFOUND_BOX_STOP } : {}) };
  }

  const leave = async (outcome: ApplyOutcome): Promise<ApplyOutcome> => {
    await closePanel(page);
    return outcome;
  };
  const fill = async (field: FormField, answer: Answer): Promise<boolean> => {
    try {
      await fillField(page, field, answer);
      return true;
    } catch (err) {
      options.log?.warn(`wellfound: could not fill "${field.label}" (${describeFailure(err)})`);
      return false;
    }
  };

  for (const field of panel.fields) {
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
      if (!(await fill(field, { text: value, source: 'rule' }))) {
        await capturePanel(page, options.captureDir, job.id, 'panel', options.log);
        return leave(await failed(`unknown_step: the box "${field.label}" could not be filled`));
      }
      continue;
    }
    const question = questionOf(field);
    if (field.kind === 'textarea' && isOpenQuestion(field.label)) {
      const note = options.writeNote ? await options.writeNote({ question: field.label, job, description: options.description, maxLength: field.maxLength }) : undefined;
      if (note === undefined) {
        options.log?.info(`wellfound: no note could be written for job ${job.id}, so it is left for a later run`);
        return leave({ status: 'skipped', reason: NO_NOTE_REASON, qa, job });
      }
      // One paragraph, as the box is filled with it (the filler turns line breaks into spaces), so what is recorded is what was typed.
      const text = oneParagraph(note.text);
      const answer: Answer = { text, source: 'note', provider: note.provider, model: note.model };
      if (!(await fill(field, answer))) {
        await capturePanel(page, options.captureDir, job.id, 'panel', options.log);
        return leave(await failed(`unknown_step: the box "${field.label}" could not be filled`));
      }
      const took = await page.locator(field.selector).inputValue({ timeout: 2000 }).catch(() => '');
      if (oneParagraph(took) !== text) {
        await capturePanel(page, options.captureDir, job.id, 'panel', options.log);
        return leave(await failed(`unknown_step: the box "${field.label}" did not take the note`));
      }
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
    if (!(await fill(field, result.answer))) {
      await capturePanel(page, options.captureDir, job.id, 'panel', options.log);
      return leave(await failed(`unknown_step: the field "${field.label}" could not be filled`));
    }
    qa.push({ question, answer: result.answer });
  }

  if (options.dryRun) {
    options.log?.info(`wellfound: dry run, closing the panel of job ${job.id} without sending`);
    return leave({ status: 'skipped', reason: DRY_RUN_REASON, qa, job });
  }

  await options.pace?.();
  const alertsBefore = (await readPanel(page)).alerts;
  if (!(await pressSend(page))) {
    // A Send that is missing or stays disabled, as a panel asking for Wellfound's own assessment may be.
    await capturePanel(page, options.captureDir, job.id, 'panel', options.log);
    return leave(await failed(`unknown_step: Send application did not show or stayed disabled (${panel.heading || 'no heading'})`));
  }
  const sent = await awaitSendOutcome(page, options.afterSendMs ?? BEHAVIOUR.afterSendMs, alertsBefore);
  if (sent.outcome === 'sent') return { status: 'applied', qa, job, submitAttempted: true };
  if (sent.outcome === 'refused') {
    await capturePanel(page, options.captureDir, job.id, 'refused', options.log);
    return { status: 'failed', reason: `apply_refused: ${sent.refusal}`, refusal: sent.refusal, qa, job };
  }
  // Send was pressed: the application may have gone in, so it counts toward the limits and is never tried again.
  await capturePanel(page, options.captureDir, job.id, 'after-send', options.log);
  const screenshot = await captureScreenshot(page, options.screenshotDir, shot);
  options.log?.warn(`wellfound: no confirmation after Send for job ${job.id}; check it on Wellfound's applications page`);
  return { status: 'failed', reason: 'no_outcome', qa, job, submitAttempted: true, ...(screenshot ? { screenshot } : {}) };
}
