import type { Locator, Page } from 'playwright';
import type { Profile } from '../../config/profile';
import type { ResumeText } from '../../config/resume';
import type { Logger } from '../../core/logger';
import { withNameHelper } from '../../core/page-callback';
import { normalizeText } from '../../core/question-key';
import type { Answer, QuestionType } from '../../core/types';
import { pause, SMALL_PAUSE, TYPING_PACE, typingDelayMs } from '../../runner/delays';
import { footerKind, readFormPage, type FormField, type FormOption, type FormPage } from './form-read';
import { LINKEDIN_JOB_TEXT, LINKEDIN_JOBS } from './selectors';

/** Longest a click or a fill may wait for its control. Playwright's default is 30 seconds, far past a form page. */
const ACTION_TIMEOUT_MS = 5_000;
/** How long a typeahead's list gets to show after the text is typed. */
const SUGGESTIONS_WAIT_MS = 5_000;
/** How long a closing dialog gets to go, and the "Save this application?" dialog to come, after a press. */
const DIALOG_WAIT_MS = 4_000;
const POLL_MS = 250;

/** The form's dialog: the open dialog that holds the Easy Apply screen. */
export function formDialog(page: Page): Locator {
  return page.locator(LINKEDIN_JOBS.form.dialog).filter({ has: page.locator(LINKEDIN_JOBS.form.screen) });
}

/** The element of a field, by its place among the screen's controls (see FormField.ordinal). */
function controlAt(page: Page, ordinal: number): Locator {
  return formDialog(page).locator(LINKEDIN_JOBS.form.screen).locator(LINKEDIN_JOBS.form.control).nth(ordinal);
}

/** An attribute value as a quoted selector part. */
function quoted(value: string): string {
  return `"${value.replace(/\\/g, '\\\\').replace(/"/g, '\\"')}"`;
}

/**
 * Finds a field again on the page as it is now. LinkedIn re-mounts a control when it is pressed and gives it a new id, so a field
 * is never held by an id: the page is read again and the field is the one with the same question and kind, the one at the same
 * place when several share them. Undefined when it is gone.
 */
export async function findField(page: Page, field: Pick<FormField, 'ordinal' | 'question' | 'kind'>): Promise<{ read: FormPage; field: FormField } | undefined> {
  const read = await readFormPage(page);
  const same = read.fields.filter((candidate) => candidate.kind === field.kind && normalizeText(candidate.question) === normalizeText(field.question));
  // Two fields may share one text (a From month and a From year): the place decides first, the text second.
  const found =
    same.find((candidate) => candidate.ordinal === field.ordinal) ??
    [...same].sort((a, b) => Math.abs(a.ordinal - field.ordinal) - Math.abs(b.ordinal - field.ordinal))[0];
  return found === undefined ? undefined : { read, field: found };
}

/** The text cut to `limit` characters at a word boundary (the whole text when it fits, or when no space is near the end). */
export function cutAtWord(text: string, limit: number): string {
  if (text.length <= limit) return text;
  const cut = text.slice(0, limit);
  const space = cut.lastIndexOf(' ');
  return (space > limit / 2 ? cut.slice(0, space) : cut).trimEnd();
}

/**
 * A number answer as the whole number LinkedIn's amount boxes take: the first number in the answer, thousands separators dropped,
 * floored. "3 years" gives "3", "3.5" gives "3", "8.5" gives "8", "12-14 LPA" gives "12", "1,500" gives "1500". An answer with no
 * digit that as a whole means none or at once ("Immediate", "None", "No", "N/A", "zero", case aside) gives "0"; any other answer
 * without a digit throws, so the job ends as fill_not_accepted.
 */
export function numberText(text: string): string {
  const match = text.replace(/,/g, '').match(/\d+/);
  if (match) return String(Math.floor(Number(match[0])));
  if (LINKEDIN_JOB_TEXT.zeroAnswer.test(text.trim())) return '0';
  throw new Error('the answer holds no number for a number field');
}

/** The options an answer chose, by index. Throws, before anything is pressed, when one is missing or out of range. */
function chosenOptions(field: FormField, answer: Answer): FormOption[] {
  const indexes = answer.optionIndexes;
  if (!indexes?.length) throw new Error(`the answer has no option index for a ${field.kind} field`);
  const options = field.options ?? [];
  return indexes.map((index) => {
    const option = options[index];
    if (option === undefined) throw new Error(`option index ${index} is out of range for ${options.length} options`);
    return option;
  });
}

