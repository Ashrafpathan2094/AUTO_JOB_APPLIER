// Filter chips that open a popover (a checkbox list for several values, radios for one, or a box for a score), and the bar of
// applied filters with removable tokens and Clear all.

import { el, icon, uid } from '../dom.js';
import { parseScoreFilter, scoreFilterBadge, scoreFilterText, scoreFilterWords } from '../score-filter.js';
import { optionRow } from './controls.js';
import { closePopover, isOpenFor, togglePopover } from './popover.js';

/**
 * A chip button that opens a popover. `build()` returns the popover's content; `onClose()`, when given, is called whenever the
 * popover closes. `setCount(n)` shows how many values are applied (the chip turns accent and carries the number) or, with 0, goes
 * back to plain; `setValue(text, words)` shows the value applied instead, read out as `words`, or with null goes back to plain.
 */
export function filterChip({ label, build, onClose }) {
  const count = el('span', { class: 'filter-chip__count', hidden: true });
  const button = el('button', { type: 'button', class: 'filter-chip', 'aria-haspopup': 'dialog', 'aria-expanded': 'false' }, [el('span', { text: label }), count, icon('chevron')]);
  button.addEventListener('click', () => togglePopover(button, build, { label: `Filter by ${label.toLowerCase()}`, onClose }));
  const show = (text, name) => {
    count.hidden = text === null;
    count.textContent = text ?? '';
    button.classList.toggle('is-active', text !== null);
    button.setAttribute('aria-label', name);
  };
  return {
    root: button,
    setCount(n) {
      show(n === 0 ? null : String(n), n > 0 ? `${label}, ${n} applied` : label);
    },
    setValue(text, words = text) {
      show(text, text === null ? label : `${label}: ${words}`);
    },
  };
}


/**
 * The content of a popover for several values. `options` is a list of `{ value, label, count }`; `selected` the values on now;
 * `onChange(next)` is called with the new list at every click. With `searchable`, a box above the list narrows it.
 */
export function multiSelectContent({ label, options, selected, onChange, searchable = false, searchLabel = 'Search', minSelected = 0 }) {
  let current = [...selected];
  const words = () => (current.length === 0 ? 'None selected' : `${current.length} selected`);
  const summary = el('span', { class: 'muted', text: words() });
  const body = el('div', { class: 'popover__body', role: 'group', 'aria-label': label });
  const empty = el('p', { class: 'option-empty', hidden: true, text: 'Nothing matches.' });
  const checks = new Map();
  const rows = options.map((option) => {
    const row = optionRow({
      type: 'checkbox',
      value: option.value,
      label: option.label,
      count: option.count,
      checked: current.includes(option.value),
      onChange: (checked, event) => {
        // A box that would leave fewer than `minSelected` ticked is put back.
        if (!checked && current.length <= minSelected) {
          event.target.checked = true;
          return;
        }
        current = checked ? [...current, option.value] : current.filter((value) => value !== option.value);
        onChange([...current]);
        summary.textContent = words();
      },
    });
    row.dataset.search = option.label.toLowerCase();
    checks.set(option.value, row.querySelector('input'));
    return row;
  });
  body.append(...rows, empty);
  const clear = el(
    'button',
    {
      type: 'button',
      class: 'link-btn',
      on: {
        click: () => {
          current = [];
          for (const box of checks.values()) box.checked = false;
          summary.textContent = words();
          onChange([]);
        },
      },
    },
    'Clear',
  );
  const parts = [];
  if (searchable) {
    const id = uid('filter-search');
    const input = el('input', { type: 'search', class: 'input', id, placeholder: searchLabel, 'aria-label': searchLabel, autocomplete: 'off' });
    input.addEventListener('input', () => {
      const query = input.value.trim().toLowerCase();
      let shown = 0;
      for (const row of rows) {
        row.hidden = query !== '' && !row.dataset.search.includes(query);
        if (!row.hidden) shown += 1;
      }
      empty.hidden = shown > 0;
    });
    parts.push(el('div', { class: 'popover__head' }, input));
  }
  parts.push(body, el('div', { class: 'popover__footer' }, [summary, clear]));
  return parts;
}

/** The content of a popover for one value. `options` is a list of `{ value, label }`; `onChange(value)` is called at every click. */
export function singleSelectContent({ label, options, selected, onChange }) {
  const name = uid('filter');
  const body = el(
    'div',
    { class: 'popover__body', role: 'radiogroup', 'aria-label': label },
    options.map((option) => optionRow({ type: 'radio', name, value: option.value, label: option.label, checked: option.value === selected, onChange: () => onChange(option.value) })),
  );
  return [body];
}

