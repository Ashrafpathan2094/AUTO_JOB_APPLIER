// Small builders for the controls every page uses, so a button or a select looks and behaves the same everywhere.

import { el, icon } from '../dom.js';

/** A text button, optionally with an icon. `variant` is primary, ghost, or none. */
export function button({ text, iconName, variant, small = false, onClick, label, disabled = false, className, title, type = 'button' } = {}) {
  return el(
    'button',
    {
      type,
      class: ['btn', variant && `btn--${variant}`, small && 'btn--sm', className],
      'aria-label': label,
      title,
      disabled,
      on: onClick ? { click: onClick } : undefined,
    },
    [iconName ? icon(iconName) : null, text ? el('span', { text }) : null],
  );
}

/** A square icon-only button. `label` is required: it is the accessible name and the tooltip. */
export function iconButton({ iconName, label, onClick, pressed, className, small = false, title }) {
  return el(
    'button',
    {
      type: 'button',
      class: ['icon-btn', small && 'icon-btn--sm', className],
      'aria-label': label,
      'aria-pressed': pressed === undefined ? undefined : String(pressed),
      title: title ?? label,
      on: onClick ? { click: onClick } : undefined,
    },
    icon(iconName),
  );
}

/**
 * A native select with its own arrow. `options` is a list of `{ value, label, disabled }`. Returns the wrapper; the select is
 * `wrapper.querySelector('select')`.
 */
export function selectControl({ options, value, label, onChange, small = false, className, title, id }) {
  const select = el(
    'select',
    { id, 'aria-label': label, title, on: onChange ? { change: (event) => onChange(event.target.value, event) } : undefined },
    options.map((option) => el('option', { value: option.value, disabled: option.disabled === true, selected: option.value === value }, option.label)),
  );
  if (value !== undefined) select.value = value;
  return el('span', { class: ['select', small && 'select--sm', className] }, [select, icon('chevron')]);
}

/** A labelled checkbox or radio row for a popover list. */
export function optionRow({ type = 'checkbox', name, value, label, count, checked = false, onChange }) {
  const input = el('input', { type, name, value, checked, on: onChange ? { change: (event) => onChange(event.target.checked, event) } : undefined });
  return el('label', { class: 'option' }, [
    input,
    el('span', { class: 'option__label', title: label, text: label }),
    count === undefined ? null : el('span', { class: 'option__count num', text: String(count) }),
  ]);
}
