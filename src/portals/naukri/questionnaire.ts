import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import type { ElementHandle, Locator, Page } from 'playwright';
import { describeFailure } from '../../core/failure-text';
import type { Logger } from '../../core/logger';
import { normalizeText, questionKey } from '../../core/question-key';
import { stripTerminalControls } from '../../core/terminal-text';
import type { Answer, JobRef, Question, QuestionAnswerer, QuestionType } from '../../core/types';
import { pause, SMALL_PAUSE, TYPING_PACE, typingDelayMs } from '../../runner/delays';
import type { QaPair } from '../portal';
import { anyVisible, firstVisible, isApplySuccessVisible, readApplyError } from './page-state';
import { BEHAVIOUR, SELECTORS, TEXT } from './selectors';

export type Widget = 'radio' | 'checkbox' | 'select' | 'date' | 'text';

export interface DrawerRead {
  question: Question;
  widget: Widget;
  botMessageCount: number;
  /**
   * The DOM position of each entry in `question.options`, in the same order. Radio and checkbox positions count the
   * matching labels, a native select counts its option elements, and a custom dropdown counts its open list items.
   * Empty for date and text widgets.
   */
  optionDomIndexes: number[];
}

export type DrawerState = 'success' | 'refused' | 'closed' | 'question' | 'pending';

export type QuestionnaireEnd =
  | 'success'
  | 'refused'
  | 'drawer_closed'
  | 'dry_run'
  | 'skip_job'
  | 'stop_run'
  | 'unanswered'
  | 'fill_not_accepted'
  | 'timeout';

export interface QuestionnaireResult {
  end: QuestionnaireEnd;
  qa: QaPair[];
  /** With the `unanswered` end: the question no tier could answer. */
  unanswered?: Question;
  /** With the `refused` end: the text of the error message Naukri showed instead of taking the application. */
  refusal?: string;
}

export interface QuestionnaireOptions {
  answer: QuestionAnswerer;
  job: JobRef;
  dryRun: boolean;
  /** How long each wait may take: for the drawer to mount, for a question to show, and for the drawer to react to a submit. */
  stepTimeoutMs?: number;
  log?: Logger;
  /** Folder for copies of the drawer when it shows a widget kind no live application has proven yet; nothing is saved without it. */
  captureDir?: string;
  /** Waits the site's step pace (NAUKRI_STEP_DELAY_*) right before each question's Save or Send is pressed. Optional. */
  pace?: () => Promise<void>;
}

/** The most questions answered for one job. A drawer that keeps asking past this is not going to finish. */
const MAX_QUESTIONS_PER_JOB = 25;
/** The hard limit on loop iterations. Each question may take one extra step for its single retry. */
const MAX_STEPS_PER_JOB = MAX_QUESTIONS_PER_JOB * 2;
const POLL_INTERVAL_MS = 400;
/** Longest a probe may wait for an element. Playwright's default is 30 seconds, far past a step. */
const PROBE_TIMEOUT_MS = 2000;
/** The typing timeout before the text's length is added: the per-character delays count against it, so it grows with the text. */
const TYPING_BASE_TIMEOUT_MS = 5000;
/** Pause after an option click, so the drawer can settle before the next one. */
const OPTION_CLICK_PAUSE_MS = 150;
/** Gap between two reads of the drawer. A question is answered only once two reads in a row give the same key. */
const STABLE_READ_GAP_MS = 250;
/** How often to look, after a submit, whether the answered widget has gone. */
const WIDGET_POLL_MS = 100;

/** The drawer is the first visible match, as is every single control read or used below, so a hidden twin cannot stand in. */
function drawer(page: Page): Locator {
  return firstVisible(page.locator(SELECTORS.drawer));
}

async function visible(locator: Locator): Promise<boolean> {
  return locator.isVisible().catch(() => false);
}

/** Sanitizes text taken from the portal: terminal controls are stripped first, then whitespace is collapsed. */
function cleanText(text: string): string {
  return stripTerminalControls(text).replace(/\s+/g, ' ').trim();
}

