import type { Page } from 'playwright';
import { withNameHelper } from '../../core/page-callback';
import { questionKey } from '../../core/question-key';
import type { Question, QuestionType } from '../../core/types';
import { LINKEDIN_JOB_TEXT, LINKEDIN_JOBS } from './selectors';

export type FieldKind =
  /** A native `select`. */
  | 'select'
  /** A text, tel, email, or number input. */
  | 'text'
  | 'textarea'
  /** A `fieldset[role="radiogroup"]` (or radios sharing a name): one field whose options are the radios. */
  | 'radio'
  /** Several checkboxes in one fieldset: one field, several of its options may be chosen. */
  | 'checkboxes'
  /** One checkbox on its own: the top choice, the follow-company box. */
  | 'checkbox'
  /** An input that suggests as it is typed in (role combobox, aria-autocomplete, aria-owns, aria-controls). Not seen yet. */
  | 'typeahead'
  /** A file input, or an `Upload ...` button that is not the resume's. */
  | 'file';

export interface FormOption {
  text: string;
  /** For a select: the option's place in the element, so it is chosen by index even when texts repeat. */
  domIndex?: number;
  /** For a radio or checkbox: the id of its input, which the empty `label[for]` beside it is pressed by. Ids change when LinkedIn re-mounts. */
  labelFor?: string;
  /** For a radio or checkbox: whether it is ticked now. */
  checked?: boolean;
}

/**
 * One field of the form's page as it stood when it was read. It holds no value the page showed in it: whether a field holds a
 * value is all that is kept (`filled`), since contact fields carry the owner's email and phone.
 */
export interface FormField {
  /**
   * The field's place among the elements of `LINKEDIN_JOBS.form.control` inside the form's screen, in document order, or -1 for a
   * synthesised field (an `Upload ...` button). The field is found again by this and its question, never by an id, which LinkedIn
   * re-generates when it re-mounts a control.
   */
  ordinal: number;
  kind: FieldKind;
  /** For a text field, its input type (text, tel, email, number). */
  inputType?: string;
  /** The question, with the required star taken off. */
  question: string;
  required: boolean;
  /** The field holds a value: text typed in, a ticked radio or checkbox, a select with a real option chosen. */
  filled: boolean;
  /** For a select, its real options (the empty and "Select an option" ones are placeholders and left out); for a radio group or checkbox group, its options. */
  options?: FormOption[];
  /** The character limit read from the counter under a text field (`0/20`), when there is one. */
  maxLength?: number;
  /** The error text LinkedIn shows for the field after a refused press; '' when none. */
  error: string;
}

/** One read of the form's dialog. */
export interface FormPage {
  /** A dialog holding the Easy Apply screen is open. When false, nothing else is filled in. */
  open: boolean;
  /** The `n/m pages` counter. */
  counter?: { current: number; total: number };
  /** The progress bar's value, 20, 40, and so on. */
  progress?: number;
  /** The dialog's heading, `Apply to <Company>`. */
  dialogHeading: string;
  /** The page's own heading: `Contact info`, `Resume`, `Additional Questions`. */
  section: string;
  /** The footer's buttons' texts in order; the last one advances. */
  buttons: string[];
  /** LinkedIn's daily-limit wording when the dialog shows it, cut to one line. */
  limitMessage?: string;
  fields: FormField[];
}

const EMPTY_PAGE: FormPage = { open: false, dialogHeading: '', section: '', buttons: [], fields: [] };
const MAX_LIMIT_CHARS = 160;

/**
 * Reads the form's dialog in the page, in one pass: the counter, the progress, the headings, the footer's buttons, and every
 * field (selects, text inputs and textareas, radio groups, checkbox groups and lone checkboxes, typeaheads, files). Each field is
 * read from what the study of 2026-12-06 showed (facts file, section 3); a select, a textarea, a checkbox group, a typeahead, and a
 * file field were NOT seen there and are built from other tools' reports, so a field of one of those kinds that is misread fails
 * safe: it is left empty, LinkedIn refuses the press, and the job ends as unknown_step or fill_not_accepted, never as a Submit on
 * an empty required field. The read never throws: a page it cannot read gives a page that is not open.
 */
