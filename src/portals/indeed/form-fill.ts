import type { Locator, Page } from 'playwright';
import type { Profile } from '../../config/profile';
import type { ResumeText } from '../../config/resume';
import type { Answer } from '../../core/types';
import { pause, SMALL_PAUSE, TYPING_PACE, typingDelayMs } from '../../runner/delays';
import type { FormField, FormOption, FormStep } from './form-read';
import { firstVisible } from './page-state';
import { SELECTORS, TEXT } from './selectors';

/** Longest a click or a fill may wait for its control. Playwright's default is 30 seconds, far past a form step. */
const ACTION_TIMEOUT_MS = 5000;
/** How long the review step's Submit gets to show: it came 5 to 20 seconds after the step (seen 2026-11-07). */
const SUBMIT_TIMEOUT_MS = 30000;
/** How long a hidden radio or checkbox gets before its label is clicked instead. */
const CHECK_TIMEOUT_MS = 1500;
const PROBE_TIMEOUT_MS = 1000;

/** The options an answer chose, by index. Throws, before anything is clicked, when one is missing or out of range. */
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

function textAnswer(field: FormField, answer: Answer): string {
  if (answer.text === undefined) throw new Error(`the answer has no text for a ${field.kind} field`);
  return answer.text;
}

/** The first number in an answer ("3 years" gives "3", "4.5" stays), without thousands separators. */
function numberText(text: string): string {
  const match = text.replace(/,/g, '').match(/-?\d+(\.\d+)?/);
  if (!match) throw new Error('the answer holds no number for a number field');
  return match[0];
}

interface DateParts {
  year: number;
  month: number;
  day: number;
}

const DATE_TOKENS = /YYYY|MM|DD/g;
/** An answer that means "now" for a start date: it is filled as today's date. */
const NOW_WORDS = /^(immediately|immediate|asap|as soon as possible|right away|now|today)\b/i;

/** The date an answer gives, read in the field's own format first, then as ISO text, then day first (the Indian order). */
function parseDate(text: string, format: string, now: Date): DateParts | undefined {
  const trimmed = text.trim();
  if (NOW_WORDS.test(trimmed)) return { year: now.getFullYear(), month: now.getMonth() + 1, day: now.getDate() };
  const order: string[] = format.toUpperCase().match(DATE_TOKENS) ?? [];
  const ownPattern = new RegExp(`^${format.toUpperCase().replace(/[/.-]/g, '[/.-]').replace(/YYYY/, '(\\d{4})').replace(/MM|DD/g, '(\\d{1,2})')}$`);
  const read = (values: string[], tokens: string[]): DateParts | undefined => {
    const parts: Record<string, number> = {};
    tokens.forEach((token, index) => {
      parts[token] = Number(values[index]);
    });
    const { YYYY: year, MM: month, DD: day } = parts;
    if (!year || !month || !day || month > 12 || day > 31) return undefined;
    return { year, month, day };
  };
  const own = order.length === 3 ? trimmed.match(ownPattern) : null;
  if (own) return read(own.slice(1), order);
  const iso = trimmed.match(/^(\d{4})-(\d{1,2})-(\d{1,2})$/);
  if (iso) return read(iso.slice(1), ['YYYY', 'MM', 'DD']);
  const dayFirst = trimmed.match(/^(\d{1,2})[/.-](\d{1,2})[/.-](\d{4})$/);
  if (dayFirst) return read(dayFirst.slice(1), ['DD', 'MM', 'YYYY']);
  return undefined;
}

/**
 * The text a date field takes: the answer's date written in the field's format (YYYY-MM-DD for a native date input, else its
 * placeholder's, such as DD/MM/YYYY). An answer that is no date (and does not mean "now") is refused before anything is typed.
 */
export function dateText(text: string, format: string, now: Date = new Date()): string {
  const parts = parseDate(text, format, now);
  if (!parts) throw new Error('the answer is not a date a date field takes');
  const pad = (value: number) => String(value).padStart(2, '0');
  return format.toUpperCase().replace(DATE_TOKENS, (token) => (token === 'YYYY' ? String(parts.year) : token === 'MM' ? pad(parts.month) : pad(parts.day)));
}