interface OptionEntry {
  domIndex: number;
  text: string;
}

/** Keeps the positions that have text, each with its DOM position. A position the reader blanked out is dropped. */
function toEntries(texts: string[]): OptionEntry[] {
  const entries: OptionEntry[] = [];
  texts.forEach((raw, domIndex) => {
    const text = cleanText(raw);
    if (text) entries.push({ domIndex, text });
  });
  return entries;
}

// The callbacks passed to evaluateAll and evaluate below run in the browser. Keep named functions out of them: tsx rewrites
// them with a helper the page lacks.

/** The text of every element the locator matches, in DOM order. An element that is not visible gets '' in its position. */
async function readVisibleTexts(items: Locator): Promise<string[]> {
  return items
    .evaluateAll((elements) =>
      elements.map((element) => {
        const box = element.getBoundingClientRect();
        const shown = box.width > 0 && box.height > 0 && getComputedStyle(element).visibility !== 'hidden';
        return shown ? ((element as HTMLElement).innerText ?? '') : '';
      }),
    )
    .catch(() => [] as string[]);
}

/**
 * The text of a native select's options, in DOM order. A placeholder gets '': an option with an empty value, a disabled or
 * hidden option, or one with no value attribute whose text reads like a prompt, such as "Select an option".
 */
async function readNativeOptionTexts(select: Locator): Promise<string[]> {
  return select
    .locator('option')
    .evaluateAll(
      (elements, pattern) => {
        const prompt = new RegExp(pattern.source, pattern.flags);
        return elements.map((element) => {
          const option = element as HTMLOptionElement;
          const text = option.textContent ?? '';
          const placeholder =
            option.value === '' ||
            option.disabled ||
            option.hidden ||
            getComputedStyle(option).display === 'none' ||
            (!option.hasAttribute('value') && prompt.test(text));
          return placeholder ? '' : text;
        });
      },
      { source: TEXT.selectPlaceholder.source, flags: TEXT.selectPlaceholder.flags },
    )
    .catch(() => [] as string[]);
}

async function tagOf(element: Locator): Promise<string> {
  return element.evaluate((node) => node.tagName.toLowerCase(), undefined, { timeout: PROBE_TIMEOUT_MS });
}

async function readDropdownEntries(root: Locator, dropdown: Locator): Promise<OptionEntry[]> {
  if ((await tagOf(dropdown).catch(() => '')) === 'select') return toEntries(await readNativeOptionTexts(dropdown));
  await dropdown.click({ timeout: PROBE_TIMEOUT_MS }).catch(() => {});
  const entries = toEntries(await readVisibleTexts(root.locator(SELECTORS.dropdownOption)));
  await dropdown.page().keyboard.press('Escape').catch(() => {});
  return entries;
}

async function readPlaceholder(box: Locator): Promise<string> {
  for (const attribute of TEXT.placeholderAttributes) {
    const value = await box.getAttribute(attribute, { timeout: PROBE_TIMEOUT_MS }).catch(() => null);
    if (value) return value;
  }
  return '';
}

function build(
  text: string,
  type: QuestionType,
  widget: Widget,
  botMessageCount: number,
  entries?: OptionEntry[],
  dateFormat?: string,
): DrawerRead {
  const options = entries?.map((entry) => entry.text);
  return {
    question: { key: questionKey(text, type, options), text, type, options, required: true, dateFormat },
    widget,
    botMessageCount,
    optionDomIndexes: entries?.map((entry) => entry.domIndex) ?? [],
  };
}