/** Presses a radio or checkbox the way a person does: its label (the input itself is not visible), else the input forced. */
async function pressChoice(page: Page, labelFor: string): Promise<void> {
  const label = page.locator(`label[for=${quoted(labelFor)}]`).first();
  try {
    await label.click({ timeout: ACTION_TIMEOUT_MS });
  } catch {
    await page.locator(`[id=${quoted(labelFor)}]`).first().check({ force: true, timeout: ACTION_TIMEOUT_MS });
  }
}

/** Empties the box, then types the text a character at a time at one speed, as a person types. */
async function typeInto(box: Locator, text: string): Promise<void> {
  await box.click({ timeout: ACTION_TIMEOUT_MS });
  await box.fill('', { timeout: ACTION_TIMEOUT_MS });
  // The timeout grows with the text, because the per-character delays count against it.
  await box.pressSequentially(text, { delay: typingDelayMs(), timeout: ACTION_TIMEOUT_MS + text.length * TYPING_PACE.maxMs });
}

/** Types into a typeahead, waits for its list, pauses, and presses the suggestion that starts with the answer, else the first. */
async function typeAhead(page: Page, box: Locator, text: string): Promise<void> {
  await typeInto(box, text);
  const suggestions = page.locator('[role="listbox"] [role="option"]').filter({ visible: true });
  try {
    await suggestions.first().waitFor({ state: 'visible', timeout: SUGGESTIONS_WAIT_MS });
  } catch {
    // No list: the text stays as typed, and LinkedIn's answer to the press that follows says whether it was enough.
    return;
  }
  await pause(SMALL_PAUSE);
  const wanted = normalizeText(text);
  const texts = await suggestions.allInnerTexts();
  const at = texts.findIndex((suggestion) => normalizeText(suggestion).startsWith(wanted));
  await suggestions.nth(at >= 0 ? at : 0).click({ timeout: ACTION_TIMEOUT_MS });
}

/**
 * Fills one field with an answer, like a person: a short pause first, the field found again on the page as it is now, then a
 * select chosen by the real option's index, a radio or checkbox pressed by its label and read back, text typed at the typing pace
 * (cut at a word to the character limit, with a warning), a number (a question asked as one, or a number input) typed as its digits, a typeahead picked from its list. Throws
 * with a one-line reason when the answer does not fit the field or does not stay.
 */
export async function fillField(
  page: Page,
  field: FormField,
  answer: Answer,
  options: { type: QuestionType; log?: Logger } = { type: 'text' },
): Promise<string | undefined> {
  const { log } = options;
  await pause(SMALL_PAUSE);
  const current = await findField(page, field);
  if (current === undefined) throw new Error('the field is no longer on the page');
  const fresh = current.field;
  const control = controlAt(page, fresh.ordinal);
  switch (fresh.kind) {
    case 'select': {
      const wanted = chosenOptions(field, answer)[0];
      const option = (fresh.options ?? []).find((candidate) => candidate.text === wanted.text);
      if (option?.domIndex === undefined) throw new Error('the option is not in the select');
      await control.selectOption({ index: option.domIndex }, { timeout: ACTION_TIMEOUT_MS });
      const after = await findField(page, fresh);
      if (after?.field.filled !== true) throw new Error('the select did not take the option');
      return;
    }
    case 'radio':
    case 'checkboxes': {
      const wanted = chosenOptions(field, answer);
      for (const [turn, choice] of wanted.entries()) {
        if (turn > 0) await pause(SMALL_PAUSE);
        // Pressing re-mounts the input under a new id, so the group is read again before each press.
        const now = await findField(page, fresh);
        const option = now?.field.options?.find((candidate) => candidate.text === choice.text);
        if (option?.labelFor === undefined) throw new Error('the option is not on the page');
        if (option.checked && fresh.kind === 'checkboxes') continue;
        if (!option.checked) await pressChoice(page, option.labelFor);
        const after = await findField(page, fresh);
        if (after?.field.options?.find((candidate) => candidate.text === choice.text)?.checked !== true) {
          throw new Error('the choice did not stay chosen');
        }
      }
      return;
    }
    case 'text':
    case 'textarea':
    case 'typeahead': {
      if (answer.text === undefined) throw new Error(`the answer has no text for a ${fresh.kind} field`);
      // Line breaks and tabs become spaces: Enter could send the page on, and Tab would leave the box.
      let text = answer.text.replace(/[\r\n\t]+/g, ' ').trim();
      if (fresh.inputType === 'number' || options.type === 'number') text = numberText(text);
      if (fresh.maxLength !== undefined && text.length > fresh.maxLength) {
        log?.warn(`linkedin: the answer to "${field.question.slice(0, 80)}" is ${text.length} characters and the box takes ${fresh.maxLength}; cutting it`);
        text = cutAtWord(text, fresh.maxLength);
      }
      if (fresh.kind === 'typeahead') await typeAhead(page, control, text);
      else await typeInto(control, text);
      // What was actually typed, so the record of the answer holds it (a number answer is typed as a whole number).
      return text;
    }
    case 'checkbox':
    case 'file':
      throw new Error(`cannot fill a ${fresh.kind} field`);
  }
}