function cssAttr(value: string): string {
  return value.replace(/\\/g, '\\\\').replace(/"/g, '\\"');
}

/**
 * Checks a radio or checkbox unless it is checked already. An input hidden under a styled label cannot be clicked, so its
 * label (the one its `for` names, else the one wrapping it) is clicked instead; with no label, the check is forced.
 */
async function chooseOption(page: Page, selector: string): Promise<void> {
  const input = page.locator(selector).first();
  if (await input.isChecked({ timeout: PROBE_TIMEOUT_MS }).catch(() => false)) return;
  try {
    await input.check({ timeout: CHECK_TIMEOUT_MS });
    return;
  } catch {
    // Hidden under a styled label: fall through to the label.
  }
  const id = await input.getAttribute('id', { timeout: PROBE_TIMEOUT_MS }).catch(() => null);
  const candidates: Locator[] = [];
  if (id) candidates.push(page.locator(`label[for="${cssAttr(id)}"]`).first());
  candidates.push(input.locator('xpath=ancestor::label[1]').first());
  for (const label of candidates) {
    if ((await label.count().catch(() => 0)) > 0) {
      await label.click({ timeout: ACTION_TIMEOUT_MS });
      return;
    }
  }
  await input.check({ force: true, timeout: ACTION_TIMEOUT_MS });
}

/** How often a list's choice is looked at while it takes the option. */
const LIST_POLL_MS = 200;

/** Whether the list shows the option as chosen: the item marked selected, or the box showing the option's text. */
async function listShows(box: Locator, item: Locator, option: FormOption): Promise<boolean> {
  if ((await item.getAttribute('aria-selected', { timeout: PROBE_TIMEOUT_MS }).catch(() => null)) === 'true') return true;
  const shown = (await box.innerText({ timeout: PROBE_TIMEOUT_MS }).catch(() => '')).replace(/\s+/g, ' ').trim();
  return shown !== '' && shown === option.text;
}

/**
 * Chooses an option of a list that opens from a box (FormField.widget `listbox`): the box is pressed, then the option in the
 * list it opens, as a person would. Nothing is pressed when the option is chosen already (a second press can clear it), and
 * the choice is read back: a list that did not take it throws, so the miss is not taken for the site refusing the answer.
 */
async function chooseListOption(page: Page, box: Locator, option: FormOption): Promise<void> {
  const item = page.locator(option.selector).first();
  if (await listShows(box, item, option)) return;
  if (!(await item.isVisible().catch(() => false))) await box.click({ timeout: ACTION_TIMEOUT_MS });
  await item.waitFor({ state: 'visible', timeout: ACTION_TIMEOUT_MS });
  await item.click({ timeout: ACTION_TIMEOUT_MS });
  const deadline = Date.now() + ACTION_TIMEOUT_MS;
  for (;;) {
    if (await listShows(box, item, option)) return;
    if (Date.now() >= deadline) throw new Error(`the list did not take the option "${option.text}"`);
    await page.waitForTimeout(LIST_POLL_MS);
  }
}

/** Empties the box, then types the text a character at a time at one speed, as a person types (a date keeps `fill`: its format is checked as a whole). */
async function typeInto(box: Locator, text: string): Promise<void> {
  await box.fill('', { timeout: ACTION_TIMEOUT_MS });
  const delay = typingDelayMs();
  // The timeout grows with the text, because the per-character delays count against it.
  await box.pressSequentially(text, { delay, timeout: ACTION_TIMEOUT_MS + text.length * TYPING_PACE.maxMs });
}

/** Fills one field with an answer. Throws with a one-line reason when the answer does not fit the field. */
export async function fillField(page: Page, field: FormField, answer: Answer): Promise<void> {
  const control = () => page.locator(field.selector).first();
  await pause(SMALL_PAUSE);
  switch (field.kind) {
    case 'radio': {
      const [option] = chosenOptions(field, answer);
      await chooseOption(page, option.selector);
      return;
    }
    case 'checkbox': {
      for (const option of chosenOptions(field, answer)) await chooseOption(page, option.selector);
      return;
    }
    case 'select': {
      const [option] = chosenOptions(field, answer);
      if (field.widget === 'listbox') {
        await chooseListOption(page, control(), option);
        return;
      }
      await control().selectOption({ value: option.selector }, { timeout: ACTION_TIMEOUT_MS });
      return;
    }
    case 'text':
    case 'textarea':
    case 'tel':
    case 'email': {
      // Line breaks and tabs become spaces: Enter could submit the step and Tab would leave the box.
      await typeInto(control(), textAnswer(field, answer).replace(/[\r\n\t]+/g, ' '));
      return;
    }
    case 'number': {
      await typeInto(control(), numberText(textAnswer(field, answer)));
      return;
    }
    case 'date': {
      await control().fill(dateText(textAnswer(field, answer), field.dateFormat ?? 'YYYY-MM-DD'), { timeout: ACTION_TIMEOUT_MS });
      return;
    }
    case 'file':
    case 'other':
      throw new Error(`cannot fill a ${field.kind} field`);
  }
}

/** Clicks the first visible button among the selector's matches, else the first visible button with a matching name. */
async function pressButton(page: Page, selector: string, names: RegExp[], timeoutMs = ACTION_TIMEOUT_MS): Promise<boolean> {
  const bySelector = firstVisible(page.locator(selector));
  if (await bySelector.isVisible().catch(() => false)) {
    await bySelector.click({ timeout: timeoutMs });
    return true;
  }
  for (const name of names) {
    const byName = page.getByRole('button', { name }).filter({ visible: true }).first();
    if (await byName.isVisible().catch(() => false)) {
      await byName.click({ timeout: timeoutMs });
      return true;
    }
  }
  return false;
}

/** Presses Continue (or a "Review your application" button, which also moves on). False when no such button is visible. */
export async function pressContinue(page: Page): Promise<boolean> {
  return pressButton(page, SELECTORS.continueButton, [TEXT.continueButton, TEXT.reviewButton]);
}

/**
 * Where the review step's Submit stands: `enabled`; `box` when it stays disabled under reCAPTCHA's "I'm not a robot" box;
 * `disabled` when it stays disabled with no box; `missing` when it never shows. Reads only: nothing is clicked, and the box
 * is only looked for, never touched.
 */
export type SubmitState = 'enabled' | 'box' | 'disabled' | 'missing';

const SUBMIT_POLL_MS = 500;

/** The visible Submit button, by its test id or else by its name, once one shows within SUBMIT_TIMEOUT_MS; undefined if none does. */
async function visibleSubmit(page: Page): Promise<Locator | undefined> {
  const bySelector = page.locator(SELECTORS.submitButton).filter({ visible: true }).first();
  const byName = page.getByRole('button', { name: TEXT.submitButton }).filter({ visible: true }).first();
  // The review step can show well before its Submit button does (seen 2026-11-06 and 2026-11-07), so the button gets time to appear.
  const shown = await bySelector.or(byName).first().waitFor({ state: 'visible', timeout: SUBMIT_TIMEOUT_MS }).then(
    () => true,
    () => false,
  );
  if (!shown) return undefined;
  return (await bySelector.isVisible().catch(() => false)) ? bySelector : byName;
}

/** Reads where Submit stands (see SubmitState), giving it `enableMs` after it shows to turn enabled by itself. */
export async function readSubmitState(page: Page, enableMs: number): Promise<SubmitState> {
  const button = await visibleSubmit(page);
  if (button === undefined) return 'missing';
  const deadline = Date.now() + enableMs;
  for (;;) {
    if (await button.isEnabled({ timeout: PROBE_TIMEOUT_MS }).catch(() => false)) return 'enabled';
    if (Date.now() >= deadline) break;
    await page.waitForTimeout(SUBMIT_POLL_MS);
  }
  return (await page.locator(SELECTORS.recaptchaBox).filter({ visible: true }).count().catch(() => 0)) > 0 ? 'box' : 'disabled';
}

/** How the wait for the owner to tick the "I'm not a robot" box ended. */
export type BoxWait = 'ticked' | 'confirmed' | 'stopped' | 'closed' | 'timeout';

/**
 * Waits, pressing nothing, while the owner deals with reCAPTCHA's "I'm not a robot" box in the window (the owner's decision,
 * 2026-11-07). `ticked` once Submit turns enabled, which Indeed does when the box is passed; `confirmed` once Indeed's own
 * confirmation shows (the owner pressed Submit themselves); `stopped` when the run is asked to stop (Ctrl+C); `closed` when
 * the form's tab closes; `timeout` when `ms` runs out. Submit out of sight with no confirmation (a reload, an earlier step the
 * owner went back to) proves nothing, so the wait goes on. Only Submit is read: the box and its token are never touched.
 */
export async function waitForBoxTicked(
  page: Page,
  ms: number,
  watch: { confirmed: () => Promise<boolean>; shouldStop?: () => boolean },
): Promise<BoxWait> {
  const bySelector = page.locator(SELECTORS.submitButton).filter({ visible: true }).first();
  const byName = page.getByRole('button', { name: TEXT.submitButton }).filter({ visible: true }).first();
  const deadline = Date.now() + ms;
  for (;;) {
    if (page.isClosed()) return 'closed';
    if (watch.shouldStop?.()) return 'stopped';
    const button = (await bySelector.isVisible().catch(() => false)) ? bySelector : (await byName.isVisible().catch(() => false)) ? byName : undefined;
    if (button !== undefined && (await button.isEnabled({ timeout: PROBE_TIMEOUT_MS }).catch(() => false))) return 'ticked';
    if (button === undefined && (await watch.confirmed().catch(() => false))) return 'confirmed';
    if (Date.now() >= deadline) return page.isClosed() ? 'closed' : 'timeout';
    await page.waitForTimeout(SUBMIT_POLL_MS).catch(() => {});
  }
}

/** Presses the review step's Submit, once readSubmitState has said it is enabled. False when none is visible. */
export async function pressSubmit(page: Page): Promise<boolean> {
  return pressButton(page, SELECTORS.submitButton, [TEXT.submitButton]);
}

/**
 * Presses Apply anyway on Indeed's warning that the answers may not meet the employer's requirements (the owner's decision,
 * 2026-11-06: always apply anyway). The button carries a hashed test id, so it is found by its name. False when none shows.
 */
export async function pressApplyAnyway(page: Page): Promise<boolean> {
  const button = page.getByRole('button', { name: TEXT.applyAnyway }).filter({ visible: true }).first();
  if (!(await button.isVisible().catch(() => false))) return false;
  await button.click({ timeout: ACTION_TIMEOUT_MS });
  return true;
}

const FIRST_NAME = /first name|given name/i;
const LAST_NAME = /last name|surname|family name/i;
const FULL_NAME = /^(full )?name$|your name/i;
const EMAIL = /e-?mail/i;
const PHONE = /phone|mobile/i;
const CITY = /city|location|where do you live/i;
const TITLE = /job title|current title|position|role/i;
const COMPANY = /company|employer/i;

/**
 * What the profile holds for a contact or experience field, by its label (spec 7.5: these come from profile.yaml alone and
 * never from an AI service). Undefined when the profile has nothing for it.
 */
export function profileValueFor(field: FormField, profile: Profile, resume?: ResumeText): string | undefined {
  const label = field.label;
  const fullName = profile.personal.fullName.trim();
  const [first, ...rest] = fullName.split(/\s+/);
  if (FIRST_NAME.test(label)) return first;
  if (LAST_NAME.test(label)) return rest.length > 0 ? rest.join(' ') : first;
  if (FULL_NAME.test(label)) return fullName;
  if (EMAIL.test(label)) return profile.personal.email;
  if (PHONE.test(label)) return profile.personal.phone;
  if (CITY.test(label)) return profile.personal.currentLocation;
  if (TITLE.test(label)) return resume?.currentTitle ?? profile.experience.currentTitle;
  if (COMPANY.test(label)) return profile.experience.currentCompany;
  return undefined;
}

/** What tells one step from the next: its path, its first heading, and its fields. The same signature after Continue means the step did not move on. */
export function stepSignature(step: FormStep): string {
  return `${step.path}|${step.headings[0] ?? ''}|${step.fields.map((field) => field.selector).join(',')}`;
}
