import { describe, expect, it } from 'vitest';
import type { Logger } from '../../../../src/core/logger';
import type { Answer, AnswerResult, Question, QuestionAnswerer } from '../../../../src/core/types';
import {
  drawerState,
  fillAnswer,
  readCurrentQuestion,
  remapOptionIndexes,
  runQuestionnaire,
  submitAnswer,
} from '../../../../src/portals/naukri/questionnaire';
import { BEHAVIOUR, SELECTORS } from '../../../../src/portals/naukri/selectors';
import { hasFixture, loadFixture, useBrowser } from '../../../helpers/browser';

const getPage = useBrowser();
const job = { portal: 'naukri' as const, id: '1', title: 'Dev', company: 'Co', url: 'https://x' };

// The synthetic drawers in this file follow the current selector hypotheses in selectors.ts: chatbot_Drawer, botMsg,
// radio-btn-container, checkbox-btn-container, sendMsg, a native select, input[type="date"], div.textArea, and the
// apply-message success marker. They are not captured Naukri markup. When selectors.ts changes, change this markup with it.
const SEND = '<div class="sendMsg">Send</div>';
const TEXT_BOX = '<div class="textArea" contenteditable="true" style="min-height:24px"></div>';

/** A drawer with one bot message and the given widget markup directly inside it. */
function drawer(question: string, widget: string): string {
  return `<div class="chatbot_Drawer"><div class="botMsg">${question}</div>${widget}</div>`;
}

/**
 * A radio or checkbox group. Each input's value is its DOM position, so a test can tell which option was chosen. An empty
 * string gives a label with an input but no text; null gives an empty label with no box at all.
 */
function group(kind: 'radio' | 'checkbox', labels: Array<string | null>): string {
  const items = labels.map((text, position) =>
    text === null ? '<label></label>' : `<label><input type="${kind}" name="g" value="${position}">${text}</label>`,
  );
  return `<div class="${kind}-btn-container">${items.join('')}</div>`;
}

async function load(html: string, script = ''): Promise<void> {
  const body = script ? `${html}<script>${script}</script>` : html;
  await getPage().setContent(`<html><body>${body}</body></html>`);
}

// Page script snippets. They run in the test page, not in the code under test.
const SHOW_SUCCESS =
  "{ const marker = document.createElement('div'); marker.className = 'apply-message'; " +
  "marker.textContent = 'You have successfully applied'; document.body.appendChild(marker); }";

function addMessage(text: string): string {
  return (
    "{ const message = document.createElement('div'); message.className = 'botMsg'; " +
    `message.textContent = ${JSON.stringify(text)}; document.querySelector('.chatbot_Drawer').appendChild(message); }`
  );
}

/** Runs `body` on every click of a Send button; `window.sends` counts the clicks. Delegated, so a re-inserted drawer works. */
function onSend(body: string): string {
  return (
    "window.sends = 0; document.addEventListener('click', (event) => { " +
    `if (!event.target.closest('.sendMsg')) return; window.sends += 1; ${body} });`
  );
}

/** Page script: records the text of the checked radio option (null when none is checked) in window.submitted. */
const RECORD_PICKED =
  "{ const picked = document.querySelector('input:checked'); " +
  'window.submitted.push(picked ? picked.parentElement.textContent.trim() : null); }';

/** Page script: renders the radio options again in reverse order and unchecked, as a site that rebuilds its list would. */
const REVERSE_OPTIONS =
  "{ const container = document.querySelector('.radio-btn-container'); " +
  "const texts = Array.from(container.querySelectorAll('label')).map((label) => label.textContent.trim()).reverse(); " +
  `container.innerHTML = texts.map((text, i) => '<label><input type="radio" name="g" value="' + i + '">' + text + '</label>').join(''); }`;

/** Page script: after `delayMs`, renders the radio group again, as new elements, with the given labels and nothing checked. */
function replaceOptionsLater(labels: string[], delayMs: number): string {
  const items = labels.map((text, i) => `<label><input type="radio" name="h" value="${i}">${text}</label>`).join('');
  const html = JSON.stringify(`<div class="radio-btn-container">${items}</div>`);
  return `setTimeout(() => { document.querySelector('.radio-btn-container').outerHTML = ${html}; }, ${delayMs});`;
}

/** A checkbox group whose labels point at sibling inputs through `for`, rather than wrapping them. Input values are positions. */
function labelForGroup(labels: string[]): string {
  const items = labels.map((text, i) => `<input type="checkbox" id="c${i}" value="${i}"><label for="c${i}">${text}</label>`);
  return `<div class="checkbox-btn-container">${items.join('')}</div>`;
}

/** Reads a value the page script stored on window. */
async function pageValue<T>(name: string): Promise<T> {
  const value = await getPage().evaluate((key) => (window as unknown as Record<string, unknown>)[key], name);
  return value as T;
}

const checkedValues = (): Promise<string[]> =>
  getPage().evaluate(() => Array.from(document.querySelectorAll('input:checked')).map((el) => (el as HTMLInputElement).value));

const rule = (answer: Omit<Answer, 'source'>): AnswerResult => ({ kind: 'answer', answer: { ...answer, source: 'rule' } });