export async function readFormPage(page: Page): Promise<FormPage> {
  // The callback below runs in the browser. withNameHelper gives it the `__name` helper tsx's compile step expects.
  return page
    .evaluate(
      withNameHelper((arg: {
        dialog: string;
        screen: string;
        heading: string;
        counter: string;
        progress: string;
        footerButton: string;
        control: string;
        limit: { source: string; flags: string };
        maxLimit: number;
      }) => {
        const clean = (text: string | null | undefined): string => (text ?? '').replace(/\s+/g, ' ').trim();
        const visible = (el: Element): boolean => {
          if (el.getClientRects().length === 0) return false;
          const style = getComputedStyle(el);
          return style.visibility !== 'hidden' && style.display !== 'none';
        };
        const dialog = Array.from(document.querySelectorAll(arg.dialog)).find((candidate) => candidate.querySelector(arg.screen));
        const screen = dialog?.querySelector(arg.screen);
        if (!dialog || !screen) return null;

        const splitStar = (text: string): { text: string; star: boolean } => {
          const star = /\s*\*\s*$/.test(text);
          return { text: star ? text.replace(/\s*\*\s*$/, '').trim() : text, star };
        };
        const sameText = (a: string, b: string): boolean => a.toLowerCase().replace(/\s+/g, ' ').trim() === b.toLowerCase().replace(/\s+/g, ' ').trim();
        // The paragraph a control is asked by: the nearest `p` before it, looked for among the previous siblings of the control and
        // of its ancestors. A sibling holding other controls belongs to another question and is not read.
        const paragraphBefore = (start: Element): string => {
          let node: Element | null = start;
          for (let level = 0; level < 4 && node && node !== screen; level += 1) {
            for (let sibling = node.previousElementSibling; sibling; sibling = sibling.previousElementSibling) {
              if (sibling.matches('p')) return clean(sibling.textContent);
              if (sibling.querySelector('input, select, textarea, fieldset')) break;
              const found = sibling.querySelector('p');
              if (found) return clean(found.textContent);
            }
            node = node.parentElement;
          }
          return '';
        };
        const wrapperOf = (el: Element): Element => el.closest('[componentkey^="easyApplyFieldFocus_"]') ?? el.parentElement?.parentElement ?? el;
        const errorWords = /\b(?:required|invalid|valid|must|error|too long|too short|enter a)\b/i;
        // An error paragraph sits in the field's wrapper: the helper under a text input, or the paragraph after a fieldset. The
        // counter (aria-live), the question itself, and the options' own paragraphs are not errors.
        const errorOf = (el: Element, question: string): string => {
          for (const paragraph of Array.from(wrapperOf(el).querySelectorAll('p'))) {
            if (el !== paragraph && el.contains(paragraph)) continue;
            if (paragraph.hasAttribute('aria-live')) continue;
            const text = clean(paragraph.textContent);
            if (text === '' || sameText(splitStar(text).text, question)) continue;
            if (errorWords.test(text)) return text;
          }
          return '';
        };
        const counterLimit = (el: Element): number | undefined => {
          const ids = (el.getAttribute('aria-describedby') ?? '').split(/\s+/).filter((id) => id !== '');
          for (const id of ids) {
            const helper = document.getElementById(id);
            if (!helper) continue;
            const spoken = /\bof (\d+) characters\b/i.exec(clean(helper.textContent));
            if (spoken) return Number(spoken[1]);
            const shown = /\/\s*(\d+)/.exec(clean(helper.querySelector('span[aria-hidden="true"]')?.textContent));
            if (shown) return Number(shown[1]);
          }
          return undefined;
        };
        const optionText = (radio: HTMLInputElement, group: Element, useAria: boolean): string => {
          const aria = clean(radio.getAttribute('aria-label'));
          if (useAria) return aria;
          let node: Element | null = radio.parentElement;
          for (let level = 0; level < 5 && node && node !== group; level += 1) {
            if (node.querySelectorAll('input[type="radio"], input[type="checkbox"]').length !== 1) break;
            const found = node.querySelector('p');
            if (found) return clean(found.textContent);
            node = node.parentElement;
          }
          return aria;
        };
        const choiceOptions = (inputs: HTMLInputElement[], group: Element): { text: string; labelFor: string; checked: boolean }[] => {
          const labels = inputs.map((input) => clean(input.getAttribute('aria-label')));
          const useAria = labels.every((label) => label !== '') && new Set(labels).size === labels.length;
          return inputs.map((input) => ({ text: optionText(input, group, useAria), labelFor: input.id, checked: input.checked }));
        };

        const placeholderOption = (option: HTMLOptionElement): boolean =>
          option.hidden === true || clean(option.textContent) === '' || option.value === '' || /^select an option$/i.test(clean(option.textContent));
        const fields: unknown[] = [];
        const controls = Array.from(screen.querySelectorAll(arg.control));
        const grouped = new Set<Element>();
        controls.forEach((el, ordinal) => {
          if (grouped.has(el)) return;
          if (el instanceof HTMLSelectElement) {
            if (!visible(el)) return;
            const own = clean(el.labels?.[0]?.textContent) || clean(el.getAttribute('aria-label')) || paragraphBefore(el);
            const label = splitStar(own);
            const options: { text: string; domIndex: number }[] = [];
            Array.from(el.options).forEach((option, domIndex) => {
              if (!placeholderOption(option)) options.push({ text: clean(option.textContent), domIndex });
            });
            const chosen = el.options[el.selectedIndex];
            fields.push({
              ordinal,
              kind: 'select',
              question: label.text,
              required: el.required || label.star,
              filled: chosen !== undefined && !placeholderOption(chosen),
              options,
              error: errorOf(el, label.text),
            });
            return;
          }
          if (el instanceof HTMLTextAreaElement || (el instanceof HTMLInputElement && !['radio', 'checkbox', 'file', 'button', 'submit', 'reset', 'image', 'hidden'].includes(el.type))) {
            if (!visible(el)) return;
            const paragraph = splitStar(paragraphBefore(el));
            const aria = clean(el.getAttribute('aria-label'));
            const own = splitStar(clean(el.labels?.[0]?.textContent) || aria || paragraph.text);
            const question = own.text;
            const typeahead =
              el instanceof HTMLInputElement &&
              (el.getAttribute('role') === 'combobox' || el.hasAttribute('aria-autocomplete') || el.hasAttribute('aria-owns') || el.hasAttribute('aria-controls'));
            fields.push({
              ordinal,
              kind: el instanceof HTMLTextAreaElement ? 'textarea' : typeahead ? 'typeahead' : 'text',
              inputType: el instanceof HTMLInputElement ? el.type : 'textarea',
              question,
              required: el.required || own.star || (paragraph.star && (aria === '' || sameText(paragraph.text, aria))),
              filled: el.value.trim() !== '',
              maxLength: counterLimit(el) ?? (el.maxLength > 0 ? el.maxLength : undefined),
              error: errorOf(el, question),
            });
            return;
          }
          if (el instanceof HTMLInputElement && el.type === 'file') {
            const paragraph = splitStar(paragraphBefore(el));
            fields.push({ ordinal, kind: 'file', question: paragraph.text, required: el.required || paragraph.star, filled: false, error: '' });
            return;
          }
          if (el instanceof HTMLInputElement && (el.type === 'radio' || el.type === 'checkbox')) {
            if (el.closest('fieldset')) return;
            if (el.type === 'checkbox') {
              const aria = clean(el.getAttribute('aria-label'));
              const beside = clean(el.parentElement?.parentElement?.querySelector('p')?.textContent);
              const label = splitStar(aria || beside || paragraphBefore(el));
              fields.push({ ordinal, kind: 'checkbox', question: label.text, required: el.required || label.star, filled: el.checked, error: '' });
              return;
            }
            // Radios outside a fieldset are one group by their shared name.
            const siblings = el.name === '' ? [el] : controls.filter((other): other is HTMLInputElement => other instanceof HTMLInputElement && other.type === 'radio' && other.name === el.name && !other.closest('fieldset'));
            siblings.forEach((sibling) => grouped.add(sibling));
            const question = splitStar(paragraphBefore(el) || clean(el.getAttribute('aria-label')));
            fields.push({
              ordinal,
              kind: 'radio',
              question: question.text,
              required: el.required || question.star,
              filled: siblings.some((sibling) => sibling.checked),
              options: choiceOptions(siblings, screen),
              error: errorOf(el, question.text),
            });
            return;
          }
          if (el instanceof HTMLFieldSetElement) {
            const radios = Array.from(el.querySelectorAll('input[type="radio"]')) as HTMLInputElement[];
            const boxes = Array.from(el.querySelectorAll('input[type="checkbox"]')) as HTMLInputElement[];
            if (radios.length === 0 && boxes.length === 0) return;
            const inputs = radios.length > 0 ? radios : boxes;
            const shared = clean(inputs[0].getAttribute('aria-label'));
            const heading = splitStar(paragraphBefore(el) || clean(el.querySelector('legend')?.textContent) || (inputs.every((input) => clean(input.getAttribute('aria-label')) === shared) ? shared : ''));
            const isLoneBox = radios.length === 0 && boxes.length === 1;
            fields.push({
              ordinal,
              kind: radios.length > 0 ? 'radio' : isLoneBox ? 'checkbox' : 'checkboxes',
              question: heading.text,
              required: heading.star || el.getAttribute('aria-required') === 'true',
              filled: inputs.some((input) => input.checked),
              ...(isLoneBox ? {} : { options: choiceOptions(inputs, el) }),
              error: errorOf(el, heading.text),
            });
          }
        });
        // An `Upload ...` button that is not the resume's stands for a file the page asks for (a cover letter).
        Array.from(screen.querySelectorAll('button')).forEach((button) => {
          const name = clean(button.textContent);
          if (!/^upload\b/i.test(name) || /resume|\bcv\b/i.test(name)) return;
          const paragraph = splitStar(paragraphBefore(button));
          fields.push({ ordinal: -1, kind: 'file', question: paragraph.text || name, required: paragraph.star, filled: false, error: '' });
        });

        const column = screen.querySelector('[data-testid="lazy-column"]') ?? screen;
        const headingElement = Array.from(column.querySelectorAll('h3, p')).find((el) => !el.closest('fieldset') && clean(el.textContent) !== '');
        const counterMatch = /(\d+)\s*\/\s*(\d+)\s*pages?/i.exec(clean(screen.querySelector(arg.counter)?.textContent));
        const bar = screen.querySelector(arg.progress)?.getAttribute('aria-valuenow');
        const spoken = /(\d+)\s*percent complete/i.exec(clean(screen.textContent));
        const progressText = bar ?? (spoken ? spoken[1] : null);

        const limit = new RegExp(arg.limit.source, arg.limit.flags);
        // The limit message is looked for only in text that is not a question: not inside a field's wrapper, fieldset, or label, and
        // not a paragraph that is a field's own question. The review page repeats the questions and answers as plain paragraphs, so
        // there only alert and status regions are read.
        const questions = new Set((fields as { question?: string }[]).map((field) => (field.question ?? '').toLowerCase()));
        const onReview = /^review your application/i.test(clean(dialog.querySelector(arg.heading)?.textContent)) || /^review/i.test(clean(headingElement?.textContent));
        const notices = Array.from(dialog.querySelectorAll(onReview ? '[role="alert"], [role="status"]' : 'p, h2, h3, h4, [role="alert"], [role="status"]'))
          .filter((el) => el.closest('fieldset, label, [componentkey^="easyApplyFieldFocus_"]') === null)
          .map((el) => clean(el.textContent))
          .filter((text) => text !== '' && !questions.has(splitStar(text).text.toLowerCase()));
        const noticeText = notices.find((text) => limit.test(text));
        let limitMessage: string | undefined;
        if (noticeText !== undefined) {
          const limitAt = noticeText.search(limit);
          const from = Math.max(0, limitAt - 80);
          const before = noticeText.slice(from, limitAt);
          const start = Math.max(before.lastIndexOf('. '), before.lastIndexOf('! ')) + 1;
          limitMessage = noticeText.slice(from + start, limitAt + arg.maxLimit).trim().slice(0, arg.maxLimit);
        }
        return {
          open: true,
          counter: counterMatch ? { current: Number(counterMatch[1]), total: Number(counterMatch[2]) } : undefined,
          progress: progressText !== null && progressText !== undefined && /^\d+$/.test(progressText) ? Number(progressText) : undefined,
          dialogHeading: clean(dialog.querySelector(arg.heading)?.textContent),
          section: headingElement ? splitStar(clean(headingElement.textContent)).text : '',
          buttons: Array.from(dialog.querySelectorAll(arg.footerButton)).map((button) => clean(button.textContent)),
          limitMessage,
          fields,
        };
      }),
      {
        dialog: LINKEDIN_JOBS.form.dialog,
        screen: LINKEDIN_JOBS.form.screen,
        heading: LINKEDIN_JOBS.form.heading,
        counter: LINKEDIN_JOBS.form.counter,
        progress: LINKEDIN_JOBS.form.progress,
        footerButton: LINKEDIN_JOBS.form.footerButton,
        control: LINKEDIN_JOBS.form.control,
        limit: { source: LINKEDIN_JOB_TEXT.limit.source, flags: LINKEDIN_JOB_TEXT.limit.flags },
        maxLimit: MAX_LIMIT_CHARS,
      },
    )
    .then((read) => (read === null ? EMPTY_PAGE : (read as unknown as FormPage)))
    .catch(() => EMPTY_PAGE);
}

