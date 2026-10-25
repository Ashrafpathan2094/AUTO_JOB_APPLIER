import { describe, expect, it } from 'vitest';
import type { Question, QuestionAnswerer } from '../../../../src/core/types';
import {
  drawerState,
  fillAnswer,
  readCurrentQuestion,
  runQuestionnaire,
} from '../../../../src/portals/naukri/questionnaire';
import { SELECTORS } from '../../../../src/portals/naukri/selectors';
import { hasFixture, loadFixture, useBrowser } from '../../../helpers/browser';

const getPage = useBrowser();
const job = { portal: 'naukri' as const, id: '1', title: 'Dev', company: 'Co', url: 'https://x' };

describe('readCurrentQuestion', () => {
  it('returns undefined when there is no drawer', async () => {
    await getPage().setContent('<html><body></body></html>');
    expect(await readCurrentQuestion(getPage())).toBeUndefined();
  });

  it('strips terminal controls from the question text and the options', async () => {
    await getPage().setContent(
      '<html><body><div class="chatbot_Drawer"><div class="botMsg">Notice\u001b[2J period?</div>' +
        '<div class="radio-btn-container"><label>30\u001b[31m days</label><label>Immediate</label></div></div></body></html>',
    );
    const read = await readCurrentQuestion(getPage());
    expect(read?.question.text).toBe('Notice period?');
    expect(read?.question.text).not.toContain('\u001b');
    expect(read?.question.options).toEqual(['30 days', 'Immediate']);
    for (const option of read?.question.options ?? []) expect(option).not.toContain('\u001b');
  });

  it.skipIf(!hasFixture('drawer-single.html'))('reads a radio question as single', async () => {
    await loadFixture(getPage(), 'drawer-single.html');
    const read = await readCurrentQuestion(getPage());
    expect(read?.widget).toBe('radio');
    expect(read?.question.type).toBe('single');
    expect(read?.question.text).toMatch(/\S/);
    expect(read?.question.options?.length).toBeGreaterThan(1);
    expect(read?.question.key).toMatch(/^[0-9a-f]{40}$/);
    expect(read?.botMessageCount).toBeGreaterThan(0);
  });

  it.skipIf(!hasFixture('drawer-multi.html'))('reads a checkbox question as multi', async () => {
    await loadFixture(getPage(), 'drawer-multi.html');
    const read = await readCurrentQuestion(getPage());
    expect(read?.widget).toBe('checkbox');
    expect(read?.question.type).toBe('multi');
    expect(read?.question.options?.length).toBeGreaterThan(1);
  });

  it.skipIf(!hasFixture('drawer-text.html'))('reads a contenteditable question as text or number', async () => {
    await loadFixture(getPage(), 'drawer-text.html');
    const read = await readCurrentQuestion(getPage());
    expect(read?.widget).toBe('text');
    expect(['text', 'number']).toContain(read?.question.type);
    expect(read?.question.options).toBeUndefined();
  });

  it.skipIf(!hasFixture('drawer-select.html'))('reads a dropdown question as select', async () => {
    await loadFixture(getPage(), 'drawer-select.html');
    const read = await readCurrentQuestion(getPage());
    expect(read?.widget).toBe('select');
    expect(read?.question.options?.length).toBeGreaterThan(1);
  });

  it.skipIf(!hasFixture('drawer-date.html'))('reads a date question with the configured format', async () => {
    await loadFixture(getPage(), 'drawer-date.html');
    const read = await readCurrentQuestion(getPage());
    expect(read?.widget).toBe('date');
    expect(read?.question.dateFormat).toMatch(/[DMY]/);
  });
});