function recorder(reply: (question: Question) => AnswerResult): { asked: Question[]; answer: QuestionAnswerer } {
  const asked: Question[] = [];
  return {
    asked,
    answer: async (question) => {
      asked.push(question);
      return reply(question);
    },
  };
}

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
    expect(read?.optionDomIndexes).toEqual([0, 1]);
    for (const option of read?.question.options ?? []) expect(option).not.toContain('\u001b');
  });

  describe('widget mapping on synthetic drawers', () => {
    it('maps a radio group to a single question', async () => {
      await load(drawer('Pick one?', group('radio', ['A', 'B'])));
      const read = await readCurrentQuestion(getPage());
      expect(read).toMatchObject({ widget: 'radio', question: { type: 'single', options: ['A', 'B'] }, optionDomIndexes: [0, 1] });
    });

    it('maps a checkbox group to a multi question', async () => {
      await load(drawer('Pick any?', group('checkbox', ['A', 'B', 'C'])));
      const read = await readCurrentQuestion(getPage());
      expect(read).toMatchObject({ widget: 'checkbox', question: { type: 'multi', options: ['A', 'B', 'C'] }, optionDomIndexes: [0, 1, 2] });
    });

    it('maps a native select to a select question and leaves its placeholder option out', async () => {
      await load(drawer('Pick one?', '<select><option value="">Select</option><option value="a">A</option><option value="b">B</option></select>'));
      const read = await readCurrentQuestion(getPage());
      expect(read).toMatchObject({ widget: 'select', question: { type: 'select', options: ['A', 'B'] }, optionDomIndexes: [1, 2] });
    });

    it('maps a date input to a date question with the configured format', async () => {
      await load(drawer('Date of joining?', '<input type="date">'));
      const read = await readCurrentQuestion(getPage());
      expect(read).toMatchObject({ widget: 'date', question: { type: 'date', dateFormat: BEHAVIOUR.dateFormat }, optionDomIndexes: [] });
    });

    it('finds a contenteditable text box that has no textArea class', async () => {
      await load(drawer('Anything else?', '<div contenteditable="true" style="min-height:24px"></div>'));
      const read = await readCurrentQuestion(getPage());
      expect(read).toMatchObject({ widget: 'text', question: { type: 'text' } });
      expect(read?.question.options).toBeUndefined();
    });

    it('ignores a hidden option group left over from an earlier question', async () => {
      await load(
        '<div class="chatbot_Drawer"><div class="botMsg">Old question</div>' +
          '<div class="radio-btn-container" style="display:none"><label>Old A</label><label>Old B</label></div>' +
          `<div class="botMsg">Tell us more</div>${TEXT_BOX}</div>`,
      );
      const read = await readCurrentQuestion(getPage());
      expect(read).toMatchObject({ widget: 'text', question: { text: 'Tell us more', type: 'text' } });
    });

    it.each([
      { name: 'years in the question', question: 'Total years of experience?', attributes: '', type: 'number' },
      { name: 'mobile number question', question: 'Your mobile number?', attributes: '', type: 'text' },
      { name: 'placeholder with CTC and lakhs', question: 'Tell us more', attributes: 'placeholder="Expected CTC in lakhs"', type: 'number' },
      { name: 'data-placeholder with salary', question: 'Tell us more', attributes: 'data-placeholder="Current salary"', type: 'number' },
      { name: 'neutral placeholder', question: 'Tell us more', attributes: 'placeholder="Type here"', type: 'text' },
    ])('types a contenteditable box with $name as $type', async ({ question, attributes, type }) => {
      await load(drawer(question, `<div class="textArea" contenteditable="true" style="min-height:24px" ${attributes}></div>`));
      const read = await readCurrentQuestion(getPage());
      expect(read?.widget).toBe('text');
      expect(read?.question.type).toBe(type);
    });
  });

  describe('option positions', () => {
    it('skips a blank radio label and maps answers onto the right input', async () => {
      await load(drawer('Pick one?', group('radio', ['', 'A', 'B'])));
      const read = (await readCurrentQuestion(getPage()))!;
      expect(read.question.options).toEqual(['A', 'B']);
      await fillAnswer(getPage(), read, { optionIndexes: [0], source: 'rule' });
      expect(await checkedValues()).toEqual(['1']);
      await fillAnswer(getPage(), read, { optionIndexes: [1], source: 'rule' });
      expect(await checkedValues()).toEqual(['2']);
      expect(read.optionDomIndexes).toEqual([1, 2]);
    });

    it('skips a hidden radio label', async () => {
      await load(
        drawer(
          'Pick one?',
          '<div class="radio-btn-container"><label style="display:none"><input type="radio" name="g" value="0">Ghost</label>' +
            '<label><input type="radio" name="g" value="1">A</label><label><input type="radio" name="g" value="2">B</label></div>',
        ),
      );
      const read = (await readCurrentQuestion(getPage()))!;
      expect(read.question.options).toEqual(['A', 'B']);
      await fillAnswer(getPage(), read, { optionIndexes: [0], source: 'rule' });
      expect(await checkedValues()).toEqual(['1']);
      expect(read.optionDomIndexes).toEqual([1, 2]);
    });

    it('skips a blank checkbox label and maps answers onto the right inputs', async () => {
      await load(drawer('Pick any?', group('checkbox', ['', 'A', 'B', 'C'])));
      const read = (await readCurrentQuestion(getPage()))!;
      expect(read.question.options).toEqual(['A', 'B', 'C']);
      await fillAnswer(getPage(), read, { optionIndexes: [0, 2], source: 'rule' });
      expect(await checkedValues()).toEqual(['1', '3']);
      expect(read.optionDomIndexes).toEqual([1, 2, 3]);
    });

    it('selects the first real option of a native select that starts with an empty option', async () => {
      await load(drawer('Pick one?', '<select><option value=""></option><option value="a">A</option><option value="b">B</option></select>'));
      const read = (await readCurrentQuestion(getPage()))!;
      expect(read.question.options).toEqual(['A', 'B']);
      await fillAnswer(getPage(), read, { optionIndexes: [0], source: 'rule' });
      expect(await getPage().locator('select').inputValue()).toBe('a');
      await fillAnswer(getPage(), read, { optionIndexes: [1], source: 'rule' });
      expect(await getPage().locator('select').inputValue()).toBe('b');
      expect(read.optionDomIndexes).toEqual([1, 2]);
    });

    it('selects the first real option of a native select with a "-- Select --" placeholder', async () => {
      await load(drawer('Pick one?', '<select><option value="">-- Select --</option><option value="a">A</option><option value="b">B</option></select>'));
      const read = (await readCurrentQuestion(getPage()))!;
      expect(read.question.options).toEqual(['A', 'B']);
      await fillAnswer(getPage(), read, { optionIndexes: [0], source: 'rule' });
      expect(await getPage().locator('select').inputValue()).toBe('a');
      expect(read.optionDomIndexes).toEqual([1, 2]);
    });

    it('treats disabled and hidden native options as placeholders', async () => {
      await load(
        drawer(
          'Pick one?',
          '<select><option disabled selected>Choose one</option><option value="h" hidden>Hidden</option>' +
            '<option value="a">A</option><option value="b">B</option></select>',
        ),
      );
      const read = (await readCurrentQuestion(getPage()))!;
      expect(read.question.options).toEqual(['A', 'B']);
      await fillAnswer(getPage(), read, { optionIndexes: [1], source: 'rule' });
      expect(await getPage().locator('select').inputValue()).toBe('b');
      expect(read.optionDomIndexes).toEqual([2, 3]);
    });

    it.each(['Select an option', '-- Select --', 'Choose your answer'])(
      'leaves the value-less placeholder option "%s" out of the options',
      async (placeholder) => {
        await load(drawer('Pick one?', `<select><option>${placeholder}</option><option>Alpha</option><option>Beta</option></select>`));
        const read = (await readCurrentQuestion(getPage()))!;
        expect(read.question.options).toEqual(['Alpha', 'Beta']);
        expect(read.optionDomIndexes).toEqual([1, 2]);
        await fillAnswer(getPage(), read, { optionIndexes: [0], source: 'rule' });
        expect(await getPage().locator('select').inputValue()).toBe('Alpha');
      },
    );

    it('keeps an option that has a value attribute, or whose text only starts like a prompt', async () => {
      await load(
        drawer(
          'Pick any?',
          '<select><option value="all">Select all that apply</option><option>Selected candidates</option><option>Beta</option></select>',
        ),
      );
      const read = (await readCurrentQuestion(getPage()))!;
      expect(read.question.options).toEqual(['Select all that apply', 'Selected candidates', 'Beta']);
      expect(read.optionDomIndexes).toEqual([0, 1, 2]);
    });

    it('maps custom dropdown answers past a blank option', async () => {
      await load(
        drawer(
          'Pick one?',
          '<div class="ssc__dropdown" id="dd">Choose</div><div id="list" style="display:none">' +
            '<div class="ssc__option">&nbsp;</div><div class="ssc__option">A</div><div class="ssc__option">B</div></div>',
        ),
        "const list = document.getElementById('list'); " +
          "document.getElementById('dd').addEventListener('click', () => { list.style.display = 'block'; }); " +
          "document.addEventListener('keydown', (event) => { if (event.key === 'Escape') list.style.display = 'none'; }); " +
          "for (const option of list.children) option.addEventListener('click', () => { window.picked = option.textContent; list.style.display = 'none'; });",
      );
      const read = (await readCurrentQuestion(getPage()))!;
      expect(read.widget).toBe('select');
      expect(read.question.options).toEqual(['A', 'B']);
      await fillAnswer(getPage(), read, { optionIndexes: [0], source: 'rule' });
      expect(await pageValue<string>('picked')).toBe('A');
      expect(read.optionDomIndexes).toEqual([1, 2]);
    });
  });

  it.skipIf(!hasFixture('drawer-single.html'))('reads a radio question as single', async () => {
    await loadFixture(getPage(), 'drawer-single.html');
    const read = await readCurrentQuestion(getPage());
    expect(read?.widget).toBe('radio');
    expect(read?.question.type).toBe('single');
    expect(read?.question.text).toMatch(/\S/);
    expect(read?.question.options?.length).toBeGreaterThan(1);
    expect(read?.optionDomIndexes).toHaveLength(read?.question.options?.length ?? 0);
    expect(read?.question.key).toMatch(/^[0-9a-f]{40}$/);
    expect(read?.botMessageCount).toBeGreaterThan(0);
  });

  it.skipIf(!hasFixture('drawer-multi.html'))('reads a checkbox question as multi', async () => {
    await loadFixture(getPage(), 'drawer-multi.html');
    const read = await readCurrentQuestion(getPage());
    expect(read?.widget).toBe('checkbox');
    expect(read?.question.type).toBe('multi');
    expect(read?.question.options?.length).toBeGreaterThan(1);
    expect(read?.optionDomIndexes).toHaveLength(read?.question.options?.length ?? 0);
  });

  it.skipIf(!hasFixture('drawer-text.html'))('reads a contenteditable question as text or number', async () => {
    await loadFixture(getPage(), 'drawer-text.html');
    const read = await readCurrentQuestion(getPage());
    expect(read?.widget).toBe('text');
    expect(['text', 'number']).toContain(read?.question.type);
    expect(read?.question.options).toBeUndefined();
    expect(read?.optionDomIndexes).toEqual([]);
  });

  it.skipIf(!hasFixture('drawer-select.html'))('reads a dropdown question as select', async () => {
    await loadFixture(getPage(), 'drawer-select.html');
    const read = await readCurrentQuestion(getPage());
    expect(read?.widget).toBe('select');
    expect(read?.question.options?.length).toBeGreaterThan(1);
    expect(read?.optionDomIndexes).toHaveLength(read?.question.options?.length ?? 0);
  });

  it.skipIf(!hasFixture('drawer-date.html'))('reads a date question with the configured format', async () => {
    await loadFixture(getPage(), 'drawer-date.html');
    const read = await readCurrentQuestion(getPage());
    expect(read?.widget).toBe('date');
    expect(read?.question.dateFormat).toMatch(/[DMY]/);
  });
});