/** True for the resume page's choice of file: a radio group asked as `Resume` (or `CV`). Its options are the account's saved resumes. */
export function isResumeField(field: Pick<FormField, 'kind' | 'question'>): boolean {
  return field.kind === 'radio' && /^(?:resume|cv)$/i.test(field.question.trim());
}

/**
 * True when a typed question wants a number: it asks how many, for a count of something, for years or months of anything, or for
 * an amount of money (salary, CTC, pay, a package, LPA), or its input is a number input. The character limit is not looked at: a
 * limit of 20 sits under a "describe yourself" box as well as under a years box, so the words decide. "Current CTC", "expected CTC",
 * and "financial expectations (monthly gross)" are numbers; "What is your notice period?" is left as text, since it may be answered
 * in words (a refused answer is then asked again as a number, see questionOf). A textarea is never a number question (questionOf).
 */
export function isNumberQuestion(text: string, inputType?: string): boolean {
  if (inputType === 'number') return true;
  return /\bhow many\b|\byears?\b|\bmonths?\b|\b(?:number|count|total) of\b|\bhow much\b|\b(?:salary|ctc|compensation|stipend|lpa|package)\b|\bexpected pay\b|\bper (?:month|annum|year)\b|\bfinancial expectations?\b|\bgross\b|\bmonthly\b/i.test(
    text,
  );
}