/**
 * True for a contact field, decided by its label, never by the input type alone. The label (star dropped) must be short (at most
 * five words), hold one of e-mail/email, phone, mobile, contact number, or country code, and not be a question: no question mark and
 * none of year, experience, how, do you, have you, marketing, development, app. So "Email address", "Work email", "Email ID",
 * "Mobile phone number", "Contact number", "Mobile", "Phone (with country code)", and "Phone country code" are contact fields, and
 * "How many years of experience in mobile app development?" and "Experience with email marketing" are not. A box typed email or tel
 * is a contact field only if its label passes that test or is empty, so a tel-typed "Years of experience" box goes to the tiers as
 * a number question. A contact field is filled from the profile alone and never goes to the tiers or into the application's
 * answers, and nothing of its value or options is logged.
 */
export function isContactField(field: Pick<FormField, 'kind' | 'question' | 'inputType'>): boolean {
  if (field.kind !== 'text' && field.kind !== 'select' && field.kind !== 'typeahead') return false;
  const label = field.question.replace(/\s*\*\s*$/, '').trim();
  if (label === '') return field.inputType === 'email' || field.inputType === 'tel';
  const words = label.split(/\s+/).length;
  return words <= 5 && !label.includes('?') && LINKEDIN_JOB_TEXT.contactWords.test(label) && !LINKEDIN_JOB_TEXT.notContactWords.test(label);
}

/**
 * What the profile holds for an empty contact field: the email address for an email field, the phone number for a phone field.
 * Undefined for a country-code field (see countryCodeOption) and any other. An empty label falls back to the input type.
 */
export function contactValueFor(field: Pick<FormField, 'question' | 'inputType'>, profile: Profile): string | undefined {
  const text = field.question.trim();
  if (LINKEDIN_JOB_TEXT.countryCodeLabel.test(text)) return undefined;
  if (/e-?mail/i.test(text) || (text === '' && field.inputType === 'email')) return profile.personal.email;
  if (/phone|mobile|contact number/i.test(text) || (text === '' && field.inputType === 'tel')) return profile.personal.phone;
  return undefined;
}

/**
 * What the profile states for a field of a Work experience or Education page, by its whole label: "Your title" or "Title" is the
 * resume's current title or the profile's, "Company" or "Company name" the current company, "School" the first education's
 * institute, "Degree" its degree. Nothing else is ever stated (no date, city, description, field of study, or grade: the profile
 * holds none of them). Undefined when the profile states nothing for the field.
 */
export function factValueFor(label: string, profile: Profile, resume?: ResumeText): string | undefined {
  const text = label.trim();
  const education = profile.education[0];
  if (/^(?:your )?(?:job )?title$/i.test(text)) return resume?.currentTitle ?? profile.experience.currentTitle;
  if (/^company(?: name)?$/i.test(text)) return profile.experience.currentCompany;
  if (/^school(?: name)?$/i.test(text)) return education?.institute;
  if (/^degree$/i.test(text)) return education?.degree;
  return undefined;
}

/**
 * The index of the country-code option that holds the dialling prefix the phone starts with: "+91 98..." chooses the one option
 * whose text ends with "(+91)". The longest prefix of one to three digits that matches any option decides, and it must match
 * exactly one (many countries share +1). Undefined when the phone has no "+" prefix or no single option matches.
 */
