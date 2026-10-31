// What every chart shares: a frame that redraws its SVG when its width changes, scales and gridlines, a tooltip that stays inside
// the chart, and the visually hidden table that carries the same numbers for assistive technology.

import { el, svg } from '../dom.js';
import { number } from '../format.js';

const STEP_MULTIPLIERS = [1, 2, 2.5, 3, 5];

/**
 * A round whole-number step and top for an axis from 0 to `max`, in three or `intervals` (four) steps: so four or five gridlines
 * with the baseline. Counts never get a fractional step: 2.5 only appears as 25, 250, and so on.
 */
export function niceScale(max, intervals = 4) {
  const fewest = intervals - 1;
  const lines = (count, step) => Array.from({ length: count + 1 }, (_, index) => index * step);
  if (!(max > 0)) return { step: 1, max: intervals, ticks: lines(intervals, 1) };
  for (let power = 0; power < 15; power += 1) {
    for (const multiplier of STEP_MULTIPLIERS) {
      const step = multiplier * 10 ** power;
      if (!Number.isInteger(step) || Math.ceil(max / step) > intervals) continue;
      const count = Math.max(fewest, Math.ceil(max / step));
      return { step, max: count * step, ticks: lines(count, step) };
    }
  }
  return { step: max, max, ticks: [0, max] };
}

/** 1200 as "1.2k", for axis labels. */
export function compact(value) {
  if (value >= 10_000) return `${Math.round(value / 1000)}k`;
  if (value >= 1000) return `${Math.round(value / 100) / 10}k`;
  return number(value);
}

/** Positions for `count` equal bands between `left` and `right`. */
export function bandScale(count, left, right) {
  const band = count > 0 ? (right - left) / count : 0;
  return {
    band,
    center: (index) => left + band * index + band / 2,
    indexAt: (x) => Math.max(0, Math.min(count - 1, Math.floor((x - left) / (band || 1)))),
  };
}

/** The tooltip: a positioned element whose content is set as text, kept inside the chart so it never clips at an edge. */
export function createTooltip(container) {
  const root = el('div', { class: 'chart__tooltip', role: 'presentation', hidden: true });
  return {
    root,
    /** `x` and `y` are the pointer in the container; `rows` is a list of `{ label, value, color }`. */
    show(x, y, { title, rows = [] }) {
      root.replaceChildren(
        el('div', { class: 'chart__tooltip-title', text: title }),
        ...rows.map((row) =>
          el('div', { class: 'chart__tooltip-row' }, [
            row.color ? el('span', { class: 'chart__swatch', style: { background: row.color } }) : null,
            el('span', { class: 'chart__tooltip-label', text: row.label }),
            el('span', { class: 'chart__tooltip-value num', text: row.value }),
          ]),
        ),
      );
      root.hidden = false;
      const width = root.offsetWidth;
      const height = root.offsetHeight;
      const room = { width: container.clientWidth, height: container.clientHeight };
      let left = x + 14;
      if (left + width > room.width) left = x - width - 14;
      left = Math.max(0, Math.min(left, room.width - width));
      const top = Math.max(0, Math.min(y - height / 2, room.height - height));
      root.style.left = `${left}px`;
      root.style.top = `${top}px`;
    },
    hide() {
      root.hidden = true;
    },
  };
}

/** A table for assistive technology only, with the numbers the chart draws. */
export function hiddenTable({ caption, headers, rows }) {
  return el('table', { class: 'sr-only' }, [
    el('caption', { text: caption }),
    el('thead', {}, el('tr', {}, headers.map((header) => el('th', { scope: 'col', text: header })))),
    el('tbody', {}, rows.map((row) => el('tr', {}, row.map((cell, index) => (index === 0 ? el('th', { scope: 'row', text: String(cell) }) : el('td', { text: String(cell) })))))),
  ]);
}

/**
 * The frame: the container gets an SVG, a tooltip, and a place for the hidden table. `draw({ svg, width, height, tooltip })` is
 * called on the first measure and whenever the container's width changes (a ResizeObserver, so the chart is drawn at its real
 * pixel width and its text is never scaled). Call `redraw()` after the data changes.
 */