const QUESTION_TYPE: Record<'select' | 'radio' | 'checkboxes', QuestionType> = { select: 'select', radio: 'single', checkboxes: 'multi' };

const MONTHS = ['january', 'february', 'march', 'april', 'may', 'june', 'july', 'august', 'september', 'october', 'november', 'december'];

/** Labels of boxes that are never a consent: the top choice, following a company, and a current job. */
const CONSENT_EXCLUDED = /top choice|\bfollow\b|currently work|current(?:ly)? (?:employer|job|role)/i;
/** The words that make a box's label read as a consent. */
const CONSENT_WORDS = /\b(?:agree|consent|acknowledge|declare|certify|confirm|authori[sz]e|privacy|terms|policy)\b/i;

/**
 * True for a required, unticked lone box whose label reads as a consent: it asks you to agree, consent, acknowledge, declare,
 * certify, confirm, or authorize something, or names a privacy notice, terms, or a policy. "You declare that you have read and agree
 * to the privacy notice of X" is one, as are "I agree to the terms and conditions" and "I certify that my details are true". The
 * top-choice box, the follow-company box, and "I currently work here" are never one: none is required, and a label about a top
 * choice, following, or a current job is excluded by its words as well. A claim of eligibility is never a consent either, whatever
 * else it says: "I confirm I am authorized to work in India" (also eligible, visa, sponsorship, relocation, notice period, years,
 * experience, salary, CTC) is left to the owner, since the tool never claims eligibility by ticking.
 */
