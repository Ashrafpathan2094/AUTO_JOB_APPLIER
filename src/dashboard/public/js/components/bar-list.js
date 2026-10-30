// A list of horizontal bars: a label, a track with a fill, and the value as text. The fill only repeats the number beside it, so the
// list reads the same without it. The rows share their columns, so every bar starts and ends in the same place.

import { el } from '../dom.js';

/**
 * `items` is a list of `{ label, title, fraction, display, tone, note }`: `label` is text or a node, `fraction` is the fill from 0
 * to 1, `display` is the value as text, `tone` colours the fill (accent by default, or ok, warn, danger, info), and `note` is a
 * small line after the value (a node or text). `label` names the list for assistive technology.
 */
export function barList({ items, label, className }) {
  const rows = items.map((item) => {
    const share = Math.max(0, Math.min(1, Number.isFinite(item.fraction) ? item.fraction : 0));
    return el('li', { class: 'bar-list__row' }, [
      el('span', { class: 'bar-list__label', title: item.title }, item.label),
      el('span', { class: 'bar-list__track', 'aria-hidden': 'true' }, el('span', { class: ['bar-list__fill', item.tone && 'bar-list__fill--' + item.tone], style: { width: share * 100 + '%' } })),
      el('span', { class: 'bar-list__value' }, [el('span', { class: 'num', text: item.display }), item.note ? el('span', { class: 'bar-list__note' }, item.note) : null]),
    ]);
  });
  return el('ul', { class: ['bar-list', className], 'aria-label': label }, rows);
}