export async function readCurrentQuestion(page: Page): Promise<DrawerRead | undefined> {
  const root = drawer(page);
  if (!(await visible(root))) return undefined;
  // One snapshot gives the count and the last message together, so a message that arrives mid-read cannot split them.
  const messages = await root.locator(SELECTORS.botMessage).allInnerTexts().catch(() => [] as string[]);
  const botMessageCount = messages.length;
  const text = cleanText(messages[botMessageCount - 1] ?? '');
  if (!text) return undefined;

  const radios = toEntries(await readVisibleTexts(root.locator(SELECTORS.radioOption)));
  if (radios.length) return build(text, 'single', 'radio', botMessageCount, radios);

  const checkboxes = toEntries(await readVisibleTexts(root.locator(SELECTORS.checkboxOption)));
  if (checkboxes.length) return build(text, 'multi', 'checkbox', botMessageCount, checkboxes);

  const dropdown = firstVisible(root.locator(SELECTORS.dropdown));
  if (await visible(dropdown)) {
    const entries = await readDropdownEntries(root, dropdown);
    if (entries.length) return build(text, 'select', 'select', botMessageCount, entries);
  }

  if (await visible(firstVisible(root.locator(SELECTORS.datePicker)))) {
    return build(text, 'date', 'date', botMessageCount, undefined, BEHAVIOUR.dateFormat);
  }

  const box = firstVisible(root.locator(SELECTORS.textInput));
  if (await visible(box)) {
    const hint = `${text} ${await readPlaceholder(box)}`;
    return build(text, TEXT.numberHint.test(hint) ? 'number' : 'text', 'text', botMessageCount);
  }

  return undefined;
}

/** Maps the answer's option indexes onto DOM positions. Throws, before anything is clicked, when one is missing or out of range. */
function domIndexesFor(read: DrawerRead, answer: Answer): number[] {
  const indexes = answer.optionIndexes;
  if (!indexes?.length) throw new Error(`the answer has no option index for a ${read.question.type} question`);
  return indexes.map((index) => {
    const domIndex = read.optionDomIndexes[index];
    if (domIndex === undefined) throw new Error(`option index ${index} is out of range for ${read.optionDomIndexes.length} options`);
    return domIndex;
  });
}

/**
 * Re-expresses an answer's option indexes against a new option order, matching options by normalized text as question keys
 * do. An answer whose options did not move is returned as it is. An option that is gone maps to -1, which `fillAnswer`
 * rejects as out of range.
 */
export function remapOptionIndexes(answer: Answer, from: readonly string[] | undefined, to: readonly string[] | undefined): Answer {
  if (!answer.optionIndexes || !from || !to) return answer;
  const before = from.map(normalizeText);
  const after = to.map(normalizeText);
  if (before.length === after.length && before.every((text, position) => text === after[position])) return answer;
  const optionIndexes = answer.optionIndexes.map((index) => (before[index] === undefined ? -1 : after.indexOf(before[index])));
  return { ...answer, optionIndexes };
}

/**
 * Clicks an option label unless its input is already checked, so filling the same answer twice leaves it chosen. The input
 * is the label's own control (a nested input, or a sibling named by its `for`), else a nested input; with neither, the
 * label is clicked.
 */
async function chooseOption(page: Page, label: Locator): Promise<void> {
  const checked = await label
    .evaluate(
      (element) => {
        const control = (element as HTMLLabelElement).control ?? element.querySelector('input');
        return control instanceof HTMLInputElement ? control.checked : null;
      },
      undefined,
      { timeout: PROBE_TIMEOUT_MS },
    )
    .catch(() => null);
  if (checked) return;
  await pause(SMALL_PAUSE);
  await label.click();
  await page.waitForTimeout(OPTION_CLICK_PAUSE_MS);
}