export function isConsentBox(field: Pick<FormField, 'kind' | 'question' | 'required' | 'filled'>): boolean {
  if (field.kind !== 'checkbox' || !field.required || field.filled) return false;
  if (CONSENT_EXCLUDED.test(field.question) || LINKEDIN_JOB_TEXT.eligibilityWords.test(field.question)) return false;
  return CONSENT_WORDS.test(field.question);
}

/** True for a page the form builds from the owner's LinkedIn profile: its heading is "Work experience" or "Education". */
export function isProfileSectionPage(section: string): boolean {
  return /^(?:work experience|education)$/i.test(section.replace(/\s*\*\s*$/, '').trim());
}

/** Words that make a label a full question of its own: at least this many words with letters in them, or a closing question mark. */
const FULL_QUESTION_WORDS = 5;

/** True when a label is a full question of its own: it ends with a question mark, or has at least FULL_QUESTION_WORDS words. */
function isFullQuestion(label: string): boolean {
  return /\?\s*$/.test(label) || label.split(/\s+/).filter((word) => /\p{L}/u.test(word)).length >= FULL_QUESTION_WORDS;
}

/** `month` for a select whose options are the twelve month names, `year` for one whose options are all four-digit years. */
function dateSelectKind(field: Pick<FormField, 'kind' | 'options'>): 'month' | 'year' | undefined {
  if (field.kind !== 'select') return undefined;
  const texts = (field.options ?? []).map((option) => option.text.trim().toLowerCase());
  if (texts.length === 12 && texts.every((text) => MONTHS.includes(text))) return 'month';
  if (texts.length > 0 && texts.every((text) => /^\d{4}$/.test(text))) return 'year';
  return undefined;
}

