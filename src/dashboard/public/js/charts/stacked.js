// Columns stacked by part, with a line over them: the Overview's applications per day, by site, and the recruiter actions per
// day. Drawn with SVG at the container's pixel width, with gridlines, a hover band, a tooltip, keyboard reading, and a hidden
// table with the same numbers.

import { svg } from '../dom.js';
import { number } from '../format.js';
import { addHoverLayer, bandScale, createFrame, createNavigator, drawGrid, drawXLabels, hiddenTable, niceScale } from './common.js';

const MARGIN = { top: 12, right: 12, bottom: 28, left: 40 };
/** The gap between two parts of one column, so the parts read apart where their colours are close. */
const PART_GAP = 1.5;

/**
 * `update({ points, keys, lineName, lineColor, summary })` draws the chart. `keys` is the parts in stacking order, bottom first:
 * `{ key, label, color }`. A point is `{ label, title, parts: { [key]: value }, line }`: `label` goes under the axis, `title` heads
 * the tooltip, `line` is the line's value at that point. With `lineName: null` the chart has no line: no tooltip row, table column,
 * or total for it (a page that wants the figure puts it in each point's `title`).
 */
export function createStackedChart(container, { height = 260 } = {}) {
  const frame = createFrame(container, { height });
  const navigator = createNavigator(container, 'Chart. Use the left and right arrow keys to read each value.');
  let data = { points: [], keys: [], lineName: 'Line', lineColor: 'var(--c-blue)', summary: '' };

  const totalOf = (point) => data.keys.reduce((sum, key) => sum + (point.parts[key.key] ?? 0), 0);

  frame.setDraw(({ svg: canvas, width, height: drawHeight, tooltip }) => {
    const { points, keys, lineName, lineColor } = data;
    const plot = { left: MARGIN.left, right: width - MARGIN.right, top: MARGIN.top, bottom: drawHeight - MARGIN.bottom };
    const peak = Math.max(0, ...points.map((point) => Math.max(totalOf(point), point.line)));
    const scale = niceScale(peak, 4);
    const y = (value) => plot.bottom - (value / scale.max) * (plot.bottom - plot.top);
    const xs = bandScale(points.length, plot.left, plot.right);

    drawGrid(canvas, { plot, ticks: scale.ticks, y });
    const band = svg('rect', { class: 'chart__hover-band', y: plot.top, width: xs.band, height: plot.bottom - plot.top, rx: 4, visibility: 'hidden' });
    canvas.append(band);

    const barWidth = Math.max(3, Math.min(26, xs.band * 0.64));
    points.forEach((point, index) => {
      let base = 0;
      const drawn = keys.filter((key) => (point.parts[key.key] ?? 0) > 0);
      drawn.forEach((key, at) => {
        const value = point.parts[key.key];
        const top = y(base + value);
        const bottom = y(base) - (at > 0 ? PART_GAP : 0);
        canvas.append(
          svg('rect', {
            class: 'chart__bar',
            x: xs.center(index) - barWidth / 2,
            y: top,
            width: barWidth,
            height: Math.max(1, bottom - top),
            rx: Math.min(3, barWidth / 3),
            style: { fill: key.color },
          }),
        );
        base += value;
      });
    });

    if (points.length > 0 && points.some((point) => point.line > 0)) {
      const path = points.map((point, index) => `${index === 0 ? 'M' : 'L'}${xs.center(index).toFixed(1)} ${y(point.line).toFixed(1)}`).join(' ');
      canvas.append(svg('path', { class: 'chart__line chart__line--thin', d: path, style: { stroke: lineColor } }));
      points.forEach((point, index) => {
        if (point.line > 0) canvas.append(svg('circle', { class: 'chart__line-dot', cx: xs.center(index), cy: y(point.line), r: 2.5, style: { fill: lineColor } }));
      });
    }

    drawXLabels(canvas, { count: points.length, center: xs.center, plot, labelOf: (index) => points[index].label });
    if (peak === 0) {
      canvas.append(svg('text', { class: 'chart__empty', x: (plot.left + plot.right) / 2, y: (plot.top + plot.bottom) / 2, 'text-anchor': 'middle' }, 'Nothing in this period'));
    }

    const hide = () => {
      band.setAttribute('visibility', 'hidden');
      tooltip.hide();
    };
    const show = (index, pointer) => {
      const point = points[index];
      const x = xs.center(index);
      band.setAttribute('x', x - xs.band / 2);
      band.setAttribute('visibility', 'visible');
      const rows = [...keys].reverse().map((key) => ({ label: key.label, value: number(point.parts[key.key] ?? 0), color: key.color }));
      if (keys.length > 1) rows.push({ label: 'All', value: number(totalOf(point)) });
      if (lineName !== null) rows.push({ label: lineName, value: number(point.line), color: lineColor });
      tooltip.show((pointer ?? { x }).x, (pointer ?? { y: plot.top + 28 }).y, { title: point.title, rows });
    };
    addHoverLayer(canvas, container, { plot, scale: xs, show, hide });
    navigator.count = points.length;
    navigator.show = show;
    navigator.hide = hide;
  });

  return {
    update(next) {
      data = next;
      const { points, keys, lineName, summary } = data;
      const total = points.reduce((sum, point) => sum + totalOf(point), 0);
      const lineTotal = points.reduce((sum, point) => sum + point.line, 0);
      const bySite = keys.map((key) => `${key.label} ${number(points.reduce((sum, point) => sum + (point.parts[key.key] ?? 0), 0))}`).join(', ');
      frame.setLabel(`${summary}: ${number(total)} in total (${bySite})${lineName === null ? '.' : `; ${number(lineTotal)} ${lineName.toLowerCase()} in total.`}`);
      frame.setTable(
        hiddenTable({
          caption: summary,
          headers: ['Period', ...keys.map((key) => key.label), ...(lineName === null ? [] : [lineName])],
          rows: points.map((point) => [point.title, ...keys.map((key) => point.parts[key.key] ?? 0), ...(lineName === null ? [] : [point.line])]),
        }),
      );
      frame.redraw();
    },
    destroy: () => frame.destroy(),
  };
}