export async function fillAnswer(page: Page, read: DrawerRead, answer: Answer): Promise<void> {
  // A person looks at a question before answering it, so every fill starts with a short pause.
  await pause(SMALL_PAUSE);
  const root = drawer(page);
  switch (read.widget) {
    case 'radio':
    case 'checkbox': {
      const labels = root.locator(read.widget === 'radio' ? SELECTORS.radioOption : SELECTORS.checkboxOption);
      for (const domIndex of domIndexesFor(read, answer)) await chooseOption(page, labels.nth(domIndex));
      return;
    }
    case 'select': {
      const [domIndex] = domIndexesFor(read, answer);
      const dropdown = firstVisible(root.locator(SELECTORS.dropdown));
      if ((await tagOf(dropdown)) === 'select') {
        await dropdown.selectOption({ index: domIndex });
      } else {
        await dropdown.click();
        await root.locator(SELECTORS.dropdownOption).nth(domIndex).click();
      }
      return;
    }
    case 'date':
    case 'text': {
      if (answer.text === undefined) throw new Error(`the answer has no text for a ${read.question.type} question`);
      const input = firstVisible(root.locator(read.widget === 'date' ? SELECTORS.datePicker : SELECTORS.textInput));
      await input.click();
      await input.fill('');
      // Enter would send the message and Tab would leave the box, so line breaks and tabs become spaces.
      const typed = answer.text.replace(/[\r\n\t]+/g, ' ');
      const delay = typingDelayMs();
      // The timeout grows with the text, because the per-character delays count against it.
      await input.pressSequentially(typed, { delay, timeout: TYPING_BASE_TIMEOUT_MS + typed.length * TYPING_PACE.maxMs });
      return;
    }
  }
}

/** How long to give the footer's send control to lose its `disabled` class after an option is ticked. */
const SEND_ENABLE_TIMEOUT_MS = 2000;

export async function submitAnswer(page: Page): Promise<void> {
  const root = drawer(page);
  const save = firstVisible(root.locator(SELECTORS.saveButton));
  if (await visible(save)) {
    await save.click();
    return;
  }
  // A checkbox group leaves the send control disabled until a box is ticked; the class goes a moment after the click.
  await root
    .locator(SELECTORS.sendDisabled)
    .first()
    .waitFor({ state: 'detached', timeout: SEND_ENABLE_TIMEOUT_MS })
    .catch(() => {});
  const send = firstVisible(root.locator(SELECTORS.sendButton));
  if (await visible(send)) {
    await send.click();
    return;
  }
  await page.keyboard.press('Enter');
}

/** Any visible match counts, not just the first: a blank or hidden first option label must not hide the rest. */
async function hasVisibleWidget(root: Locator): Promise<boolean> {
  for (const selector of [SELECTORS.radioOption, SELECTORS.checkboxOption, SELECTORS.dropdown, SELECTORS.datePicker, SELECTORS.textInput]) {
    if (await anyVisible(root.locator(selector))) return true;
  }
  return false;
}

export async function drawerState(page: Page): Promise<DrawerState> {
  if (await isApplySuccessVisible(page)) return 'success';
  // Naukri's error message means the application was not taken, whatever the drawer shows.
  if ((await readApplyError(page)) !== undefined) return 'refused';
  const root = drawer(page);
  if (!(await visible(root))) return 'closed';
  if (await hasVisibleWidget(root)) return 'question';
  return 'pending';
}

/** Runs the probe every `intervalMs` until it returns a value or the time is up. The probe always runs at least once. */
async function pollUntil<T>(
  page: Page,
  timeoutMs: number,
  probe: () => Promise<T | undefined>,
  intervalMs = POLL_INTERVAL_MS,
): Promise<T | undefined> {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const found = await probe();
    if (found !== undefined) return found;
    const remaining = deadline - Date.now();
    if (remaining <= 0) return undefined;
    await page.waitForTimeout(Math.min(intervalMs, remaining));
  }
}

/** Waits for the success marker, Naukri's error message, or a visible drawer, whether or not the drawer shows a question yet. */
async function waitForDrawer(page: Page, timeoutMs: number): Promise<'success' | 'refused' | 'visible' | 'closed'> {
  const state = await pollUntil(page, timeoutMs, async () => {
    const current = await drawerState(page);
    return current === 'closed' ? undefined : current;
  });
  if (state === undefined) return 'closed';
  return state === 'success' || state === 'refused' ? state : 'visible';
}

