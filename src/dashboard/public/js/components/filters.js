// Filter chips that open a popover (a checkbox list for several values, radios for one), the bar of applied filters with
// removable tokens and Clear all, and the AI score filter's choices.

import { el, icon, uid } from '../dom.js';
import { optionRow } from './controls.js';
import { togglePopover } from './popover.js';

/**
 * A chip button that opens a popover. `build()` returns the popover's content. `setCount(n)` shows how many values are applied
 * (the chip turns accent and carries the number) or, with 0, goes back to plain.
 */
export function filterChip({ label, build }) {
  const count = el('span', { class: 'filter-chip__count', hidden: true });
  const button = el('button', { type: 'button', class: 'filter-chip', 'aria-haspopup': 'dialog', 'aria-expanded': 'false' }, [el('span', { text: label }), count, icon('chevron')]);
  button.addEventListener('click', () => togglePopover(button, build, { label: `Filter by ${label.toLowerCase()}` }));
  return {
    root: button,
    setCount(n) {
      count.hidden = n === 0;
      count.textContent = String(n);
      button.classList.toggle('is-active', n > 0);
      button.setAttribute('aria-label', n > 0 ? `${label}, ${n} applied` : label);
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

// The AI score filter of Applications and Skipped (the values of AI_SCORE_FILTERS in state.js), apart from Naukri's own match.
// `min` is AI_MATCH_MIN_SCORE as the list's answer carries it, or null before the first answer.

const yourScore = (min) => (Number.isInteger(min) ? ` (${min})` : '');
const AI_SCORE_WORDS = {
  pass: (min) => `At or above your score${yourScore(min)}`,
  below: (min) => `Below your score${yourScore(min)}`,
  85: () => '85 or more',
  70: () => '70 or more',
  none: () => 'Not scored',
};

/** The filter's choices as radios: any score (the value ''), then each choice. */
export function aiScoreOptions(min) {
  return [{ value: '', label: 'Any score' }, ...Object.entries(AI_SCORE_WORDS).map(([value, words]) => ({ value, label: words(min) }))];
}

/** A choice as the bar of applied filters names it: "AI score: 85 or more". */
export function aiScoreToken(value, min) {
  const words = AI_SCORE_WORDS[value]?.(min) ?? value;
  return `AI score: ${words.charAt(0).toLowerCase()}${words.slice(1)}`;
}

/**
 * The scores a choice keeps, as the API takes them: the least (`min`) and the most (`max`) score, and whether the job is scored
 * at all (`scored`); an empty object for any score. Null while a choice that goes by your score has no `min` to go by yet.
 */
export function aiScoreBounds(value, min) {
  if (value === 'pass' || value === 'below') {
    if (!Number.isInteger(min)) return null;
    if (value === 'pass') return { min };
    // No score is below 0: with your score at 0 nothing is kept, which the API reads as a scored job that is not scored.
    return min > 0 ? { max: min - 1 } : { min: 0, scored: false };
  }
  if (value === '85' || value === '70') return { min: Number(value) };
  if (value === 'none') return { scored: false };
  return {};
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
