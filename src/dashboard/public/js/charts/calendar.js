// The hunt calendar: the applications of the last 26 weeks as a grid of small cells, one per day, Monday on top, a week to a
// column. A cell's colour is its level on a five-step ramp; the cells are buttons, the grid is one tab stop, and the arrow keys
// move between days. Plain DOM and CSS (the colours are the --heat tokens); nothing here touches the document at import time.

import { el } from '../dom.js';
import { formatDay, parseDay, plural } from '../format.js';

const WEEK = 7;
/** Month names over a column need room: two labels are never closer than this many columns. */
const MONTH_GAP = 3;
/** How long the first-load sweep of the cells takes, in all; each cell fades in over FADE_MS, starting its column's share later. */
const SWEEP_MS = 400;
const FADE_MS = 160;
const ROWS = [
  [0, 'Mon'],
  [2, 'Wed'],
  [4, 'Fri'],
];
const MONTH = new Intl.DateTimeFormat(undefined, { month: 'short' });

/** The value at a share (0 to 1) of a sorted list, between its neighbours. */
function percentileOf(sorted, share) {
  const at = (sorted.length - 1) * share;
  const low = Math.floor(at);
  const high = Math.ceil(at);
  return sorted[low] + (sorted[high] - sorted[low]) * (at - low);
}

/**
 * The level of each count, 0 to 4: 0 is no applications; 1 to 4 split at the quartiles of the distinct non-zero counts shown,
 * rounded up, and the highest count is always level 4. Counting each value once keeps a run of days at the daily limit from
 * pulling the edges down to the palest step, and one busy day among quiet ones does not turn the rest pale either.
 */
export function levelsOf(counts) {
  const distinct = [...new Set(counts.filter((count) => count > 0))].sort((a, b) => a - b);
  if (distinct.length === 0) return counts.map(() => 0);
  const top = distinct[distinct.length - 1];
  const edges = [0.25, 0.5, 0.75].map((share) => Math.ceil(percentileOf(distinct, share)));
  return counts.map((count) => (count <= 0 ? 0 : count >= top ? 4 : count <= edges[0] ? 1 : count <= edges[1] ? 2 : count <= edges[2] ? 3 : 4));
}

/**
 * The streaks in `days` (`[{ day, count }]`, consecutive calendar days, oldest first): a streak day has at least one
 * application. `current` counts back from `today`, or from the day before while today has none yet; `longest` and `best` (the
 * busiest day, the latest of equals; null when no day has an application) are over all of `days`.
 */
export function streaks(days, today) {
  let longest = 0;
  let run = 0;
  let best = null;
  for (const entry of days) {
    run = entry.count >= 1 ? run + 1 : 0;
    if (run > longest) longest = run;
    if (entry.count >= 1 && (best === null || entry.count >= best.count)) best = { day: entry.day, count: entry.count };
  }
  let current = 0;
  let at = days.findIndex((entry) => entry.day === today);
  if (at !== -1 && days[at].count < 1) at -= 1;
  while (at >= 0 && days[at].count >= 1) {
    current += 1;
    at -= 1;
  }
  return { current, longest, best };
}

/** The label of a day's cell and its tooltip: "Sat 7 Nov: 72 applications". */
export function cellName(entry) {
  return `${formatDay(entry.day, { weekday: true })}: ${plural(entry.count, 'application')}`;
}

/** The month names over the columns: the column whose week starts a new month, left out when it would crowd the one before. */
function monthLabels(days) {
  const labels = [];
  let last = null;
  for (let at = 0; at < days.length; at += WEEK) {
    const date = parseDay(days[at].day);
    if (date === null) continue;
    const key = date.getFullYear() * 12 + date.getMonth();
    if (key !== last) labels.push({ column: at / WEEK, name: MONTH.format(date) });
    last = key;
  }
  // The first column is named only when the next name is far enough off.
  return labels.filter((label, index) => index === labels.length - 1 || labels[index + 1].column - label.column >= MONTH_GAP);
}