/** The end for an application Naukri refused, with the text of its error message. */
async function refusedEnd(page: Page, qa: QaPair[]): Promise<QuestionnaireResult> {
  // The message was showing a moment ago; it goes within seconds, so it may be gone by now.
  return { end: 'refused', qa, refusal: (await readApplyError(page)) ?? 'an error message that went before it could be read' };
}

type QuestionWait =
  | { kind: 'question'; read: DrawerRead }
  | { kind: 'success' }
  | { kind: 'refused' }
  | { kind: 'closed' }
  | { kind: 'timeout' };

/**
 * Widget kinds that live applications have proven: radio and text on 2026-10-30, checkbox on 2026-10-31 (three multi-select
 * questions of one application read, ticked, and sent). The drawer is saved to disk when another kind is met.
 */
const PROVEN_WIDGETS: ReadonlySet<Widget> = new Set<Widget>(['radio', 'text', 'checkbox']);

/**
 * Saves the drawer's HTML when its question uses a widget kind not yet proven live, so the real markup can be studied and
 * the selectors corrected. The file name carries the job id, the question's position, and the widget kind.
 */
async function captureUnprovenWidget(page: Page, read: DrawerRead, options: QuestionnaireOptions, position: number): Promise<void> {
  if (!options.captureDir || PROVEN_WIDGETS.has(read.widget)) return;
  try {
    const html = await drawer(page).evaluate((el) => el.outerHTML);
    await mkdir(options.captureDir, { recursive: true });
    const name = `${options.job.id.replace(/[^A-Za-z0-9_-]/g, '_')}-${position}-${read.widget}.html`;
    await writeFile(join(options.captureDir, name), html, 'utf8');
    options.log?.info(`naukri: saved the drawer of a ${read.widget} question to ${join(options.captureDir, name)} for inspection`);
  } catch (err) {
    options.log?.debug(`naukri: could not save the drawer (${describeFailure(err)})`);
  }
}

function describeRead(read: DrawerRead): string {
  const { type, text, options } = read.question;
  return `${type}: ${text}${options ? ` [${options.join(' | ')}]` : ''}`;
}

/**
 * Waits for a readable question. A closed drawer only counts as an outcome once an answer was submitted: before that, the
 * drawer may simply not be mounted yet. A widget that shows before its question can be read keeps the wait going. A read
 * is returned only when the read before it, STABLE_READ_GAP_MS earlier, gave the same question key, so a drawer caught
 * between two states (options still being drawn, say) is not answered. Every read goes to the debug log.
 */
async function waitForQuestion(page: Page, timeoutMs: number, closedEnds: boolean, log?: Logger): Promise<QuestionWait> {
  let previous: DrawerRead | undefined;
  const found = await pollUntil<QuestionWait>(
    page,
    timeoutMs,
    async () => {
      const state = await drawerState(page);
      if (state === 'success') return { kind: 'success' };
      if (state === 'refused') return { kind: 'refused' };
      if (state === 'closed' && closedEnds) return { kind: 'closed' };
      // Anything but a read (a closed or pending drawer, or a question that cannot be read yet) breaks the run of reads.
      const read = state === 'question' ? await readCurrentQuestion(page) : undefined;
      if (read) log?.debug(`naukri: read ${describeRead(read)}`);
      const agreed = read !== undefined && previous?.question.key === read.question.key;
      previous = read;
      return agreed ? { kind: 'question', read } : undefined;
    },
    STABLE_READ_GAP_MS,
  );
  return found ?? { kind: 'timeout' };
}

type WidgetElement = ElementHandle;

/**
 * The elements a read was taken from: the option labels it read for a radio or checkbox group, otherwise the control
 * itself. Taken before a submit, they show afterwards whether the drawer has moved on from the question.
 */