// A typed score is applied after this pause, as the search boxes wait, so a score of two digits asks for one list.
const TYPE_DELAY_MS = 250;

/**
 * The chip of a score filter (score-filter.js has its texts). Its popover has At least and Below, and with `unscored` Not scored
 * too, a box for a whole score from 0 to 100, and quick picks that fill the box. A change applies at once: a typed score after a
 * short pause, at Enter (which closes the popover), or when the popover closes. An empty box is any score; a box that holds no
 * whole number from 0 to 100 says so and leaves the filter as it was. `value()` reads the filter's text now, and
 * `onChange(text, { replace })` sets it, `replace` being true after the first change of one opening, so one visit to the box is
 * one step of Back. `picks()` gives the quick picks, `{ score, label, title }`, as the popover opens. `signal` is the page's: when
 * the page is left, a score still waiting is dropped and the popover closes. Returns `{ root, render }`: `render()` puts the
 * filter applied on the chip ("≥ 70") and is called after it changes; when it changed under the open popover (Back or Forward),
 * the popover closes, so the next opening starts from the filter as it is.
 */
export function scoreFilterChip({ label, value, onChange, picks = () => [], unscored = false, signal }) {
  let flush = () => {};
  let cancel = () => {};
  // The filter's text as the open popover last set or found it; undefined while the popover is closed.
  let shown;
  const chip = filterChip({
    label,
    build: () => content(),
    onClose: () => {
      flush();
      shown = undefined;
    },
  });
  signal?.addEventListener(
    'abort',
    () => {
      cancel();
      if (isOpenFor(chip.root)) closePopover();
    },
    { once: true },
  );

  function content() {
    const start = parseScoreFilter(value());
    let op = start?.op ?? 'atLeast';
    let timer = 0;
    let changed = false;
    shown = value();

    const apply = (text) => {
      if (signal?.aborted || text === value()) return;
      shown = text;
      onChange(text, { replace: changed });
      changed = true;
    };

    const inputId = uid('score');
    const hintId = uid('score-hint');
    const input = el('input', {
      type: 'number',
      class: 'input score-filter__input',
      id: inputId,
      min: '0',
      max: '100',
      step: '1',
      inputmode: 'numeric',
      placeholder: '0 to 100',
      autocomplete: 'off',
      'aria-describedby': hintId,
      value: start === null || start.op === 'none' ? '' : String(start.score),
      disabled: op === 'none',
    });
    const hint = el('span', { class: 'score-filter__hint', id: hintId, 'aria-live': 'polite' });

    // The score in the box: null while the box is empty, undefined when it holds anything but a whole number from 0 to 100.
    const typed = () => {
      if (input.validity.badInput) return undefined;
      const raw = input.value.trim();
      if (raw === '') return null;
      return /^\d{1,3}$/.test(raw) && Number(raw) <= 100 ? Number(raw) : undefined;
    };

    function describe() {
      const score = typed();
      const wrong = op !== 'none' && score === undefined;
      input.setAttribute('aria-invalid', String(wrong));
      hint.classList.toggle('is-error', wrong);
      if (op === 'none') hint.textContent = 'Shows only what has no score.';
      else if (wrong) hint.textContent = 'Type a whole number from 0 to 100.';
      else if (score === null) hint.textContent = 'Type a score from 0 to 100.';
      else if (op === 'below') hint.textContent = score === 0 ? 'Nothing scores below 0.' : `Shows scores below ${score}.`;
      else hint.textContent = `Shows scores of ${score} or more.`;
    }

    function commit() {
      window.clearTimeout(timer);
      timer = 0;
      describe();
      if (op === 'none') {
        apply('none');
        return;
      }
      const score = typed();
      if (score !== undefined) apply(score === null ? null : scoreFilterText(op, score));
    }
    flush = () => {
      if (timer !== 0) commit();
    };
    cancel = () => {
      window.clearTimeout(timer);
      timer = 0;
    };

    const ops = [
      { key: 'atLeast', text: 'At least', title: 'Scores of the number or more' },
      { key: 'below', text: 'Below', title: 'Scores under the number' },
      ...(unscored ? [{ key: 'none', text: 'Not scored', title: 'Only what has no score' }] : []),
    ];
    const opButtons = ops.map((entry) =>
      el('button', { type: 'button', class: 'segmented__btn', title: entry.title, 'aria-pressed': String(entry.key === op), on: { click: () => choose(entry.key) } }, entry.text),
    );
    function setOp(next) {
      op = next;
      opButtons.forEach((control, index) => control.setAttribute('aria-pressed', String(ops[index].key === op)));
      input.disabled = op === 'none';
    }
    function choose(next) {
      setOp(next);
      commit();
      if (op !== 'none') input.focus();
    }

    // A pick fills the box and keeps At least or Below as chosen; from Not scored it goes to At least.
    const pickButtons = picks().map((pick) =>
      el(
        'button',
        {
          type: 'button',
          class: 'btn btn--sm',
          title: pick.title,
          on: {
            click: () => {
              if (op === 'none') setOp('atLeast');
              input.value = String(pick.score);
              commit();
              input.focus();
            },
          },
        },
        pick.label,
      ),
    );

    input.addEventListener('input', () => {
      window.clearTimeout(timer);
      timer = window.setTimeout(commit, TYPE_DELAY_MS);
      describe();
    });
    input.addEventListener('keydown', (event) => {
      if (event.key !== 'Enter') return;
      event.preventDefault();
      commit();
      closePopover({ restoreFocus: true });
    });

    const clearButton = el(
      'button',
      {
        type: 'button',
        class: 'link-btn',
        on: {
          click: () => {
            input.value = '';
            setOp('atLeast');
            commit();
            input.focus();
          },
        },
      },
      'Clear',
    );

    describe();
    // The popover gives the focus to its first control; the box takes it, so a score can be typed at once.
    queueMicrotask(() => {
      if (input.isConnected && !input.disabled) {
        input.focus();
        input.select();
      }
    });

    return [
      el('div', { class: 'popover__body score-filter' }, [
        el('div', { class: 'segmented score-filter__ops', role: 'group', 'aria-label': 'Which scores' }, opButtons),
        el('div', { class: 'score-filter__row' }, [el('label', { class: 'sr-only', for: inputId, text: `${label}, from 0 to 100` }), input, el('span', { class: 'muted', text: 'of 100' })]),
        pickButtons.length > 0 ? el('div', { class: 'score-filter__picks', role: 'group', 'aria-label': 'Quick picks' }, pickButtons) : null,
      ]),
      el('div', { class: 'popover__footer' }, [hint, clearButton]),
    ];
  }

  return {
    root: chip.root,
    render() {
      const text = value();
      chip.setValue(scoreFilterBadge(text), scoreFilterWords(text));
      if (shown !== undefined && text !== shown && isOpenFor(chip.root)) {
        cancel();
        closePopover({ restoreFocus: true });
      }
    },
  };
}

