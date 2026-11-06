import type { Locator, Page } from 'playwright';
import type { Profile } from '../../config/profile';
import type { ResumeText } from '../../config/resume';
import type { Answer } from '../../core/types';
import type { FormField, FormOption, FormStep } from './form-read';
import { firstVisible } from './page-state';
import { SELECTORS, TEXT } from './selectors';

/** Longest a click or a fill may wait for its control. Playwright's default is 30 seconds, far past a form step. */
const ACTION_TIMEOUT_MS = 5000;
/** Submit is disabled for a moment after the review step loads (seen 2026-11-06), so its click may wait this long. */
const SUBMIT_TIMEOUT_MS = 20000;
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

/** A date input takes ISO text: an answer in DD/MM/YYYY (or DD-MM-YYYY) is reformatted, ISO text is kept, anything else is refused. */
function isoDate(text: string): string {
  const trimmed = text.trim();
  if (/^\d{4}-\d{2}-\d{2}$/.test(trimmed)) return trimmed;
  const parts = trimmed.match(/^(\d{1,2})[/-](\d{1,2})[/-](\d{4})$/);
  if (!parts) throw new Error('the answer is not a date a date field takes');
  return `${parts[3]}-${parts[2].padStart(2, '0')}-${parts[1].padStart(2, '0')}`;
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

/** Fills one field with an answer. Throws with a one-line reason when the answer does not fit the field. */
export async function fillField(page: Page, field: FormField, answer: Answer): Promise<void> {
  const control = () => page.locator(field.selector).first();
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
      await control().selectOption({ value: option.selector }, { timeout: ACTION_TIMEOUT_MS });
      return;
    }
    case 'text':
    case 'textarea':
    case 'tel':
    case 'email': {
      // Line breaks and tabs become spaces: Enter could submit the step and Tab would leave the box.
      await control().fill(textAnswer(field, answer).replace(/[\r\n\t]+/g, ' '), { timeout: ACTION_TIMEOUT_MS });
      return;
    }
    case 'number': {
      await control().fill(numberText(textAnswer(field, answer)), { timeout: ACTION_TIMEOUT_MS });
      return;
    }
    case 'date': {
      await control().fill(isoDate(textAnswer(field, answer)), { timeout: ACTION_TIMEOUT_MS });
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

/** Presses the Submit button of the review step, waiting for it to be enabled. False when none is visible. */
export async function pressSubmit(page: Page): Promise<boolean> {
  return pressButton(page, SELECTORS.submitButton, [TEXT.submitButton], SUBMIT_TIMEOUT_MS);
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