export function countryCodeOption(field: Pick<FormField, 'options'>, phone: string): number | undefined {
  const all = /^\+(\d+)/.exec(phone.replace(/[\s()-]/g, ''))?.[1];
  if (all === undefined) return undefined;
  for (let length = Math.min(3, all.length); length >= 1; length -= 1) {
    const tail = `(+${all.slice(0, length)})`;
    const matches = (field.options ?? []).flatMap((option, index) => (option.text.trim().endsWith(tail) ? [index] : []));
    if (matches.length > 0) return matches.length === 1 ? matches[0] : undefined;
  }
  return undefined;
}

/** The option of a field whose text is the value (case and spacing aside), or the one that holds it; undefined when none does. */
export function optionFor(field: FormField, value: string): number | undefined {
  const options = field.options ?? [];
  const wanted = normalizeText(value);
  const exact = options.findIndex((option) => normalizeText(option.text) === wanted);
  if (exact >= 0) return exact;
  const holding = options.findIndex((option) => normalizeText(option.text).includes(wanted));
  return holding >= 0 ? holding : undefined;
}

/**
 * Presses the footer's last button (the one that advances or submits), by its place, after checking it still reads `expected`.
 * `beforeClick` runs immediately before the click itself, so a caller that records "Submit was pressed" does so only once nothing
 * more can fail before the press.
 */
export async function pressLastButton(page: Page, expected: string, beforeClick?: () => void): Promise<void> {
  const button = formDialog(page).locator(LINKEDIN_JOBS.form.footerButton).last();
  const text = ((await button.textContent({ timeout: ACTION_TIMEOUT_MS })) ?? '').replace(/\s+/g, ' ').trim();
  if (text !== expected) throw new Error(`the footer's last button reads "${text}", not "${expected}"`);
  beforeClick?.();
  await button.click({ timeout: ACTION_TIMEOUT_MS });
}

/**
 * Unticks the review page's follow-company box when the owner wants none followed (LINKEDIN_FOLLOW_COMPANIES off): a short pause,
 * the box found again by its label, pressed only when it is ticked, and read back. Returns whether a box was pressed.
 */
export async function untickFollow(page: Page, log?: Logger): Promise<boolean> {
  const read = await readFormPage(page);
  const box = read.fields.find((field) => field.kind === 'checkbox' && LINKEDIN_JOB_TEXT.follow.test(field.question) && field.filled);
  if (box === undefined) return false;
  await pause(SMALL_PAUSE);
  const target = await findField(page, box);
  const id = await controlAt(page, target?.field.ordinal ?? box.ordinal).getAttribute('id', { timeout: ACTION_TIMEOUT_MS });
  if (id === null) throw new Error('the follow box has no id to press its label by');
  await pressChoice(page, id);
  const after = await findField(page, box);
  if (after?.field.filled === true) log?.warn('linkedin: the follow-company box is still ticked after pressing it');
  return true;
}

/**
 * Ticks a lone box the way a person does: a short pause, the box found again, its label pressed (the input itself is not visible),
 * and the box read back as ticked. Throws when it did not stay ticked.
 */
export async function tickLoneBox(page: Page, field: FormField): Promise<void> {
  await pause(SMALL_PAUSE);
  const found = await findField(page, field);
  if (found === undefined) throw new Error('the box is no longer on the page');
  const id = await controlAt(page, found.field.ordinal).getAttribute('id', { timeout: ACTION_TIMEOUT_MS });
  if (id === null) throw new Error('the box has no id to press its label by');
  if (!found.field.filled) await pressChoice(page, id);
  if ((await findField(page, field))?.field.filled !== true) throw new Error('the box did not stay ticked');
}

/** True when the footer's last button says this is the review page. */
export function isReviewPage(page: Pick<FormPage, 'buttons'>): boolean {
  return footerKind(page.buttons[page.buttons.length - 1] ?? '') === 'submit';
}

/** The number of open dialogs on the page. */
async function openDialogs(page: Page): Promise<number> {
  return page.locator(LINKEDIN_JOBS.form.dialog).count().catch(() => 0);
}

async function until(page: Page, check: () => Promise<boolean>, timeoutMs: number): Promise<boolean> {
  for (const deadline = Date.now() + timeoutMs; ; ) {
    if (await check().catch(() => false)) return true;
    if (Date.now() >= deadline) return false;
    await page.waitForTimeout(POLL_MS);
  }
}

/**
 * Closes the form and discards what was filled, so no half-filled form stays open under the next job: the form's own Dismiss
 * after a short pause, then `Discard` in the "Save this application?" dialog after the step pause. If a dialog is still open,
 * Escape is pressed once and the close is tried again; at the end none is left, or the call says so. Returns whether no dialog is
 * left open. It never presses Save, and it is never called after a Submit press.
 */