// The AI's scale (the rubric jobs and posts are scored on), which the quick picks' tooltips give.
const AI_SCALE_PICKS = [
  { score: 50, title: '50 to 69: the right role and several core skills, but one must-have missing' },
  { score: 70, title: '70 to 84: the must-haves met, with small gaps' },
  { score: 85, title: '85 to 100: every must-have and most of the nice-to-haves' },
];

/**
 * The quick picks of an AI score filter: your score (`min`, while the list's answer has not brought it yet left out), its tooltip
 * `title` naming the setting it comes from, then 50, 70, and 85 from the AI's scale, without the one that is your score.
 */
export function aiScorePicks(min, title) {
  const yours = Number.isInteger(min) ? [{ score: min, label: `Your score (${min})`, title }] : [];
  return [...yours, ...AI_SCALE_PICKS.filter((pick) => pick.score !== min).map((pick) => ({ ...pick, label: String(pick.score) }))];
}

/** The bar of applied filters: a removable token for each, and Clear all. Returns null when there are none. */
export function appliedBar({ tokens, onClearAll }) {
  if (tokens.length === 0) return null;
  return el('div', { class: 'applied', role: 'group', 'aria-label': 'Applied filters' }, [
    el('span', { class: 'applied__label', text: 'Filters' }),
    tokens.map((token) =>
      el('button', { type: 'button', class: 'token', 'aria-label': `Remove filter: ${token.label}`, title: `Remove: ${token.label}`, on: { click: token.remove } }, [
        el('span', { text: token.label }),
        icon('close'),
      ]),
    ),
    el('button', { type: 'button', class: 'link-btn', style: { fontSize: 'var(--fs-xs)' }, on: { click: onClearAll } }, 'Clear all'),
  ]);
}
