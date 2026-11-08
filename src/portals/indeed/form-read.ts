import type { Page } from 'playwright';
import { withNameHelper } from '../../core/page-callback';
import { questionKey } from '../../core/question-key';
import { stripTerminalControls } from '../../core/terminal-text';
import type { Question, QuestionType } from '../../core/types';
import { TEXT as NAUKRI_TEXT } from '../naukri/selectors';
import { BEHAVIOUR, SELECTORS, STEP_RULES, TEXT, type StepKind } from './selectors';

export type FieldKind = 'radio' | 'checkbox' | 'select' | 'text' | 'textarea' | 'number' | 'date' | 'tel' | 'email' | 'file' | 'other';

export interface FormOption {
  text: string;
  /**
   * For a radio or checkbox group, a selector of the option's input; for a select, the option's value; for a list that opens
   * from a box (FormField.widget `listbox`), a selector of the list's item.
   */
  selector: string;
}

/** One field of a form step: a single control, or a group of radio buttons or checkboxes that share a name. */
export interface FormField {
  /** A selector of the control, or of the group's fieldset or first input. */
  selector: string;
  kind: FieldKind;
  /** The field's label, legend, or nearest preceding text; '' when none was found. */
  label: string;
  required: boolean;
  empty: boolean;
  /** The field is marked wrong (aria-invalid, or an error text it is described by). */
  invalid: boolean;
  /** The field held a value when the step was read: Indeed fills past answers in, and those are left alone. */
  prefilled: boolean;
  options?: FormOption[];
  placeholder?: string;
  /** For a date field, the format it takes: YYYY-MM-DD for a native date input, else its placeholder's, such as DD/MM/YYYY. */
  dateFormat?: string;
  /** The control's own character limit (`maxlength`), when it has one. */
  maxLength?: number;
  /**
   * `listbox` for a select drawn as a list that opens from a box (role="combobox") rather than a `<select>`: it is answered by
   * pressing the box and then the option, and its options' selectors find the list's items.
   */
  widget?: 'listbox';
}

/** A placeholder that shows a date format, such as DD/MM/YYYY or YYYY-MM-DD. */
const DATE_PLACEHOLDER = /^(DD|MM|YYYY)[/.-](DD|MM|YYYY)[/.-](DD|MM|YYYY)$/i;

export interface FormStep {
  url: string;
  path: string;
  headings: string[];
  kind: StepKind;
  fields: FormField[];
  buttons: string[];
  /** Visible error messages on the step. */
  alerts: string[];
}

/** The longest text kept from a label, heading, button, or alert. */
const MAX_TEXT_CHARS = 300;
const MAX_HEADINGS = 12;
const MAX_BUTTONS = 30;
const MAX_ALERTS = 12;

interface RawField extends Omit<FormField, 'label' | 'options' | 'placeholder'> {
  position: number;
  label: string;
  options?: FormOption[];
  placeholder?: string;
}

interface RawStep {
  headings: string[];
  fields: RawField[];
  buttons: string[];
  alerts: string[];
}

const EMPTY_STEP: RawStep = { headings: [], fields: [], buttons: [], alerts: [] };

/**
 * Reads the step in the page: every visible control with its label, whether it is required, empty, and marked wrong, the
 * options of a group or a select, plus the headings, the buttons, and the alerts. Radio and checkbox inputs that share a
 * name (or a fieldset) are one field whose label is the fieldset's legend, the group's aria label, or the nearest text
 * before the group. Nothing here depends on Indeed's generated class names. The read never throws: a page that cannot be
 * read gives an empty step.
 */