/**
 * `createCalendar(container, { onDay })`; `update({ from, days, today, animate })` draws `days` (`[{ day, count }]`, from the
 * Monday `from` to today, oldest first: entry i sits in column floor(i / 7), row i % 7). `animate` sweeps the cells in once,
 * column by column. `onDay(day)` runs when a cell is pressed. Under the grid, at the left of the legend, a line names the day under the
 * keyboard focus or the pointer (the cell's name again, hidden from screen readers, who already have it).
 */
export function createCalendar(container, { onDay } = {}) {
  let cells = [];
  let current = 0;

  function focusCell(index) {
    const next = Math.max(0, Math.min(cells.length - 1, index));
    cells[current]?.setAttribute('tabindex', '-1');
    current = next;
    cells[next].setAttribute('tabindex', '0');
    cells[next].focus();
  }

  function onKey(event) {
    if (event.altKey || event.ctrlKey || event.metaKey) return;
    const moves = { ArrowLeft: -WEEK, ArrowRight: WEEK, ArrowUp: -1, ArrowDown: 1, Home: -current, End: cells.length };
    if (!(event.key in moves)) return;
    event.preventDefault();
    focusCell(current + moves[event.key]);
  }

  function update({ days, today, animate = false }) {
    const list = Array.isArray(days) ? days : [];
    const levels = levelsOf(list.map((entry) => entry.count));
    const dayLine = el('span', { class: 'hunt__day' });
    let hovered = null;
    let focused = null;
    const showDay = () => {
      const at = hovered ?? focused;
      dayLine.textContent = at === null ? '' : cellName(list[at]);
    };
    const columns = Math.ceil(list.length / WEEK);
    cells = list.map((entry, index) => {
      const name = cellName(entry);
      const cell = el('button', {
        type: 'button',
        class: ['hunt__cell', entry.day === today && 'hunt__cell--today', animate && 'hunt__cell--in'],
        tabindex: '-1',
        title: name,
        'aria-label': name,
        'aria-current': entry.day === today ? 'date' : undefined,
        dataset: { level: levels[index], day: entry.day },
        style: animate ? { animationDelay: `${Math.round((Math.floor(index / WEEK) / Math.max(1, columns)) * (SWEEP_MS - FADE_MS))}ms` } : {},
        on: {
          click: () => onDay?.(entry.day),
          focus: () => {
            cells[current]?.setAttribute('tabindex', '-1');
            current = index;
            cell.setAttribute('tabindex', '0');
            focused = index;
            showDay();
          },
          blur: () => {
            focused = null;
            showDay();
          },
          pointerenter: () => {
            hovered = index;
            showDay();
          },
          pointerleave: () => {
            hovered = null;
            showDay();
          },
        },
      });
      return cell;
    });
    current = Math.max(0, list.findIndex((entry) => entry.day === today));
    if (cells.length > 0) cells[current].setAttribute('tabindex', '0');

    const swatch = (level) => el('span', { class: 'hunt__cell hunt__cell--swatch', dataset: { level }, 'aria-hidden': 'true' });
    container.replaceChildren(
      el('div', { class: 'hunt', style: { '--hunt-columns': columns } }, [
        el('div', { class: 'hunt__rows', 'aria-hidden': 'true' }, ROWS.map(([row, name]) => el('span', { class: 'hunt__row-name', style: { gridRow: row + 1 }, text: name }))),
        el('div', { class: 'hunt__scroll' }, [
          el('div', { class: 'hunt__months', 'aria-hidden': 'true' }, monthLabels(list).map((label) => el('span', { class: 'hunt__month', style: { gridColumn: label.column + 1 }, text: label.name }))),
          el(
            'div',
            { class: 'hunt__grid', role: 'group', 'aria-label': 'Applications per day, the last 26 weeks. Arrow keys move between days.', on: { keydown: onKey } },
            list.length === 0 ? [el('span', { class: 'hunt__none', text: 'No days to show yet.' })] : cells,
          ),
        ]),
      ]),
      el('div', { class: 'hunt__legend', 'aria-hidden': 'true' }, [
        dayLine,
        el('span', { class: 'hunt__ramp' }, [el('span', { text: 'Less' }), [0, 1, 2, 3, 4].map(swatch), el('span', { text: 'More' })]),
      ]),
    );
  }

  return {
    update,
    destroy() {
      cells = [];
      container.replaceChildren();
    },
  };
}