describe('remapOptionIndexes', () => {
  const answerWith = (optionIndexes: number[]): Answer => ({ optionIndexes, source: 'rule' });

  it('follows each chosen option to its new position by text', () => {
    const before = ['Immediate', '15 days', '30 days'];
    const after = ['30 days', '15 days', 'Immediate'];
    expect(remapOptionIndexes(answerWith([2]), before, after).optionIndexes).toEqual([0]);
    expect(remapOptionIndexes(answerWith([0, 2]), before, after).optionIndexes).toEqual([2, 0]);
  });

  it('matches text the way question keys do, ignoring case, spacing, and surrounding whitespace', () => {
    expect(remapOptionIndexes(answerWith([0]), ['Yes', 'No'], [' no ', 'YES']).optionIndexes).toEqual([1]);
    expect(remapOptionIndexes(answerWith([1]), ['Yes', 'Not   sure'], ['not sure', 'yes']).optionIndexes).toEqual([0]);
  });

  it('maps an option that is gone to -1, which fillAnswer rejects as out of range', () => {
    expect(remapOptionIndexes(answerWith([0, 1]), ['A', 'B'], ['A', 'C']).optionIndexes).toEqual([0, -1]);
  });

  it('returns the very same answer when the order is unchanged, even if two labels match', () => {
    const answer = answerWith([1]);
    expect(remapOptionIndexes(answer, ['Same', 'Same'], ['same', 'SAME'])).toBe(answer);
  });

  it('keeps the other fields, and leaves an answer that has no option indexes alone', () => {
    const rich: Answer = { optionIndexes: [0], source: 'cache', provider: 'p', model: 'm', confidence: 0.5 };
    expect(remapOptionIndexes(rich, ['A', 'B'], ['B', 'A'])).toEqual({ ...rich, optionIndexes: [1] });
    const typed: Answer = { text: 'x', source: 'rule' };
    expect(remapOptionIndexes(typed, undefined, undefined)).toBe(typed);
    expect(remapOptionIndexes(typed, ['A'], ['A'])).toBe(typed);
  });
});

