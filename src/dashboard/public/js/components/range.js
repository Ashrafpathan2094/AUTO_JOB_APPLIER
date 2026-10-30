// The date range control in the top bar: 7d, 30d, 90d, All, and Custom (two date inputs in a popover). The choice is kept in
// state and every page that takes a range reads it from there.

import { el } from '../dom.js';
import { addDays, dayKey, daysBetween, parseDay } from '../format.js';
import { rangeLabel, rangeParams, state } from '../state.js';
import { closePopover, togglePopover } from './popover.js';

const PRESETS = [
  { key: '7d', text: '7d', title: 'Last 7 days' },
  { key: '30d', text: '30d', title: 'Last 30 days' },
  { key: '90d', text: '90d', title: 'Last 90 days' },
  { key: 'all', text: 'All', title: 'All time' },
];
const MAX_DAYS = 3660;

export function createRangeControl() {
  const buttons = new Map();
  const root = el('div', { class: 'segmented', role: 'group', 'aria-label': 'Date range' });

  for (const preset of PRESETS) {
    const button = el(
      'button',
      {
        type: 'button',
        class: 'segmented__btn',
        title: preset.title,
        'aria-pressed': 'false',
        on: { click: () => state.set('range', { preset: preset.key, from: null, to: null }) },
      },
      preset.text,
    );
    buttons.set(preset.key, button);
    root.append(button);
  }

  const custom = el(
    'button',
    { type: 'button', class: 'segmented__btn', 'aria-pressed': 'false', 'aria-haspopup': 'dialog', 'aria-expanded': 'false', title: 'Pick a start and an end date' },
    'Custom',
  );
  buttons.set('custom', custom);
  root.append(custom);

  function buildForm() {
    const current = rangeParams();
    const today = dayKey();
    const from = el('input', { type: 'date', class: 'input', id: 'range-from', value: current.from ?? addDays(today, -29), max: today });
    const to = el('input', { type: 'date', class: 'input', id: 'range-to', value: current.to ?? today });
    const message = el('p', { class: 'option-empty', role: 'alert' });
    const apply = () => {
      const start = parseDay(from.value);
      const end = parseDay(to.value);
      if (start === null || end === null) {
        message.textContent = 'Pick both a start and an end date.';
      } else if (from.value > to.value) {
        message.textContent = 'The start date must not be after the end date.';
      } else if (daysBetween(from.value, to.value) + 1 > MAX_DAYS) {
        message.textContent = `The range can cover at most ${MAX_DAYS} days.`;
      } else {
        state.set('range', { preset: 'custom', from: from.value, to: to.value });
        closePopover({ restoreFocus: true });
      }
    };
    return [
      el('form', { class: 'popover__body', style: { display: 'flex', flexDirection: 'column', gap: '12px' }, on: { submit: (event) => { event.preventDefault(); apply(); } } }, [
        el('div', { class: 'field' }, [el('label', { class: 'field__label', for: 'range-from', text: 'From' }), from]),
        el('div', { class: 'field' }, [el('label', { class: 'field__label', for: 'range-to', text: 'To' }), to]),
        message,
        el('div', { style: { display: 'flex', justifyContent: 'flex-end', gap: '8px' } }, [
          el('button', { type: 'button', class: 'btn btn--sm', on: { click: () => closePopover({ restoreFocus: true }) } }, 'Cancel'),
          el('button', { type: 'submit', class: 'btn btn--sm btn--primary' }, 'Apply'),
        ]),
      ]),
    ];
  }

  custom.addEventListener('click', () => togglePopover(custom, buildForm, { label: 'Custom date range', align: 'end' }));

  function render() {
    const range = state.get('range');
    for (const [key, button] of buttons) button.setAttribute('aria-pressed', String(range.preset === key));
    custom.textContent = range.preset === 'custom' ? rangeLabel(range) : 'Custom';
  }
  state.subscribe('range', render);
  render();

  return {
    root,
    setVisible(visible) {
      root.hidden = !visible;
      if (!visible) closePopover();
    },
  };
}
