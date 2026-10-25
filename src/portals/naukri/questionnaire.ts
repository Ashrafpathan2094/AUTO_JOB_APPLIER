import type { Locator, Page } from 'playwright';
import type { Logger } from '../../core/logger';
import { questionKey } from '../../core/question-key';
import { stripTerminalControls } from '../../core/terminal-text';
import type { Answer, JobRef, Question, QuestionAnswerer, QuestionType } from '../../core/types';
import type { QaPair } from '../portal';
import { isApplySuccessVisible } from './page-state';
import { BEHAVIOUR, SELECTORS } from './selectors';

export type Widget = 'radio' | 'checkbox' | 'select' | 'date' | 'text';

export interface DrawerRead {
  question: Question;
  widget: Widget;
  botMessageCount: number;
}

export type DrawerState = 'success' | 'closed' | 'question' | 'pending';

export type QuestionnaireEnd =
  | 'success'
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
}

export interface QuestionnaireOptions {
  answer: QuestionAnswerer;
  job: JobRef;
  dryRun: boolean;
  stepTimeoutMs?: number;
  log?: Logger;
}

const MAX_QUESTIONS_PER_JOB = 25;
const POLL_INTERVAL_MS = 400;
const NUMBER_HINT = /\b(years?|yrs|ctc|salary|lakhs?|lpa|amount|how many|number|digits?)\b/i;

function drawer(page: Page): Locator {
  return page.locator(SELECTORS.drawer).first();
}

async function visible(locator: Locator): Promise<boolean> {
  return locator.isVisible().catch(() => false);
}

async function cleanTexts(locator: Locator): Promise<string[]> {
  const texts = await locator.allInnerTexts().catch(() => [] as string[]);
  return texts.map((t) => stripTerminalControls(t).replace(/\s+/g, ' ').trim()).filter(Boolean);
}

async function readDropdownOptions(root: Locator, select: Locator): Promise<string[]> {
  const tag = await select.evaluate((el) => el.tagName.toLowerCase()).catch(() => '');
  if (tag === 'select') {
    const options = await cleanTexts(select.locator('option'));
    return options.filter((o) => !/^select/i.test(o));
  }
  await select.click().catch(() => {});
  const options = await cleanTexts(root.locator(SELECTORS.dropdownOption));
  await select.page().keyboard.press('Escape').catch(() => {});
  return options;
}

function build(text: string, type: QuestionType, widget: Widget, botMessageCount: number, options?: string[], dateFormat?: string): DrawerRead {
  return {
    question: { key: questionKey(text, type, options), text, type, options, required: true, dateFormat },
    widget,
    botMessageCount,
  };
}

export async function readCurrentQuestion(page: Page): Promise<DrawerRead | undefined> {
  const root = drawer(page);
  if (!(await visible(root))) return undefined;
  const messages = root.locator(SELECTORS.botMessage);
  const count = await messages.count();
  if (count === 0) return undefined;
  const text = stripTerminalControls(await messages.nth(count - 1).innerText().catch(() => '')).replace(/\s+/g, ' ').trim();
  if (!text) return undefined;

  const radios = await cleanTexts(root.locator(SELECTORS.radioOption));
  if (radios.length) return build(text, 'single', 'radio', count, radios);

  const checkboxes = await cleanTexts(root.locator(SELECTORS.checkboxOption));
  if (checkboxes.length) return build(text, 'multi', 'checkbox', count, checkboxes);

  const select = root.locator(SELECTORS.dropdown).first();
  if (await visible(select)) {
    const options = await readDropdownOptions(root, select);
    if (options.length) return build(text, 'select', 'select', count, options);
  }

  if (await visible(root.locator(SELECTORS.datePicker).first())) {
    return build(text, 'date', 'date', count, undefined, BEHAVIOUR.dateFormat);
  }

  if (await visible(root.locator(SELECTORS.textInput).first())) {
    return build(text, NUMBER_HINT.test(text) ? 'number' : 'text', 'text', count);
  }

  return undefined;
}

export async function fillAnswer(page: Page, read: DrawerRead, answer: Answer): Promise<void> {
  const root = drawer(page);
  switch (read.widget) {
    case 'radio':
    case 'checkbox': {
      const options = root.locator(read.widget === 'radio' ? SELECTORS.radioOption : SELECTORS.checkboxOption);
      for (const index of answer.optionIndexes ?? []) {
        await options.nth(index).click();
        await page.waitForTimeout(150);
      }
      return;
    }
    case 'select': {
      const select = root.locator(SELECTORS.dropdown).first();
      const index = answer.optionIndexes?.[0] ?? 0;
      const tag = await select.evaluate((el) => el.tagName.toLowerCase()).catch(() => '');
      if (tag === 'select') {
        const values = await select.locator('option').allInnerTexts();
        const offset = values.findIndex((v) => !/^select/i.test(v.trim()));
        await select.selectOption({ index: index + Math.max(0, offset) });
      } else {
        await select.click();
        await root.locator(SELECTORS.dropdownOption).nth(index).click();
      }
      return;
    }
    case 'date':
    case 'text': {
      const input = root.locator(read.widget === 'date' ? SELECTORS.datePicker : SELECTORS.textInput).first();
      await input.click();
      await input.fill('');
      await input.pressSequentially(answer.text ?? '', { delay: 15 });
      return;
    }
  }
}