async function widgetElements(page: Page, read: DrawerRead): Promise<WidgetElement[]> {
  const root = drawer(page);
  if (read.widget === 'radio' || read.widget === 'checkbox') {
    const labels = await root
      .locator(read.widget === 'radio' ? SELECTORS.radioOption : SELECTORS.checkboxOption)
      .elementHandles()
      .catch(() => [] as WidgetElement[]);
    const answeredLabels = new Set(read.optionDomIndexes.map((index) => labels[index]).filter((label) => label !== undefined));
    for (const label of labels) if (!answeredLabels.has(label)) await label.dispose().catch(() => {});
    return [...answeredLabels];
  }
  const selector = read.widget === 'select' ? SELECTORS.dropdown : read.widget === 'date' ? SELECTORS.datePicker : SELECTORS.textInput;
  return firstVisible(root.locator(selector))
    .elementHandles()
    .catch(() => [] as WidgetElement[]);
}

/**
 * True once the answered widget is gone: each of its elements detached or hidden. A text box or date input also counts as
 * gone once it is empty, since a chat drawer may clear its input and reuse it for the next question.
 */
async function widgetGone(widget: Widget, elements: WidgetElement[]): Promise<boolean> {
  for (const element of elements) {
    if (!(await element.isVisible().catch(() => false))) continue;
    if (widget !== 'text' && widget !== 'date') return false;
    const content = await element
      .evaluate((node) => (node instanceof HTMLInputElement || node instanceof HTMLTextAreaElement ? node.value : (node as HTMLElement).innerText))
      .catch(() => '');
    if (content.trim() !== '') return false;
  }
  return true;
}

/** Waits up to `timeoutMs` for the answered widget to go. Returns false when it is still showing. */
async function waitForWidgetToGo(page: Page, widget: Widget, elements: WidgetElement[], timeoutMs: number): Promise<boolean> {
  const gone = await pollUntil(page, timeoutMs, async () => ((await widgetGone(widget, elements)) ? true : undefined), WIDGET_POLL_MS);
  return gone === true;
}

async function countBotMessages(root: Locator): Promise<number> {
  return root.locator(SELECTORS.botMessage).count().catch(() => 0);
}

/** After a submit: resolves when the success marker or Naukri's error message shows, the drawer closes, or a new bot message arrives. */
async function waitForProgress(
  page: Page,
  previousCount: number,
  timeoutMs: number,
): Promise<'success' | 'refused' | 'closed' | 'advanced' | 'timeout'> {
  const progress = await pollUntil(page, timeoutMs, async () => {
    if (await isApplySuccessVisible(page)) return 'success' as const;
    if ((await readApplyError(page)) !== undefined) return 'refused' as const;
    const root = drawer(page);
    if (!(await visible(root))) return 'closed' as const;
    return (await countBotMessages(root)) > previousCount ? ('advanced' as const) : undefined;
  });
  return progress ?? 'timeout';
}

/** Marks the latest answer as rejected: the drawer would not take it, so it must not be reused from the cache. */
function withLastRejected(qa: QaPair[]): QaPair[] {
  const lastPair = qa.at(-1);
  if (lastPair) qa[qa.length - 1] = { ...lastPair, rejected: true };
  return qa;
}

interface AnsweredQuestion {
  key: string;
  /** The options of the read that was answered, in the order the answer's option indexes refer to. */
  options: string[] | undefined;
  answer: Answer;
  retried: boolean;
}