describe('fillAnswer', () => {
  it('replaces a newline in a text answer with a space instead of pressing Enter', async () => {
    const page = getPage();
    await load(
      drawer('Tell us about you?', TEXT_BOX),
      "window.enters = 0; document.querySelector('.textArea').addEventListener('keydown', (event) => { if (event.key === 'Enter') window.enters += 1; });",
    );
    const read = (await readCurrentQuestion(page))!;
    await fillAnswer(page, read, { text: 'a\nb\r\nc', source: 'rule' });
    expect(await pageValue<number>('enters')).toBe(0);
    expect(await page.locator('.textArea').innerText()).toBe('a b c');
  });

  it('replaces the text already in the box rather than appending to it', async () => {
    const page = getPage();
    await load(drawer('Your name?', TEXT_BOX));
    const read = (await readCurrentQuestion(page))!;
    await fillAnswer(page, read, { text: 'one', source: 'rule' });
    await fillAnswer(page, read, { text: 'two', source: 'rule' });
    expect(await page.locator('.textArea').innerText()).toBe('two');
  });

  it('leaves checked options checked when the same answer is filled again', async () => {
    const page = getPage();
    await load(drawer('Pick any?', group('checkbox', ['A', 'B', 'C'])));
    const read = (await readCurrentQuestion(page))!;
    await fillAnswer(page, read, { optionIndexes: [0, 2], source: 'rule' });
    await fillAnswer(page, read, { optionIndexes: [0, 2], source: 'rule' });
    expect(await checkedValues()).toEqual(['0', '2']);
  });

  it('leaves checked options checked when the labels point at sibling inputs through for', async () => {
    const page = getPage();
    await load(drawer('Pick any?', labelForGroup(['A', 'B', 'C'])));
    const read = (await readCurrentQuestion(page))!;
    await fillAnswer(page, read, { optionIndexes: [0, 2], source: 'rule' });
    await fillAnswer(page, read, { optionIndexes: [0, 2], source: 'rule' });
    expect(await checkedValues()).toEqual(['0', '2']);
  });

  it('clicks an option label that has no input every time it is filled', async () => {
    const page = getPage();
    await load(
      drawer('Pick one?', '<div class="radio-btn-container"><label>A</label><label>B</label></div>'),
      "window.clicks = 0; document.querySelectorAll('label').forEach((label) => label.addEventListener('click', () => { window.clicks += 1; }));",
    );
    const read = (await readCurrentQuestion(page))!;
    await fillAnswer(page, read, { optionIndexes: [1], source: 'rule' });
    await fillAnswer(page, read, { optionIndexes: [1], source: 'rule' });
    expect(await pageValue<number>('clicks')).toBe(2);
  });

  it('keeps a chosen radio option chosen when the same answer is filled again', async () => {
    const page = getPage();
    await load(drawer('Pick one?', group('radio', ['A', 'B'])));
    const read = (await readCurrentQuestion(page))!;
    await fillAnswer(page, read, { optionIndexes: [1], source: 'rule' });
    await fillAnswer(page, read, { optionIndexes: [1], source: 'rule' });
    expect(await checkedValues()).toEqual(['1']);
  });

  it('throws on a text widget when the answer has no text', async () => {
    await load(drawer('Your name?', TEXT_BOX));
    const read = (await readCurrentQuestion(getPage()))!;
    await expect(fillAnswer(getPage(), read, { optionIndexes: [0], source: 'rule' })).rejects.toThrow();
  });

  it('throws on a choice widget when the answer has no option index', async () => {
    await load(drawer('Pick one?', group('radio', ['A', 'B'])));
    const read = (await readCurrentQuestion(getPage()))!;
    await expect(fillAnswer(getPage(), read, { text: 'A', source: 'rule' })).rejects.toThrow();
    await expect(fillAnswer(getPage(), read, { optionIndexes: [], source: 'rule' })).rejects.toThrow();
    expect(await checkedValues()).toEqual([]);
  });

  it('throws without clicking anything when an option index is out of range', async () => {
    await load(drawer('Pick any?', group('checkbox', ['A', 'B'])));
    const read = (await readCurrentQuestion(getPage()))!;
    await expect(fillAnswer(getPage(), read, { optionIndexes: [0, 2], source: 'rule' })).rejects.toThrow(/out of range/);
    await expect(fillAnswer(getPage(), read, { optionIndexes: [-1], source: 'rule' })).rejects.toThrow(/out of range/);
    expect(await checkedValues()).toEqual([]);
  });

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

describe('submitAnswer', () => {
  it('clicks a Save button placed directly in the drawer', async () => {
    await load(
      drawer('Your name?', '<button class="saveBtn">Save</button>'),
      "window.saves = 0; document.querySelector('.saveBtn').addEventListener('click', () => { window.saves += 1; });",
    );
    await submitAnswer(getPage());
    expect(await pageValue<number>('saves')).toBe(1);
  });

  it('clicks the Send button when there is no Save button', async () => {
    await load(drawer('Your name?', TEXT_BOX + SEND), onSend(''));
    await submitAnswer(getPage());
    expect(await pageValue<number>('sends')).toBe(1);
  });
});

describe('hidden twins in the drawer', () => {
  // A hidden copy of a control ahead of the visible one, as a responsive layout or a template can leave behind. Reads and
  // actions must use the visible one.
  it('clicks the visible Send button when a hidden one comes first', async () => {
    await load(drawer('Your name?', TEXT_BOX + '<div class="sendMsg" style="display:none">Send</div>' + SEND), onSend(''));
    await submitAnswer(getPage());
    expect(await pageValue<number>('sends')).toBe(1);
  });

  it('clicks the visible Save button when a hidden one comes first', async () => {
    await load(
      drawer('Your name?', '<button class="saveBtn" style="display:none">Save</button><button class="saveBtn" id="shown">Save</button>'),
      "window.saves = 0; document.getElementById('shown').addEventListener('click', () => { window.saves += 1; });",
    );
    await submitAnswer(getPage());
    expect(await pageValue<number>('saves')).toBe(1);
  });

  it('reads and fills the visible text box when a hidden one comes first', async () => {
    const page = getPage();
    await load(drawer('Your name?', '<div contenteditable="true" style="display:none"></div>' + TEXT_BOX));
    const read = await readCurrentQuestion(page);
    expect(read).toMatchObject({ widget: 'text', question: { text: 'Your name?', type: 'text' } });
    await fillAnswer(page, read!, { text: 'Asha', source: 'rule' });
    expect(await page.locator('.textArea').innerText()).toBe('Asha');
  });

  it('reads and fills the visible native select when a hidden one comes first', async () => {
    const page = getPage();
    await load(
      drawer(
        'Pick one?',
        '<select style="display:none"><option value="x">Ghost</option></select>' +
          '<select id="shown"><option value="a">A</option><option value="b">B</option></select>',
      ),
    );
    const read = await readCurrentQuestion(page);
    expect(read).toMatchObject({ widget: 'select', question: { options: ['A', 'B'] } });
    await fillAnswer(page, read!, { optionIndexes: [1], source: 'rule' });
    expect(await page.locator('#shown').inputValue()).toBe('b');
  });

  it('reads and fills the visible date box when a hidden one comes first', async () => {
    const page = getPage();
    await load(drawer('Date of joining?', '<div class="datepicker"><input style="display:none"><input id="shown"></div>'));
    const read = await readCurrentQuestion(page);
    expect(read).toMatchObject({ widget: 'date', question: { type: 'date' } });
    await fillAnswer(page, read!, { text: '01/11/2026', source: 'rule' });
    expect(await page.locator('#shown').inputValue()).toBe('01/11/2026');
  });

  it('reads the visible drawer when a hidden one comes first', async () => {
    await load('<div class="chatbot_Drawer" style="display:none"><div class="botMsg">Old question?</div></div>' + drawer('Your name?', TEXT_BOX));
    expect(await drawerState(getPage())).toBe('question');
    expect((await readCurrentQuestion(getPage()))?.question.text).toBe('Your name?');
  });
});

describe('drawerState', () => {
  it('is closed without a drawer', async () => {
    await getPage().setContent('<html><body></body></html>');
    expect(await drawerState(getPage())).toBe('closed');
  });

  it('is pending when the drawer shows no widget yet', async () => {
    await load('<div class="chatbot_Drawer"><div class="botMsg">Typing</div></div>');
    expect(await drawerState(getPage())).toBe('pending');
  });

  it('is question when a widget is visible', async () => {
    await load(drawer('Your name?', TEXT_BOX));
    expect(await drawerState(getPage())).toBe('question');
  });

  it('is question when only a later option label is visible', async () => {
    await load(drawer('Pick one?', group('radio', [null, 'A'])));
    expect(await drawerState(getPage())).toBe('question');
  });

  it('is success when the success marker shows', async () => {
    await load('<div class="apply-message">You have successfully applied</div>');
    expect(await drawerState(getPage())).toBe('success');
  });

  it.skipIf(!hasFixture('drawer-single.html'))('is question when a widget is visible in the captured drawer', async () => {
    await loadFixture(getPage(), 'drawer-single.html');
    expect(await drawerState(getPage())).toBe('question');
  });

  it.skipIf(!hasFixture('apply-success.html'))('is success on the success page', async () => {
    await loadFixture(getPage(), 'apply-success.html');
    expect(await drawerState(getPage())).toBe('success');
  });
});

describe('runQuestionnaire', () => {
  describe('before the first question', () => {
    it('waits for a drawer that mounts after the call starts', async () => {
      await load('');
      await getPage().evaluate((html) => {
        setTimeout(() => document.body.insertAdjacentHTML('beforeend', html), 300);
      }, drawer('Your name?', TEXT_BOX + SEND));
      const { asked, answer } = recorder(() => rule({ text: 'Asha' }));
      const result = await runQuestionnaire(getPage(), { answer, job, dryRun: true, stepTimeoutMs: 2000 });
      expect(result.end).toBe('dry_run');
      expect(asked).toHaveLength(1);
      expect(result.qa).toHaveLength(1);
    });

    it('keeps polling the read while a widget shows before its bot message', async () => {
      await load(`<div class="chatbot_Drawer">${TEXT_BOX}${SEND}</div>`);
      await getPage().evaluate(() => {
        setTimeout(() => {
          const message = document.createElement('div');
          message.className = 'botMsg';
          message.textContent = 'Your name?';
          document.querySelector('.chatbot_Drawer')!.prepend(message);
        }, 300);
      });
      const { asked, answer } = recorder(() => rule({ text: 'Asha' }));
      const result = await runQuestionnaire(getPage(), { answer, job, dryRun: true, stepTimeoutMs: 2000 });
      expect(result.end).toBe('dry_run');
      expect(asked.map((q) => q.text)).toEqual(['Your name?']);
    });

    it('ends with timeout, not drawer_closed, when the drawer never mounts', async () => {
      await load('');
      const { asked, answer } = recorder(() => ({ kind: 'unanswered' }));
      const result = await runQuestionnaire(getPage(), { answer, job, dryRun: false, stepTimeoutMs: 400 });
      expect(result.end).toBe('timeout');
      expect(asked).toHaveLength(0);
    });

    it('ends with timeout when the drawer never shows a question', async () => {
      await load('<div class="chatbot_Drawer">loading</div>');
      const result = await runQuestionnaire(getPage(), { answer: async () => ({ kind: 'unanswered' }), job, dryRun: false, stepTimeoutMs: 400 });
      expect(result.end).toBe('timeout');
    });

    it('ends with timeout, not drawer_closed, when the drawer disappears before any answer', async () => {
      await load('<div class="chatbot_Drawer">loading</div>');
      await getPage().evaluate(() => {
        setTimeout(() => document.querySelector('.chatbot_Drawer')!.remove(), 100);
      });
      const result = await runQuestionnaire(getPage(), { answer: async () => ({ kind: 'unanswered' }), job, dryRun: false, stepTimeoutMs: 400 });
      expect(result.end).toBe('timeout');
    });

    it('ends with success when the marker is already showing and no drawer opened', async () => {
      await load('<div class="apply-message">You have successfully applied</div>');
      const result = await runQuestionnaire(getPage(), { answer: async () => ({ kind: 'unanswered' }), job, dryRun: false, stepTimeoutMs: 400 });
      expect(result).toEqual({ end: 'success', qa: [] });
    });
  });

  describe('dry run', () => {
    it('answers and fills the first question without sending it', async () => {
      await load(drawer('Your name?', TEXT_BOX + SEND), onSend(''));
      const { asked, answer } = recorder(() => rule({ text: 'Asha' }));
      const result = await runQuestionnaire(getPage(), { answer, job, dryRun: true, stepTimeoutMs: 800 });
      expect(result.end).toBe('dry_run');
      expect(asked).toHaveLength(1);
      expect(result.qa).toHaveLength(1);
      expect(await getPage().locator('.textArea').innerText()).toBe('Asha');
      expect(await pageValue<number>('sends')).toBe(0);
    });

    it('reads a question whose first option label is empty and has no box', async () => {
      await load(drawer('Pick one?', group('radio', [null, 'A', 'B']) + SEND));
      const { asked, answer } = recorder(() => rule({ optionIndexes: [0] }));
      const result = await runQuestionnaire(getPage(), { answer, job, dryRun: true, stepTimeoutMs: 1200 });
      expect(result.end).toBe('dry_run');
      expect(asked.map((q) => q.options)).toEqual([['A', 'B']]);
      expect(await checkedValues()).toEqual(['1']);
    });
  });

  describe('the retry rule', () => {
    it('retries once when the drawer re-asks the same question, then fails with fill_not_accepted', async () => {
      await load(drawer('Notice period?', group('radio', ['Immediate', '30 days']) + SEND), onSend(addMessage('Notice period?')));
      const { asked, answer } = recorder(() => rule({ optionIndexes: [1] }));
      const result = await runQuestionnaire(getPage(), { answer, job, dryRun: false, stepTimeoutMs: 800 });
      expect(result.end).toBe('fill_not_accepted');
      expect(asked).toHaveLength(1);
      expect(result.qa).toHaveLength(1);
      expect(await pageValue<number>('sends')).toBe(2);
    });

    it('retries once when the drawer shows no progress, then fails with fill_not_accepted', async () => {
      await load(drawer('Your name?', TEXT_BOX + SEND), onSend(''));
      const { asked, answer } = recorder(() => rule({ text: 'Asha' }));
      const result = await runQuestionnaire(getPage(), { answer, job, dryRun: false, stepTimeoutMs: 400 });
      expect(result.end).toBe('fill_not_accepted');
      expect(asked).toHaveLength(1);
      expect(result.qa).toHaveLength(1);
      expect(await pageValue<number>('sends')).toBe(2);
    });

    it('asks the answerer when the next question replaces the last message without changing the count', async () => {
      await load(
        drawer('First question?', TEXT_BOX + SEND),
        onSend(`if (window.sends === 1) { document.querySelector('.botMsg').textContent = 'Second question?'; return; } ${SHOW_SUCCESS}`),
      );
      const { asked, answer } = recorder((question) => rule({ text: question.text.startsWith('First') ? 'one' : 'two' }));
      const result = await runQuestionnaire(getPage(), { answer, job, dryRun: false, stepTimeoutMs: 400 });
      expect(asked.map((q) => q.text)).toEqual(['First question?', 'Second question?']);
      expect(result.end).toBe('success');
      expect(result.qa.map((pair) => pair.answer.text)).toEqual(['one', 'two']);
      expect(await pageValue<number>('sends')).toBe(2);
    });

    it('leaves the chosen checkboxes checked when it retries', async () => {
      await load(
        drawer('Pick skills?', group('checkbox', ['A', 'B', 'C']) + SEND),
        'window.snapshots = []; ' +
          onSend(
            "window.snapshots.push(Array.from(document.querySelectorAll('input:checked')).map((el) => el.value).join(',')); " +
              addMessage('Pick skills?'),
          ),
      );
      const { asked, answer } = recorder(() => rule({ optionIndexes: [0, 2] }));
      const result = await runQuestionnaire(getPage(), { answer, job, dryRun: false, stepTimeoutMs: 800 });
      expect(result.end).toBe('fill_not_accepted');
      expect(asked).toHaveLength(1);
      expect(await pageValue<string[]>('snapshots')).toEqual(['0,2', '0,2']);
      expect(await checkedValues()).toEqual(['0', '2']);
    });

    it('leaves the chosen checkboxes checked when it retries a group whose labels point at sibling inputs', async () => {
      await load(
        drawer('Which frameworks?', labelForGroup(['React', 'Vue', 'Angular']) + SEND),
        'window.snapshots = []; ' +
          onSend("window.snapshots.push(Array.from(document.querySelectorAll('input:checked')).map((el) => el.value).join(','));"),
      );
      const { asked, answer } = recorder(() => rule({ optionIndexes: [0, 2] }));
      const result = await runQuestionnaire(getPage(), { answer, job, dryRun: false, stepTimeoutMs: 600 });
      expect(result.end).toBe('fill_not_accepted');
      expect(asked).toHaveLength(1);
      expect(await pageValue<string[]>('snapshots')).toEqual(['0,2', '0,2']);
      expect(await checkedValues()).toEqual(['0', '2']);
    });

    it('maps the retried answer onto the new option order when the drawer re-asks with the options reversed', async () => {
      await load(
        drawer('Notice period?', group('radio', ['Immediate', '15 days', '30 days']) + SEND),
        'window.submitted = []; ' + onSend(`${RECORD_PICKED} ${addMessage('Notice period?')} ${REVERSE_OPTIONS}`),
      );
      const { asked, answer } = recorder(() => rule({ optionIndexes: [2] }));
      const result = await runQuestionnaire(getPage(), { answer, job, dryRun: false, stepTimeoutMs: 800 });
      expect(asked).toHaveLength(1);
      expect(await pageValue<string[]>('submitted')).toEqual(['30 days', '30 days']);
      expect(result.end).toBe('fill_not_accepted');
      expect(result.qa).toHaveLength(1);
      expect(await pageValue<number>('sends')).toBe(2);
    });

    it('answers a sequence of different questions without retrying', async () => {
      await load(
        drawer('Notice period?', group('radio', ['Immediate', '30 days']) + SEND),
        onSend(
          "if (window.sends === 1) { const box = document.createElement('div'); box.className = 'textArea'; " +
            "box.setAttribute('contenteditable', 'true'); box.style.minHeight = '24px'; " +
            "document.querySelector('.radio-btn-container').replaceWith(box); " +
            `${addMessage('Total years of experience?')} return; } ${SHOW_SUCCESS}`,
        ),
      );
      const { asked, answer } = recorder((question) => (question.type === 'single' ? rule({ optionIndexes: [1] }) : rule({ text: '5' })));
      const result = await runQuestionnaire(getPage(), { answer, job, dryRun: false, stepTimeoutMs: 800 });
      expect(result.end).toBe('success');
      expect(asked.map((q) => [q.text, q.type])).toEqual([
        ['Notice period?', 'single'],
        ['Total years of experience?', 'number'],
      ]);
      expect(result.qa).toHaveLength(2);
      expect(await pageValue<number>('sends')).toBe(2);
    });
  });

  describe('between questions', () => {
    it('waits for the answered options to go before reading the next question, so it never offers the old options', async () => {
      // The next bot message arrives at once, while the previous question's option chips stay about 500 ms before they are
      // replaced with the new question's options.
      await load(
        drawer('What is your notice period?', group('radio', ['Immediate', '30 days']) + SEND),
        'window.submitted = []; ' +
          onSend(
            `${RECORD_PICKED} if (window.sends === 1) { ${addMessage('Are you willing to relocate?')} ` +
              `${replaceOptionsLater(['Yes', 'No'], 500)} return; } ${SHOW_SUCCESS}`,
          ),
      );
      const { asked, answer } = recorder((question) => rule({ optionIndexes: [(question.options?.length ?? 1) - 1] }));
      const result = await runQuestionnaire(getPage(), { answer, job, dryRun: false, stepTimeoutMs: 2000 });
      expect(asked.map((q) => [q.text, q.options])).toEqual([
        ['What is your notice period?', ['Immediate', '30 days']],
        ['Are you willing to relocate?', ['Yes', 'No']],
      ]);
      expect(await pageValue<string[]>('submitted')).toEqual(['30 days', 'No']);
      expect(result.end).toBe('success');
    });

    it('asks a question whose reads agree exactly once, and logs each read with its options', async () => {
      const debug: string[] = [];
      const log: Logger = {
        level: 'debug',
        debug: (...args) => {
          debug.push(args.join(' '));
        },
        info() {},
        warn() {},
        error() {},
      };
      await load(drawer('Notice period?', group('radio', ['Immediate', '30 days']) + SEND), onSend(SHOW_SUCCESS));
      const { asked, answer } = recorder(() => rule({ optionIndexes: [1] }));
      const result = await runQuestionnaire(getPage(), { answer, job, dryRun: false, stepTimeoutMs: 1500, log });
      expect(result.end).toBe('success');
      expect(asked).toHaveLength(1);
      expect(await pageValue<number>('sends')).toBe(1);
      const reads = debug.filter((line) => line.startsWith('naukri: read'));
      expect(reads.length).toBeGreaterThanOrEqual(2);
      for (const line of reads) expect(line).toBe('naukri: read single: Notice period? [Immediate | 30 days]');
    });

    it('does not answer a question until two reads agree, so options still being drawn are not missed', async () => {
      // The second option shows 150 ms after the first, so a read taken at once sees only one of them.
      await load(
        drawer('Preferred shift?', group('radio', ['Day']) + SEND),
        "setTimeout(() => { document.querySelector('.radio-btn-container').insertAdjacentHTML('beforeend', " +
          '\'<label><input type="radio" name="g" value="1">Night</label>\'); }, 150);',
      );
      const { asked, answer } = recorder(() => rule({ optionIndexes: [1] }));
      const result = await runQuestionnaire(getPage(), { answer, job, dryRun: true, stepTimeoutMs: 2000 });
      expect(asked.map((q) => q.options)).toEqual([['Day', 'Night']]);
      expect(result.end).toBe('dry_run');
      expect(await checkedValues()).toEqual(['1']);
    });
  });

  describe('rejected answers', () => {
    it('marks the answer the drawer would not take as rejected, and only that one', async () => {
      // The first answer is taken; the second question is asked again after its answer and again after the retry.
      await load(
        drawer('Your name?', TEXT_BOX + SEND),
        onSend(
          "document.querySelector('.textArea').textContent = ''; " +
            `if (window.sends === 1) { ${addMessage('Expected CTC in lakhs?')} return; } ${addMessage('Expected CTC in lakhs?')}`,
        ),
      );
      const { asked, answer } = recorder((question) => rule({ text: question.text.startsWith('Your') ? 'Asha' : 'ten' }));
      const result = await runQuestionnaire(getPage(), { answer, job, dryRun: false, stepTimeoutMs: 800 });
      expect(result.end).toBe('fill_not_accepted');
      expect(asked.map((q) => q.text)).toEqual(['Your name?', 'Expected CTC in lakhs?']);
      expect(result.qa.map((pair) => [pair.question.text, pair.answer.text, pair.rejected])).toEqual([
        ['Your name?', 'Asha', undefined],
        ['Expected CTC in lakhs?', 'ten', true],
      ]);
    });

    it('marks an answer that could not be filled as rejected', async () => {
      await load(drawer('Pick one?', group('radio', ['A', 'B']) + SEND), onSend(''));
      const { answer } = recorder(() => rule({ optionIndexes: [5] }));
      const result = await runQuestionnaire(getPage(), { answer, job, dryRun: false, stepTimeoutMs: 400 });
      expect(result.end).toBe('fill_not_accepted');
      expect(result.qa.map((pair) => pair.rejected)).toEqual([true]);
    });

    it('marks nothing as rejected when every answer is taken', async () => {
      await load(drawer('Your name?', TEXT_BOX + SEND), onSend(SHOW_SUCCESS));
      const { answer } = recorder(() => rule({ text: 'Asha' }));
      const result = await runQuestionnaire(getPage(), { answer, job, dryRun: false, stepTimeoutMs: 800 });
      expect(result.end).toBe('success');
      expect(result.qa.map((pair) => pair.rejected)).toEqual([undefined]);
    });
  });

  describe('failed fills', () => {
    it('ends with fill_not_accepted and keeps the qa so far when a text answer has no text', async () => {
      await load(drawer('Your name?', TEXT_BOX + SEND), onSend(''));
      const { answer } = recorder(() => rule({ optionIndexes: [0] }));
      const result = await runQuestionnaire(getPage(), { answer, job, dryRun: false, stepTimeoutMs: 400 });
      expect(result.end).toBe('fill_not_accepted');
      expect(result.qa).toHaveLength(1);
      expect(await pageValue<number>('sends')).toBe(0);
    });

    it('ends with fill_not_accepted when an option index is out of range', async () => {
      await load(drawer('Pick one?', group('radio', ['A', 'B']) + SEND), onSend(''));
      const { answer } = recorder(() => rule({ optionIndexes: [5] }));
      const result = await runQuestionnaire(getPage(), { answer, job, dryRun: false, stepTimeoutMs: 400 });
      expect(result.end).toBe('fill_not_accepted');
      expect(result.qa).toHaveLength(1);
      expect(await checkedValues()).toEqual([]);
      expect(await pageValue<number>('sends')).toBe(0);
    });

    it('logs only the first line of the error when a fill fails', async () => {
      const warnings: string[] = [];
      const log: Logger = {
        level: 'warn',
        debug() {},
        info() {},
        warn: (...args) => {
          warnings.push(args.join(' '));
        },
        error() {},
      };
      await load(drawer('Pick one?', '<select><option value="a">A</option><option value="b">B</option></select>' + SEND), onSend(''));
      // The select disappears after it was read, so the fill times out waiting for it. Playwright's message carries a call log.
      const answer: QuestionAnswerer = async () => {
        await getPage().evaluate(() => document.querySelector('select')!.remove());
        return rule({ optionIndexes: [0] });
      };
      const result = await runQuestionnaire(getPage(), { answer, job, dryRun: false, stepTimeoutMs: 800, log });
      expect(result.end).toBe('fill_not_accepted');
      expect(await pageValue<number>('sends')).toBe(0);
      const logged = warnings.find((line) => line.includes('could not fill the answer')) ?? '';
      expect(logged).toMatch(/could not fill the answer: .*Timeout/);
      expect(logged).not.toContain('\n');
      expect(logged).not.toContain('Call log');
    });
  });

  describe('the question cap', () => {
    // Twenty-five questions, each read twice before it is answered, take about ten seconds: hence the longer timeout.
    it('stops with timeout after 25 answered questions, without asking a 26th', async () => {
      await load(
        drawer('Question 1?', TEXT_BOX + SEND),
        onSend(
          "document.querySelector('.textArea').textContent = ''; " +
            "{ const message = document.createElement('div'); message.className = 'botMsg'; " +
            "message.textContent = 'Question ' + (window.sends + 1) + '?'; " +
            "document.querySelector('.chatbot_Drawer').appendChild(message); }",
        ),
      );
      const { asked, answer } = recorder(() => rule({ text: 'a' }));
      const result = await runQuestionnaire(getPage(), { answer, job, dryRun: false, stepTimeoutMs: 800 });
      expect(asked).toHaveLength(25);
      expect(result.end).toBe('timeout');
      expect(result.qa).toHaveLength(25);
      expect(await pageValue<number>('sends')).toBe(25);
    }, 40000);
  });

  describe('endings', () => {
    it('ends with success when the success marker appears after Send', async () => {
      await load(drawer('Your name?', TEXT_BOX + SEND), onSend(SHOW_SUCCESS));
      const { answer } = recorder(() => rule({ text: 'Asha' }));
      const result = await runQuestionnaire(getPage(), { answer, job, dryRun: false, stepTimeoutMs: 800 });
      expect(result.end).toBe('success');
      expect(result.qa).toHaveLength(1);
    });

    it('ends with success when the drawer closes and the marker shows within the grace period', async () => {
      await load(
        drawer('Your name?', TEXT_BOX + SEND),
        onSend(`document.querySelector('.chatbot_Drawer').remove(); setTimeout(() => ${SHOW_SUCCESS}, 200);`),
      );
      const { answer } = recorder(() => rule({ text: 'Asha' }));
      const result = await runQuestionnaire(getPage(), { answer, job, dryRun: false, stepTimeoutMs: 1000 });
      expect(result.end).toBe('success');
    });

    it('ends with drawer_closed when the drawer is removed after the last Send and no marker shows', async () => {
      await load(drawer('Your name?', TEXT_BOX + SEND), onSend("document.querySelector('.chatbot_Drawer').remove();"));
      const { answer } = recorder(() => rule({ text: 'Asha' }));
      const result = await runQuestionnaire(getPage(), { answer, job, dryRun: false, stepTimeoutMs: 400 });
      expect(result.end).toBe('drawer_closed');
      expect(result.qa).toHaveLength(1);
    });

    it('hands control back to the loop when the drawer returns with the next question during the grace period', async () => {
      const next = JSON.stringify(drawer('Second question?', TEXT_BOX + SEND));
      await load(
        drawer('First question?', TEXT_BOX + SEND),
        onSend(
          "if (window.sends === 1) { document.querySelector('.chatbot_Drawer').remove(); " +
            `setTimeout(() => document.body.insertAdjacentHTML('beforeend', ${next}), 200); return; } ${SHOW_SUCCESS}`,
        ),
      );
      const { asked, answer } = recorder((question) => rule({ text: question.text.startsWith('First') ? 'one' : 'two' }));
      const result = await runQuestionnaire(getPage(), { answer, job, dryRun: false, stepTimeoutMs: 1000 });
      expect(asked.map((q) => q.text)).toEqual(['First question?', 'Second question?']);
      expect(result.end).toBe('success');
      expect(result.qa).toHaveLength(2);
    });

    it('ends with skip_job when the answerer says skip_job', async () => {
      await load(drawer('Your name?', TEXT_BOX + SEND), onSend(''));
      const result = await runQuestionnaire(getPage(), { answer: async () => ({ kind: 'skip_job' }), job, dryRun: false, stepTimeoutMs: 800 });
      expect(result).toEqual({ end: 'skip_job', qa: [] });
      expect(await pageValue<number>('sends')).toBe(0);
    });

    it('ends with stop_run when the answerer says stop_run', async () => {
      await load(drawer('Your name?', TEXT_BOX + SEND), onSend(''));
      const result = await runQuestionnaire(getPage(), { answer: async () => ({ kind: 'stop_run' }), job, dryRun: false, stepTimeoutMs: 800 });
      expect(result).toEqual({ end: 'stop_run', qa: [] });
    });

    it('ends with unanswered when no tier answers', async () => {
      await load(drawer('Your name?', TEXT_BOX + SEND), onSend(''));
      const result = await runQuestionnaire(getPage(), { answer: async () => ({ kind: 'unanswered' }), job, dryRun: false, stepTimeoutMs: 800 });
      expect(result).toEqual({ end: 'unanswered', qa: [] });
    });
  });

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
});