export async function discardForm(page: Page, pace: () => Promise<void>, log?: Logger): Promise<boolean> {
  const discard = (): Locator => page.locator(LINKEDIN_JOBS.form.dialogButton).filter({ hasText: LINKEDIN_JOB_TEXT.discard }).filter({ visible: true }).first();
  let escaped = false;
  for (let attempt = 0; attempt < 3; attempt += 1) {
    if ((await openDialogs(page)) === 0) return true;
    try {
      if (!(await discard().isVisible().catch(() => false))) {
        const dismiss = formDialog(page).locator(LINKEDIN_JOBS.form.dismiss).first();
        if (await dismiss.isVisible().catch(() => false)) {
          await pause(SMALL_PAUSE);
          await dismiss.click({ timeout: ACTION_TIMEOUT_MS });
          await until(page, () => discard().isVisible(), DIALOG_WAIT_MS);
        }
      }
      if (await discard().isVisible().catch(() => false)) {
        await pace();
        await discard().click({ timeout: ACTION_TIMEOUT_MS });
        await until(page, async () => (await openDialogs(page)) === 0, DIALOG_WAIT_MS);
      }
    } catch (err) {
      log?.debug(`linkedin: closing the form did not go as expected (${err instanceof Error ? err.message.split('\n')[0] : 'unknown error'})`);
    }
    if ((await openDialogs(page)) === 0) return true;
    if (!escaped) {
      escaped = true;
      await pause(SMALL_PAUSE);
      await page.keyboard.press('Escape').catch(() => undefined);
      await page.waitForTimeout(POLL_MS);
    }
  }
  const left = (await openDialogs(page)) === 0;
  if (!left) log?.warn('linkedin: a dialog is still open after trying to close the form');
  return left;
}

/**
 * Closes what a submission leaves: a dialog with its Dismiss, or a `Done` or `Not now` button. It never presses Discard. Returns
 * whether no dialog is left open; a dialog left is not an error, since the next job's page load replaces the document.
 */
export async function closeAfterSubmit(page: Page, log?: Logger): Promise<boolean> {
  for (let attempt = 0; attempt < 2; attempt += 1) {
    if ((await openDialogs(page)) === 0) return true;
    await pause(SMALL_PAUSE);
    const named = page.locator(LINKEDIN_JOBS.form.dialogButton).filter({ hasText: LINKEDIN_JOB_TEXT.closing }).filter({ visible: true }).first();
    const dismiss = page.locator(`dialog[open] ${LINKEDIN_JOBS.form.dismiss}`).filter({ visible: true }).first();
    try {
      if (await named.isVisible().catch(() => false)) await named.click({ timeout: ACTION_TIMEOUT_MS });
      else if (await dismiss.isVisible().catch(() => false)) await dismiss.click({ timeout: ACTION_TIMEOUT_MS });
      else return false;
    } catch (err) {
      log?.debug(`linkedin: closing the dialog after the submission did not go as expected (${err instanceof Error ? err.message.split('\n')[0] : 'unknown error'})`);
    }
    await until(page, async () => (await openDialogs(page)) === 0, DIALOG_WAIT_MS);
  }
  return (await openDialogs(page)) === 0;
}

/**
 * True when LinkedIn's word that the application was sent shows: a dialog, toast, or live region reading as LINKEDIN_JOB_TEXT.sent,
 * while the form's own footer no longer offers Submit (the review page itself may hold similar words). The word was not seen yet.
 */
export async function sentWordShows(page: Page): Promise<boolean> {
  const read = await readFormPage(page);
  if (read.open && isReviewPage(read)) return false;
  return page
    .evaluate(
      withNameHelper((arg: { sent: { source: string; flags: string } }) => {
        const sent = new RegExp(arg.sent.source, arg.sent.flags);
        const places = Array.from(document.querySelectorAll('dialog[open], [role="alert"], [role="status"], [aria-live="polite"], [aria-live="assertive"]'));
        return places.some((place) => sent.test((place instanceof HTMLElement ? place.innerText : place.textContent) ?? ''));
      }),
      { sent: { source: LINKEDIN_JOB_TEXT.sent.source, flags: LINKEDIN_JOB_TEXT.sent.flags } },
    )
    .catch(() => false);
}