export function createFrame(container, { height = 240 } = {}) {
  container.classList.add('chart');
  const canvas = svg('svg', { class: 'chart__svg', role: 'img', style: { height: `${height}px` } });
  const tooltip = createTooltip(container);
  const data = el('div', { class: 'chart__data' });
  container.replaceChildren(canvas, tooltip.root, data);

  let width = 0;
  let draw = () => {};

  function redraw() {
    if (width === 0) return;
    canvas.replaceChildren();
    canvas.setAttribute('viewBox', `0 0 ${width} ${height}`);
    tooltip.hide();
    draw({ svg: canvas, width, height, tooltip });
  }

  const observer = new ResizeObserver((entries) => {
    const next = Math.floor(entries[0].contentRect.width);
    if (next > 0 && next !== width) {
      width = next;
      redraw();
    }
  });
  observer.observe(container);

  return {
    svg: canvas,
    tooltip,
    redraw,
    setDraw(fn) {
      draw = fn;
      redraw();
    },
    setLabel(text) {
      canvas.setAttribute('aria-label', text);
    },
    setTable(table) {
      data.replaceChildren(table);
    },
    destroy() {
      observer.disconnect();
    },
  };
}

/** Horizontal gridlines, each with its value at the left. `y(value)` maps a value to a pixel row. */
export function drawGrid(canvas, { plot, ticks, y }) {
  const group = svg('g');
  for (const tick of ticks) {
    const row = Math.round(y(tick)) + 0.5;
    group.append(
      svg('line', { class: tick === 0 ? 'chart__grid chart__grid--base' : 'chart__grid', x1: plot.left, x2: plot.right, y1: row, y2: row }),
      svg('text', { class: 'chart__tick', x: plot.left - 8, y: row, 'text-anchor': 'end', 'dominant-baseline': 'middle' }, compact(tick)),
    );
  }
  canvas.append(group);
}

/**
 * Labels under the bands, thinned so they never touch, counted back from the newest so the last one is always there. A label is
 * centred on its band; the newest band of a long range is so near the edge that half the label would stick out of the drawing,
 * so it ends at the edge instead.
 */
export function drawXLabels(canvas, { count, center, plot, labelOf, minGap = 60 }) {
  const fit = Math.max(1, Math.floor((plot.right - plot.left) / minGap));
  const step = Math.max(1, Math.ceil(count / fit));
  const group = svg('g');
  for (let index = count - 1; index >= 0; index -= step) {
    group.append(svg('text', { class: 'chart__tick', x: center(index), y: plot.bottom + 18, 'text-anchor': 'middle' }, labelOf(index)));
  }
  canvas.append(group);
  const edge = canvas.viewBox.baseVal.width;
  for (const text of group.children) {
    const box = text.getBBox();
    if (box.width > 0 && box.x + box.width > edge) {
      text.setAttribute('text-anchor', 'end');
      text.setAttribute('x', edge);
    }
  }
}

/**
 * Makes the container reachable by keyboard and returns what a chart sets on every draw (`count`, `show`, `hide`): Left and
 * Right (and Home and End) move through the bands and call `show(index)`, Escape and leaving the chart call `hide`.
 */
export function createNavigator(container, description) {
  const nav = { count: 0, index: -1, show: () => {}, hide: () => {} };
  container.setAttribute('tabindex', '0');
  container.setAttribute('role', 'group');
  container.setAttribute('aria-label', description);
  container.addEventListener('keydown', (event) => {
    if (nav.count === 0) return;
    let next = nav.index;
    if (event.key === 'ArrowRight') next = nav.index < 0 ? 0 : Math.min(nav.count - 1, nav.index + 1);
    else if (event.key === 'ArrowLeft') next = nav.index < 0 ? nav.count - 1 : Math.max(0, nav.index - 1);
    else if (event.key === 'Home') next = 0;
    else if (event.key === 'End') next = nav.count - 1;
    else if (event.key === 'Escape') {
      nav.index = -1;
      nav.hide();
      return;
    } else return;
    event.preventDefault();
    nav.index = next;
    nav.show(next, null);
  });
  container.addEventListener('blur', () => {
    nav.index = -1;
    nav.hide();
  });
  return nav;
}

/** A transparent layer over the plot that reports the band under the pointer. */
export function addHoverLayer(canvas, container, { plot, scale, show, hide }) {
  const layer = svg('rect', { x: plot.left, y: plot.top, width: plot.right - plot.left, height: plot.bottom - plot.top, fill: 'transparent' });
  const local = (event) => {
    const box = container.getBoundingClientRect();
    return { x: event.clientX - box.left, y: event.clientY - box.top };
  };
  layer.addEventListener('pointermove', (event) => {
    const pointer = local(event);
    show(scale.indexAt(pointer.x), pointer);
  });
  layer.addEventListener('pointerleave', hide);
  canvas.append(layer);
}

/** A legend: a swatch and a name for each series. */
export function legend(items) {
  return el(
    'ul',
    { class: 'legend' },
    items.map((item) => el('li', { class: 'legend__item' }, [el('span', { class: 'legend__swatch', style: { background: item.color } }), item.label])),
  );
}