async function readRawStep(page: Page, root = ''): Promise<RawStep> {
  // The callback below runs in the browser. Its named functions are rewritten by tsx with a __name helper the page lacks,
  // so withNameHelper gives the callback its own.
  const read = await page
    .evaluate(
      withNameHelper((arg) => {
        const MAX = arg.maxChars;
        const requiredMark = new RegExp(arg.requiredMark.source, arg.requiredMark.flags);
        const optionalMark = new RegExp(arg.optionalMark.source, arg.optionalMark.flags);
        const selectPlaceholder = new RegExp(arg.selectPlaceholder.source, arg.selectPlaceholder.flags);
        const textOf = (el: Element | null): string => (el?.textContent ?? '').replace(/\s+/g, ' ').trim().slice(0, MAX);
        const visible = (el: Element): boolean => {
          if (el.getClientRects().length === 0) return false;
          const style = getComputedStyle(el);
          return style.visibility !== 'hidden' && style.display !== 'none';
        };
        const escapeAttr = (value: string): string => value.replace(/\\/g, '\\\\').replace(/"/g, '\\"');
        const pathOf = (el: Element): string => {
          const steps: string[] = [];
          let node: Element | null = el;
          while (node && node !== document.body) {
            const parent: Element | null = node.parentElement;
            if (!parent) break;
            const index = Array.from(parent.children).indexOf(node) + 1;
            steps.unshift(`${node.tagName.toLowerCase()}:nth-child(${index})`);
            node = parent;
          }
          return `body > ${steps.join(' > ')}`;
        };
        // A field is found again by its name when no other element shares it (Indeed's questions are named q_<hash>, which
        // stays put while their React ids change on a re-render, seen 2026-11-06), else by its id, else by its place.
        const selectorOf = (el: Element): string => {
          const name = el.getAttribute('name');
          if (name && el.matches('input:not([type="radio"]):not([type="checkbox"]), select, textarea')) {
            const byName = `${el.tagName.toLowerCase()}[name="${escapeAttr(name)}"]`;
            if (document.querySelectorAll(byName).length === 1) return byName;
          }
          return el.id ? `#${CSS.escape(el.id)}` : pathOf(el);
        };
        const labelFor = (el: Element): Element | null =>
          (el.id ? document.querySelector(`label[for="${escapeAttr(el.id)}"]`) : null) ?? el.closest('label');
        const labelledBy = (el: Element): string =>
          (el.getAttribute('aria-labelledby') ?? '')
            .split(/\s+/)
            .filter(Boolean)
            .map((id) => textOf(document.getElementById(id)))
            .join(' ')
            .trim();
        const ownLabel = (el: Element): string => {
          const label = labelFor(el);
          if (label) {
            const text = textOf(label);
            if (text) return text;
          }
          return (el.getAttribute('aria-label') ?? '').trim() || labelledBy(el);
        };
        const describedByError = (el: Element): boolean =>
          (el.getAttribute('aria-describedby') ?? '')
            .split(/\s+/)
            .filter(Boolean)
            .some((id) => {
              const described = document.getElementById(id);
              return described !== null && visible(described) && textOf(described) !== '' && (/error|invalid/i.test(id) || described.matches(arg.alertSelector));
            });
        const isInvalid = (el: Element): boolean => el.getAttribute('aria-invalid') === 'true' || describedByError(el);
        const markedRequired = (el: Element, label: string): boolean =>
          (el as HTMLInputElement).required || el.getAttribute('aria-required') === 'true' || (requiredMark.test(label) && !optionalMark.test(label));

        type Control = HTMLInputElement | HTMLSelectElement | HTMLTextAreaElement;
        const SKIPPED_TYPES = ['hidden', 'submit', 'button', 'reset', 'image'];
        // With a root (Wellfound's apply dialog), only what is inside it is read; selectors stay unique in the whole page. A root
        // that is not there (a panel that has just closed) gives an empty step, never the page around it.
        const rootElement = arg.root === '' ? null : document.querySelector(arg.root);
        if (arg.root !== '' && rootElement === null) return { headings: [], fields: [], buttons: [], alerts: [] };
        const scope: ParentNode = rootElement ?? document;
        // Indeed draws some single choices as a list that opens from a box (seen 2026-11-08 on a Capco form: a div with
        // role="combobox" and "Select an option", whose popup holds a search box and role="option" items such as "0-4yrs").
        // The box is read below as one select field; its popup's search box is not a question of its own.
        // A combobox that wraps a native control (the ARIA 1.1 pattern) is not one: its control is read as usual.
        const comboboxes = Array.from(scope.querySelectorAll('[role="combobox"]')).filter(
          (el) =>
            !el.matches('input, select, textarea') &&
            el.querySelector('input:not([type="hidden"]), select, textarea') === null &&
            visible(el) &&
            !el.matches(arg.recaptcha) &&
            el.closest(arg.recaptcha) === null,
        );
        // `aria-controls` may name several ids; the first that is in the page is the box's popup.
        const popupOf = (box: Element): HTMLElement | null =>
          (box.getAttribute('aria-controls') ?? '')
            .split(/\s+/)
            .filter(Boolean)
            .map((id) => document.getElementById(id))
            .find((popup): popup is HTMLElement => popup !== null) ?? null;
        const comboPopups = comboboxes.map(popupOf).filter((popup): popup is HTMLElement => popup !== null);
        const controls = Array.from(scope.querySelectorAll<Control>('input, select, textarea')).filter((el) => {
          const type = (el.getAttribute('type') ?? '').toLowerCase();
          if (SKIPPED_TYPES.includes(type)) return false;
          if (comboPopups.some((popup) => popup.contains(el))) return false;
          // reCAPTCHA's token field is never read or filled, wherever it shows.
          if (el.matches(arg.recaptcha) || el.closest(arg.recaptcha) !== null) return false;
          // A radio or checkbox is often hidden under a styled label: it counts when it or its label can be seen.
          const label = labelFor(el);
          return visible(el) || (label !== null && visible(label));
        });

        interface Group {
          kind: 'radio' | 'checkbox';
          inputs: HTMLInputElement[];
          container: Element | null;
          position: number;
        }
        const groups = new Map<string, Group>();
        const singles: Array<{ el: Control; position: number }> = [];
        controls.forEach((el, position) => {
          const type = el instanceof HTMLInputElement ? el.type.toLowerCase() : el.tagName.toLowerCase();
          if (el instanceof HTMLInputElement && (type === 'radio' || type === 'checkbox')) {
            const container = el.closest('fieldset, [role="group"], [role="radiogroup"]');
            const name = el.getAttribute('name') ?? '';
            const key = name ? `${type}:${name}` : `${type}:${container ? pathOf(container) : pathOf(el.parentElement ?? el)}`;
            const group = groups.get(key);
            if (group) group.inputs.push(el);
            else groups.set(key, { kind: type, inputs: [el], container, position });
            return;
          }
          singles.push({ el, position });
        });

        // Every option label is known before any group label is looked for, so a label is never read as a question.
        const optionLabels = new Set<Element>();
        for (const group of groups.values()) for (const input of group.inputs) {
          const label = labelFor(input);
          if (label) optionLabels.add(label);
        }
        const hasControl = (el: Element): boolean => el.matches('input, select, textarea') || el.querySelector('input, select, textarea') !== null;
        const precedingText = (start: Element): string => {
          let node: Element | null = start;
          for (let depth = 0; node && depth < 6; depth += 1) {
            let sibling = node.previousElementSibling;
            while (sibling) {
              if (!optionLabels.has(sibling) && !hasControl(sibling) && visible(sibling)) {
                const text = textOf(sibling);
                if (text) return text;
              }
              sibling = sibling.previousElementSibling;
            }
            node = node.parentElement;
            if (node === document.body) break;
          }
          return '';
        };
        const groupLabel = (group: Group): string => {
          const first = group.inputs[0];
          const legend = group.container?.tagName === 'FIELDSET' ? group.container.querySelector('legend') : null;
          if (legend) {
            const text = textOf(legend);
            if (text) return text;
          }
          if (group.container) {
            const aria = (group.container.getAttribute('aria-label') ?? '').trim() || labelledBy(group.container);
            if (aria) return aria;
          }
          return precedingText(group.container ?? labelFor(first) ?? first);
        };

        const fields: Array<{
          position: number;
          selector: string;
          kind: string;
          label: string;
          required: boolean;
          empty: boolean;
          invalid: boolean;
          prefilled: boolean;
          options?: Array<{ text: string; selector: string }>;
          placeholder?: string;
          dateFormat?: string;
          maxLength?: number;
          widget?: 'listbox';
        }> = [];
        const datePlaceholder = new RegExp(arg.datePlaceholder.source, arg.datePlaceholder.flags);
        for (const group of groups.values()) {
          const options = group.inputs.map((input) => {
            const label = labelFor(input);
            const text = (label ? textOf(label) : '') || (input.getAttribute('aria-label') ?? '').trim() || input.value;
            return { text, selector: selectorOf(input) };
          });
          const label = groupLabel(group);
          const empty = !group.inputs.some((input) => input.checked);
          const required =
            group.inputs.some((input) => markedRequired(input, '')) ||
            (group.container !== null && group.container.getAttribute('aria-required') === 'true') ||
            (requiredMark.test(label) && !optionalMark.test(label));
          const invalid = group.inputs.some(isInvalid) || (group.container !== null && isInvalid(group.container));
          fields.push({
            position: group.position,
            selector: selectorOf(group.container ?? group.inputs[0]),
            kind: group.kind,
            label,
            required,
            empty,
            invalid,
            prefilled: !empty,
            options,
          });
        }
        for (const { el, position } of singles) {
          const tag = el.tagName.toLowerCase();
          const type = el instanceof HTMLInputElement ? el.type.toLowerCase() : tag;
          const label = ownLabel(el);
          // Indeed builds its number questions as text boxes: an id starting number-input, a helper text named
          // number-question, and min and max (seen 2026-11-06). Those, and numeric input modes, are number questions.
          const numeric =
            /^number-input/i.test(el.id) ||
            /number-question/i.test(el.getAttribute('aria-describedby') ?? '') ||
            el.hasAttribute('min') ||
            el.hasAttribute('max') ||
            /^(numeric|decimal)$/i.test(el.getAttribute('inputmode') ?? '');
          // Its date questions are text boxes too: an id starting date-question-input, a helper text named date-question, and
          // the placeholder DD/MM/YYYY (seen 2026-11-06). Such a box takes the date in its placeholder's format.
          const placeholderText = (el.getAttribute('placeholder') ?? '').trim();
          const dateLike =
            /^date-question/i.test(el.id) || /date-question/i.test(el.getAttribute('aria-describedby') ?? '') || datePlaceholder.test(placeholderText);
          let kind: string;
          let dateFormat: string | undefined;
          if (tag === 'select') kind = 'select';
          else if (tag === 'textarea') kind = 'textarea';
          else if (['text', 'search', 'url', ''].includes(type)) {
            kind = numeric ? 'number' : dateLike ? 'date' : 'text';
            if (kind === 'date') dateFormat = datePlaceholder.test(placeholderText) ? placeholderText.toUpperCase() : 'DD/MM/YYYY';
          } else if (['number', 'date', 'tel', 'email', 'file'].includes(type)) {
            kind = type;
            // A native date input takes ISO text, whatever it shows.
            if (type === 'date') dateFormat = 'YYYY-MM-DD';
          } else kind = 'other';
          let empty: boolean;
          let options: Array<{ text: string; selector: string }> | undefined;
          if (el instanceof HTMLSelectElement) {
            const isPlaceholder = (option: HTMLOptionElement): boolean =>
              option.value === '' || option.disabled || option.hidden !== false || (!option.hasAttribute('value') && selectPlaceholder.test(option.textContent ?? ''));
            options = Array.from(el.options)
              .filter((option) => !isPlaceholder(option))
              .map((option) => ({ text: textOf(option), selector: option.value }));
            const chosen = el.selectedOptions[0];
            empty = chosen === undefined || isPlaceholder(chosen);
          } else if (el instanceof HTMLInputElement && type === 'file') {
            empty = el.files === null || el.files.length === 0;
          } else {
            empty = (el.value ?? '').trim() === '';
          }
          fields.push({
            position,
            selector: selectorOf(el),
            kind,
            label,
            required: markedRequired(el, label),
            empty,
            invalid: isInvalid(el),
            prefilled: !empty,
            options,
            placeholder: el.getAttribute('placeholder') ?? undefined,
            dateFormat,
            // An input or a textarea with no maxlength reports -1.
            maxLength: 'maxLength' in el && (el as HTMLTextAreaElement).maxLength > 0 ? (el as HTMLTextAreaElement).maxLength : undefined,
          });
        }
        // Each list-in-a-box choice, placed among the other fields by where it stands in the page. Its options are the popup's
        // role="option" items (in the page even while the list is closed, seen 2026-11-08), found again by their test ids;
        // it is empty while no option is selected and the box still shows its prompt.
        const testIdSelector = (el: Element): string | undefined => {
          const testId = el.getAttribute('data-testid');
          return testId && document.querySelectorAll(`[data-testid="${escapeAttr(testId)}"]`).length === 1 ? `[data-testid="${escapeAttr(testId)}"]` : undefined;
        };
        for (const box of comboboxes) {
          const following = controls.findIndex((control) => (box.compareDocumentPosition(control) & Node.DOCUMENT_POSITION_FOLLOWING) !== 0);
          const position = (following === -1 ? controls.length : following) - 0.5;
          const popup = popupOf(box);
          const items = Array.from((popup ?? box).querySelectorAll('[role="option"]'));
          const options = items
            .map((item) => ({ text: textOf(item), selector: testIdSelector(item) ?? (item.id ? `#${CSS.escape(item.id)}` : pathOf(item)) }))
            .filter((option) => option.text !== '');
          const label = labelledBy(box) || (box.getAttribute('aria-label') ?? '').trim() || precedingText(box);
          const shown = textOf(box);
          const empty = !items.some((item) => item.getAttribute('aria-selected') === 'true') && (shown === '' || selectPlaceholder.test(shown));
          fields.push({
            position,
            selector: testIdSelector(box) ?? selectorOf(box),
            kind: options.length > 0 ? 'select' : 'other',
            label,
            required: box.getAttribute('aria-required') === 'true' || (requiredMark.test(label) && !optionalMark.test(label)),
            empty,
            invalid: isInvalid(box),
            prefilled: !empty,
            options,
            widget: 'listbox',
          });
        }
        fields.sort((a, b) => a.position - b.position);

        // The headings that carry the job's title on every step say nothing about the step, so they are left out.
        const headings = Array.from(scope.querySelectorAll('h1, h2, h3'))
          .filter((el) => visible(el) && !el.matches(arg.jobTitleHeading))
          .map(textOf)
          .filter((text) => text !== '')
          .slice(0, arg.maxHeadings);
        const buttons = Array.from(scope.querySelectorAll('button, [role="button"], input[type="submit"]'))
          .filter(visible)
          .map((el) => (el instanceof HTMLInputElement ? el.value : textOf(el)))
          .filter((text) => text !== '')
          .slice(0, arg.maxButtons);
        const alerts = Array.from(new Set(Array.from(scope.querySelectorAll(arg.alertSelector)).filter(visible).map(textOf).filter((text) => text !== ''))).slice(
          0,
          arg.maxAlerts,
        );
        return { headings, fields, buttons, alerts };
      }),
      {
        root,
        maxChars: MAX_TEXT_CHARS,
        maxHeadings: MAX_HEADINGS,
        maxButtons: MAX_BUTTONS,
        maxAlerts: MAX_ALERTS,
        alertSelector: SELECTORS.formAlert,
        jobTitleHeading: SELECTORS.jobTitleHeading,
        recaptcha: SELECTORS.recaptcha,
        requiredMark: { source: TEXT.requiredMark.source, flags: TEXT.requiredMark.flags },
        optionalMark: { source: TEXT.optionalMark.source, flags: TEXT.optionalMark.flags },
        selectPlaceholder: { source: NAUKRI_TEXT.selectPlaceholder.source, flags: NAUKRI_TEXT.selectPlaceholder.flags },
        datePlaceholder: { source: DATE_PLACEHOLDER.source, flags: DATE_PLACEHOLDER.flags },
      },
    )
    .catch(() => undefined);
  return (read as RawStep | undefined) ?? EMPTY_STEP;
}

/** Sanitizes text taken from the page: terminal controls are stripped first, then whitespace is collapsed. */
function clean(text: string): string {
  return stripTerminalControls(text).replace(/\s+/g, ' ').trim().slice(0, MAX_TEXT_CHARS);
}

/**
 * A label without the mark that says whether it is required: a trailing asterisk (Indeed puts one in its own element in the
 * label, seen 2026-11-06), "(required)", or "(optional)". The question's text, and so its saved answers, are the same as the
 * same question's on Naukri, which carries no such mark. The mark was read before it was dropped.
 */
function withoutRequiredMark(label: string): string {
  return label.replace(/\s*(\*\s*required|\*|\((required|optional)\))\s*$/i, '').trim();
}

const FIELD_KINDS: ReadonlySet<string> = new Set<FieldKind>(['radio', 'checkbox', 'select', 'text', 'textarea', 'number', 'date', 'tel', 'email', 'file', 'other']);

/**
 * What step the form shows: a Submit button makes it the review step, the surest sign; otherwise the first rule whose path
 * matches the address path, else the first whose heading pattern matches any heading; else unknown.
 */
export function classifyStep(path: string, headings: string[], buttons: string[]): StepKind {
  if (buttons.some((button) => TEXT.submitButton.test(button.trim()))) return 'review';
  for (const rule of STEP_RULES) if (rule.path?.test(path)) return rule.kind;
  for (const rule of STEP_RULES) {
    const pattern = rule.heading;
    if (pattern && headings.some((heading) => pattern.test(heading))) return rule.kind;
  }
  return 'unknown';
}

/** Reads the step in the page; with `root`, only the controls, headings, buttons, and alerts inside the first element it matches. */
export async function readFormStep(page: Page, options: { root?: string } = {}): Promise<FormStep> {
  const url = page.url();
  let path = '';
  try {
    path = new URL(url).pathname;
  } catch {
    path = '';
  }
  const raw = await readRawStep(page, options.root ?? '');
  const headings = raw.headings.map(clean).filter((text) => text !== '');
  const buttons = raw.buttons.map(clean).filter((text) => text !== '');
  const alerts = raw.alerts.map(clean).filter((text) => text !== '');
  const fields: FormField[] = raw.fields.map((field) => ({
    selector: field.selector,
    kind: FIELD_KINDS.has(field.kind) ? (field.kind as FieldKind) : 'other',
    label: withoutRequiredMark(clean(field.label)),
    required: field.required,
    empty: field.empty,
    invalid: field.invalid,
    prefilled: field.prefilled,
    ...(field.options ? { options: field.options.map((option) => ({ text: clean(option.text), selector: option.selector })) } : {}),
    ...(field.placeholder ? { placeholder: clean(field.placeholder) } : {}),
    ...(field.dateFormat ? { dateFormat: field.dateFormat } : {}),
    ...(field.maxLength ? { maxLength: field.maxLength } : {}),
    ...(field.widget === 'listbox' ? { widget: 'listbox' as const } : {}),
  }));
  return { url, path, headings, kind: classifyStep(path, headings, buttons), fields, buttons, alerts };
}

const TYPE_OF: Record<FieldKind, QuestionType> = {
  radio: 'single',
  checkbox: 'multi',
  select: 'select',
  number: 'number',
  date: 'date',
  text: 'text',
  textarea: 'text',
  tel: 'text',
  email: 'text',
  file: 'text',
  other: 'text',
};

/**
 * The question a field asks, for the answer pipeline: its label (else its placeholder) as the text, its own input type as
 * the question type (Indeed's inputs say what they take, unlike Naukri's drawer), and its options' texts.
 */
export function questionOf(field: FormField): Question {
  const type = TYPE_OF[field.kind];
  const text = field.label || field.placeholder || '';
  const options = field.options?.map((option) => option.text);
  return {
    key: questionKey(text, type, options),
    text,
    type,
    options,
    required: field.required,
    ...(type === 'date' ? { dateFormat: field.dateFormat ?? BEHAVIOUR.dateInputFormat } : {}),
  };
}

/** One log line for a step: its kind, path, first heading, field count, and buttons. */
export function describeStep(step: FormStep): string {
  const fields = step.fields.length === 1 ? '1 field' : `${step.fields.length} fields`;
  return `${step.kind} at ${step.path || '(no path)'}: "${step.headings[0] ?? ''}", ${fields}, buttons ${step.buttons.join(' / ') || '(none)'}`;
}