/**
 * True for a month or year select whose label is not a full question (the "From" and "To" pairs of a work or education history),
 * whatever the page heading: such a field is about the owner's history, which the AI is never to invent.
 */
export function isDateSelect(field: Pick<FormField, 'kind' | 'question' | 'options'>): boolean {
  return dateSelectKind(field) !== undefined && !isFullQuestion(field.question.trim());
}

/**
 * The text a field is asked as. The field's own label (`field.question`) stays the field's identity on the page; this is what the
 * answer tiers and the answer cache see, so a bare label such as "From" or "School" is never asked without its section.
 *
 * - The section is the page's heading. On a page headed "Additional Questions", or with no heading, nothing is put in front, and a
 *   label that is a full question of its own (it ends with a question mark, or has five or more words) is left as it is whatever the
 *   page: answers are cached under these texts already.
 * - Any other label gets the section in front: "Work experience: Your title", "Education: School", "Contact info: Pronouns".
 *   The sections of a resume-style form are worded as what they mean, so one answer fits every job and is safe to cache:
 *   "Work experience" is "Work experience (your most recent job)", and "Education" is "Education (your most recent)" (the wording
 *   never says "degree", which a profile rule about degrees would take for a question about one).
 * - A select whose options are the twelve month names ends with " (month)", and one whose options are all four-digit years with
 *   " (year)", so a From and To pair under the same label reads "Work experience (your most recent job): From (month)" and
 *   "... From (year)", and on an Education page "Education (your most recent): To (year)".
 */