export async function runQuestionnaire(page: Page, options: QuestionnaireOptions): Promise<QuestionnaireResult> {
  const timeoutMs = options.stepTimeoutMs ?? 15000;
  const graceMs = Math.min(timeoutMs, BEHAVIOUR.drawerCloseGraceMs);
  const detachMs = Math.min(timeoutMs, BEHAVIOUR.widgetDetachMs);
  const qa: QaPair[] = [];

  // The drawer can mount after the Apply click returns, so before the first question a missing drawer is not an outcome.
  const mounted = await waitForDrawer(page, timeoutMs);
  if (mounted === 'success') return { end: 'success', qa };
  if (mounted === 'refused') return refusedEnd(page, qa);
  if (mounted === 'closed') return { end: 'timeout', qa };

  let submitted = false;
  let last: AnsweredQuestion | undefined;

  for (let step = 0; step < MAX_STEPS_PER_JOB; step += 1) {
    const next = await waitForQuestion(page, timeoutMs, submitted, options.log);
    if (next.kind === 'success') return { end: 'success', qa };
    if (next.kind === 'refused') return refusedEnd(page, qa);
    if (next.kind === 'timeout') return { end: 'timeout', qa };
    if (next.kind === 'closed') {
      // The drawer may be between questions: give it a moment to show the success marker or come back with the next one.
      const settled = await waitForDrawer(page, graceMs);
      if (settled === 'success') return { end: 'success', qa };
      if (settled === 'refused') return refusedEnd(page, qa);
      if (settled === 'closed') return { end: 'drawer_closed', qa };
      continue;
    }

    const { read } = next;
    let answer: Answer;
    if (last !== undefined && last.key === read.question.key) {
      // The drawer shows the question we just answered: retry the same answer once, without asking the answerer again.
      if (last.retried) {
        options.log?.warn('naukri: the drawer still shows the same question after the retry');
        // The answer being retried is always the latest one recorded.
        return { end: 'fill_not_accepted', qa: withLastRejected(qa) };
      }
      options.log?.warn('naukri: the drawer shows the same question again, retrying the fill once');
      last.retried = true;
      // The key ignores option order, so the drawer may have reshuffled the options: follow the chosen ones by their text.
      answer = remapOptionIndexes(last.answer, last.options, read.question.options);
    } else {
      if (qa.length >= MAX_QUESTIONS_PER_JOB) {
        options.log?.warn(`naukri: stopping after ${MAX_QUESTIONS_PER_JOB} answered questions`);
        return { end: 'timeout', qa };
      }
      options.log?.debug(`naukri: question (${read.question.type}): ${read.question.text}`);
      await captureUnprovenWidget(page, read, options, qa.length + 1);
      const result = await options.answer(read.question, { job: options.job });
      if (result.kind === 'skip_job') return { end: 'skip_job', qa };
      if (result.kind === 'stop_run') return { end: 'stop_run', qa };
      if (result.kind === 'unanswered') return { end: 'unanswered', qa, unanswered: read.question };
      answer = result.answer;
      qa.push({ question: read.question, answer });
      last = { key: read.question.key, options: read.question.options, answer, retried: false };
    }

    try {
      await fillAnswer(page, read, answer);
    } catch (err) {
      options.log?.warn(`naukri: could not fill the answer: ${describeFailure(err)}`);
      return { end: 'fill_not_accepted', qa: withLastRejected(qa) };
    }
    if (options.dryRun) return { end: 'dry_run', qa };

    // Taken before the submit: once these elements go, the drawer has moved on from the question just answered.
    const answered = await widgetElements(page, read);
    try {
      await options.pace?.();
      await submitAnswer(page);
      submitted = true;
      // Whatever the drawer did, the next step re-reads it: a new question, the same one again, a closed drawer, or success.
      const progress = await waitForProgress(page, read.botMessageCount, timeoutMs);
      options.log?.debug(`naukri: after the submit the drawer reported ${progress}`);
      if (progress === 'refused') return await refusedEnd(page, qa);
      // The next bot message can arrive while the answered widget is still on screen, and a read taken then would pair the
      // new question with the old options. So the next read waits, within limits, for that widget to go.
      if (progress !== 'success' && progress !== 'closed' && !(await waitForWidgetToGo(page, read.widget, answered, detachMs))) {
        options.log?.debug('naukri: the answered widget is still showing, reading the drawer anyway');
      }
    } finally {
      for (const element of answered) await element.dispose().catch(() => {});
    }
  }
  return { end: 'timeout', qa };
}
