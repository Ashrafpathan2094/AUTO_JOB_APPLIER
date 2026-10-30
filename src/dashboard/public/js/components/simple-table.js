// A small read-only table for a card (the providers, the data files): the same look as the data table, with no sorting, no row
// focus, and no hidden columns.

import { el } from '../dom.js';

/**
 * `columns` is a list of `{ label, width, render(row), className }`; a column with no `width` takes what is left. `caption` names
 * the table for assistive technology.
 */
export function simpleTable({ caption, columns, rows }) {
  const head = el('tr', {}, columns.map((column) => el('th', { scope: 'col', class: column.className, text: column.label })));
  const body = rows.map((row) => el('tr', {}, columns.map((column) => el('td', { class: column.className }, column.render(row)))));
  return el('table', { class: 'table table--static' }, [
    el('caption', { class: 'sr-only', text: caption }),
    el('colgroup', {}, columns.map((column) => el('col', { style: column.width ? { width: column.width + 'px' } : {} }))),
    el('thead', {}, head),
    el('tbody', {}, body),
  ]);
}