export function askedText(field: Pick<FormField, 'kind' | 'question' | 'options'>, section: string): string {
  const label = field.question.trim();
  const dateKind = dateSelectKind(field);
  const suffix = dateKind === 'month' ? ' (month)' : dateKind === 'year' ? ' (year)' : '';
  const heading = section.replace(/\s*\*\s*$/, '').trim();
  const full = isFullQuestion(label);
  if (heading === '' || /^additional questions$/i.test(heading) || (full && suffix === '')) return label + suffix;
  const named = /^work experience$/i.test(heading)
    ? 'Work experience (your most recent job)'
    : /^education$/i.test(heading)
      ? 'Education (your most recent)'
      : heading;
  return named + ': ' + label + suffix;
}

/**
 * Which block of a repeated label each field is in, by the field's ordinal: the first field of an asked text is entry 1, a later field
 * of the same asked text on the same page is entry 2, 3, and so on. Only the first block is asked with the plain text.
 */
export function entryNumbers(fields: readonly FormField[], section: string): Map<number, number> {
  const seen = new Map<string, number>();
  const entries = new Map<number, number>();
  for (const field of fields) {
    const text = askedText(field, section);
    const entry = (seen.get(text) ?? 0) + 1;
    seen.set(text, entry);
    entries.set(field.ordinal, entry);
  }
  return entries;
}

/**
 * The question a field puts to the answer tiers: its key, type, and options, always required (only required fields are asked). The
 * text is askedText(): the label with its section in front where the label is not a full question of its own. A text input is a
 * number question when its words say so (isNumberQuestion) or when `asNumber` is set: the walk sets it for a box that refused text
 * with "Invalid input", since such a box takes whole numbers only. A textarea is never a number question.
 */
export function questionOf(field: FormField, section = '', asNumber = false, entry = 1): Question {
  const options = field.options?.map((option) => option.text);
  // A later repeat of the same text on one page (a second job on a work-history page) carries its number, so it has a key of its own.
  const text = entry > 1 ? askedText(field, section) + ' (entry ' + entry + ')' : askedText(field, section);
  const type: QuestionType =
    field.kind === 'select' || field.kind === 'radio' || field.kind === 'checkboxes'
      ? QUESTION_TYPE[field.kind]
      : field.kind === 'text' && (asNumber || isNumberQuestion(field.question, field.inputType))
        ? 'number'
        : 'text';
  return { key: questionKey(text, type, options), text, type, ...(options ? { options } : {}), required: true };
}

export type FooterKind = 'submit' | 'review' | 'advance' | 'back' | 'other';

/** What a footer button does, by its text: `Submit application`, `Review`, `Next` and `Continue ...`, `Back`. */
export function footerKind(text: string): FooterKind {
  if (LINKEDIN_JOB_TEXT.submit.test(text)) return 'submit';
  if (LINKEDIN_JOB_TEXT.review.test(text)) return 'review';
  if (LINKEDIN_JOB_TEXT.advance.test(text)) return 'advance';
  if (/^\s*back\s*$/i.test(text)) return 'back';
  return 'other';
}

/** The last footer button's text, which is the one that advances; '' when the footer has none. */
export function lastButton(page: Pick<FormPage, 'buttons'>): string {
  return page.buttons[page.buttons.length - 1] ?? '';
}

/** What tells one page of the form from the next: its counter, its progress, its heading, and what its last button says. */
export function pageSignature(page: FormPage): string {
  const counter = page.counter ? `${page.counter.current}/${page.counter.total}` : '';
  return [counter, page.progress ?? '', page.section, lastButton(page)].join('|');
}

/** A page as one log line, with no value in it: the counter, the heading, the buttons, and the fields' kinds and questions. */
export function describePage(page: FormPage): string {
  const counter = page.counter ? `page ${page.counter.current}/${page.counter.total}` : 'a page';
  const fields = page.fields.map((field) => `${field.kind}${field.required ? '*' : ''}${field.filled ? ' (filled)' : ''}`).join(', ');
  return `${counter}, "${page.section || page.dialogHeading}", ${page.fields.length} fields [${fields}], buttons ${page.buttons.join(' / ') || '(none)'}`;
}