export async function submitAnswer(page: Page): Promise<void> {
  const root = drawer(page);
  const save = root.locator(SELECTORS.saveButton).first();
  if (await visible(save)) {
    await save.click();
    return;
  }
  const send = root.locator(SELECTORS.sendButton).first();
  if (await visible(send)) {
    await send.click();
    return;
  }
  await page.keyboard.press('Enter');
}

async function hasVisibleWidget(root: Locator): Promise<boolean> {
  for (const selector of [SELECTORS.radioOption, SELECTORS.checkboxOption, SELECTORS.dropdown, SELECTORS.datePicker, SELECTORS.textInput]) {
    if (await visible(root.locator(selector).first())) return true;
  }
  return false;
}

export async function drawerState(page: Page): Promise<DrawerState> {
  if (await isApplySuccessVisible(page)) return 'success';
  const root = drawer(page);
  if (!(await visible(root))) return 'closed';
  if (await hasVisibleWidget(root)) return 'question';
  return 'pending';
}

async function waitForState(page: Page, timeoutMs: number, accept: (state: DrawerState) => boolean): Promise<DrawerState | 'timeout'> {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const state = await drawerState(page);
    if (accept(state)) return state;
    if (Date.now() >= deadline) return 'timeout';
    await page.waitForTimeout(POLL_INTERVAL_MS);
  }
}

/** After a submit: resolves when the drawer advanced, closed, or succeeded. */
async function waitForProgress(page: Page, previousCount: number, timeoutMs: number): Promise<'advanced' | 'closed' | 'success' | 'timeout'> {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    if (await isApplySuccessVisible(page)) return 'success';
    const root = drawer(page);
    if (!(await visible(root))) return 'closed';
    const count = await root.locator(SELECTORS.botMessage).count();
    if (count > previousCount) return 'advanced';
    if (Date.now() >= deadline) return 'timeout';
    await page.waitForTimeout(POLL_INTERVAL_MS);
  }
}

async function confirmClosed(page: Page, qa: QaPair[], timeoutMs: number): Promise<QuestionnaireResult> {
  const state = await waitForState(page, timeoutMs, (s) => s === 'success' || s === 'question');
  if (state === 'success') return { end: 'success', qa };
  if (state === 'question') return { end: 'timeout', qa };
  return { end: 'drawer_closed', qa };
}

export async function runQuestionnaire(page: Page, options: QuestionnaireOptions): Promise<QuestionnaireResult> {
  const timeoutMs = options.stepTimeoutMs ?? 15000;
  const qa: QaPair[] = [];

  for (let step = 0; step < MAX_QUESTIONS_PER_JOB; step += 1) {
    const state = await waitForState(page, timeoutMs, (s) => s !== 'pending');
    if (state === 'success') return { end: 'success', qa };
    if (state === 'closed') return confirmClosed(page, qa, Math.min(timeoutMs, 3000));
    if (state === 'timeout') return { end: 'timeout', qa };

    const read = await readCurrentQuestion(page);
    if (!read) return { end: 'timeout', qa };
    options.log?.debug(`naukri: question (${read.question.type}): ${read.question.text}`);

    const result = await options.answer(read.question, { job: options.job });
    if (result.kind === 'skip_job') return { end: 'skip_job', qa };
    if (result.kind === 'stop_run') return { end: 'stop_run', qa };
    if (result.kind === 'unanswered') return { end: 'unanswered', qa };

    qa.push({ question: read.question, answer: result.answer });
    await fillAnswer(page, read, result.answer);
    if (options.dryRun) return { end: 'dry_run', qa };

    await submitAnswer(page);
    let progress = await waitForProgress(page, read.botMessageCount, timeoutMs);
    if (progress === 'timeout') {
      options.log?.warn('naukri: the drawer did not accept the answer, retrying the fill once');
      await fillAnswer(page, read, result.answer);
      await submitAnswer(page);
      progress = await waitForProgress(page, read.botMessageCount, timeoutMs);
      if (progress === 'timeout') return { end: 'fill_not_accepted', qa };
    }
    if (progress === 'success') return { end: 'success', qa };
    if (progress === 'closed') return confirmClosed(page, qa, Math.min(timeoutMs, 3000));
  }
  return { end: 'timeout', qa };
}