describe('fillAnswer', () => {
  it.skipIf(!hasFixture('drawer-single.html'))('selects the chosen radio option', async () => {
    const page = getPage();
    await loadFixture(page, 'drawer-single.html');
    const read = (await readCurrentQuestion(page))!;
    await fillAnswer(page, read, { optionIndexes: [1], source: 'rule' });
    const inputs = page.locator(SELECTORS.drawer).first().locator('input[type="radio"]');
    if ((await inputs.count()) > 1) expect(await inputs.nth(1).isChecked()).toBe(true);
  });

  it.skipIf(!hasFixture('drawer-text.html'))('types into the text box', async () => {
    const page = getPage();
    await loadFixture(page, 'drawer-text.html');
    const read = (await readCurrentQuestion(page))!;
    await fillAnswer(page, read, { text: '30 days', source: 'rule' });
    const box = page.locator(SELECTORS.drawer).first().locator(SELECTORS.textInput).first();
    expect((await box.innerText()).trim()).toBe('30 days');
  });
});

describe('drawerState', () => {
  it('is closed without a drawer', async () => {
    await getPage().setContent('<html><body></body></html>');
    expect(await drawerState(getPage())).toBe('closed');
  });

  it.skipIf(!hasFixture('drawer-single.html'))('is question when a widget is visible', async () => {
    await loadFixture(getPage(), 'drawer-single.html');
    expect(await drawerState(getPage())).toBe('question');
  });

  it.skipIf(!hasFixture('apply-success.html'))('is success on the success page', async () => {
    await loadFixture(getPage(), 'apply-success.html');
    expect(await drawerState(getPage())).toBe('success');
  });
});

describe('runQuestionnaire', () => {
  it.skipIf(!hasFixture('drawer-single.html'))('in dry run, answers the first question without submitting', async () => {
    const page = getPage();
    await loadFixture(page, 'drawer-single.html');
    const asked: Question[] = [];
    const answer: QuestionAnswerer = async (q) => {
      asked.push(q);
      return { kind: 'answer', answer: { optionIndexes: [0], source: 'rule' } };
    };
    const result = await runQuestionnaire(page, { answer, job, dryRun: true, stepTimeoutMs: 2000 });
    expect(result.end).toBe('dry_run');
    expect(asked).toHaveLength(1);
    expect(result.qa).toHaveLength(1);
  });

  it.skipIf(!hasFixture('drawer-single.html'))('ends with skip_job and stop_run from the answerer', async () => {
    const page = getPage();
    await loadFixture(page, 'drawer-single.html');
    expect((await runQuestionnaire(page, { answer: async () => ({ kind: 'skip_job' }), job, dryRun: false, stepTimeoutMs: 2000 })).end).toBe('skip_job');
    await loadFixture(page, 'drawer-single.html');
    expect((await runQuestionnaire(page, { answer: async () => ({ kind: 'stop_run' }), job, dryRun: false, stepTimeoutMs: 2000 })).end).toBe('stop_run');
  });

  it.skipIf(!hasFixture('drawer-single.html'))('ends with unanswered when no tier answers', async () => {
    const page = getPage();
    await loadFixture(page, 'drawer-single.html');
    const result = await runQuestionnaire(page, { answer: async () => ({ kind: 'unanswered' }), job, dryRun: false, stepTimeoutMs: 2000 });
    expect(result.end).toBe('unanswered');
  });

  it.skipIf(!hasFixture('drawer-single.html'))('reports fill_not_accepted when the drawer never advances', async () => {
    const page = getPage();
    await loadFixture(page, 'drawer-single.html');
    const answer: QuestionAnswerer = async () => ({ kind: 'answer', answer: { optionIndexes: [0], source: 'rule' } });
    const result = await runQuestionnaire(page, { answer, job, dryRun: false, stepTimeoutMs: 1000 });
    expect(result.end).toBe('fill_not_accepted');
    expect(result.qa).toHaveLength(1);
  });

  it('times out when nothing appears', async () => {
    const page = getPage();
    await page.setContent('<html><body><div class="chatbot_Drawer">loading</div></body></html>');
    const result = await runQuestionnaire(page, { answer: async () => ({ kind: 'unanswered' }), job, dryRun: false, stepTimeoutMs: 800 });
    expect(['timeout', 'drawer_closed']).toContain(result.end);
  });
});
