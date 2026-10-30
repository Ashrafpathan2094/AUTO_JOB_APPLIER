// A bar chart of one series, with gridlines, a hover band, a tooltip, and a hidden table. A bar may carry its own colour (a CSS
// value such as "var(--ok)"), for a chart whose bars stand for different things.

import { svg } from '../dom.js';
import { number } from '../format.js';
import { addHoverLayer, bandScale, createFrame, createNavigator, drawGrid, drawXLabels, hiddenTable, niceScale } from './common.js';

const MARGIN = { top: 12, right: 12, bottom: 28, left: 40 };

/**
 * `update({ points, name, summary, color, formatValue })` draws the chart. A point is `{ label, title, value, color? }`: `label`
 * goes under the axis, `title` heads the tooltip. `formatValue` words a value for the tooltip (default: a number).
 */
export function createBarChart(container, { height = 220 } = {}) {
  const frame = createFrame(container, { height });
  const navigator = createNavigator(container, 'Chart. Use the left and right arrow keys to read each value.');
  let data = { points: [], name: 'Value', summary: '', color: 'var(--accent)', formatValue: number };

  frame.setDraw(({ svg: canvas, width, height: drawHeight, tooltip }) => {
    const { points, name, color, formatValue } = data;
    const plot = { left: MARGIN.left, right: width - MARGIN.right, top: MARGIN.top, bottom: drawHeight - MARGIN.bottom };
    const scale = niceScale(Math.max(0, ...points.map((point) => point.value)), 4);
    const y = (value) => plot.bottom - (value / scale.max) * (plot.bottom - plot.top);
    const xs = bandScale(points.length, plot.left, plot.right);
    drawGrid(canvas, { plot, ticks: scale.ticks, y });

    const band = svg('rect', { class: 'chart__hover-band', y: plot.top, width: xs.band, height: plot.bottom - plot.top, visibility: 'hidden' });
    canvas.append(band);
    const barWidth = Math.max(3, Math.min(40, xs.band * 0.6));
    points.forEach((point, index) => {
      if (point.value <= 0) return;
      canvas.append(
        svg('rect', {
          class: 'chart__bar',
          x: xs.center(index) - barWidth / 2,
          y: y(point.value),
          width: barWidth,
          height: y(0) - y(point.value),
          rx: 2,
          style: { fill: point.color ?? color },
        }),
      );
    });
    drawXLabels(canvas, { count: points.length, center: xs.center, plot, labelOf: (index) => points[index].label, minGap: 48 });

    const hide = () => {
      band.setAttribute('visibility', 'hidden');
      tooltip.hide();
    };
    const show = (index, pointer) => {
      const point = points[index];
      const x = xs.center(index);
      band.setAttribute('x', x - xs.band / 2);
      band.setAttribute('visibility', 'visible');
      tooltip.show((pointer ?? { x }).x, (pointer ?? { y: plot.top + 28 }).y, {
        title: point.title,
        rows: [{ label: name, value: formatValue(point.value), color: point.color ?? color }],
      });
    };
    addHoverLayer(canvas, container, { plot, scale: xs, show, hide });
    navigator.count = points.length;
    navigator.show = show;
    navigator.hide = hide;
  });

  return {
    update(next) {
      data = { color: 'var(--accent)', formatValue: number, ...next };
      const { points, name, summary, formatValue } = data;
      const total = points.reduce((sum, point) => sum + point.value, 0);
      frame.setLabel(`${summary}: ${number(total)} ${name.toLowerCase()} in total across ${points.length} ${points.length === 1 ? 'bar' : 'bars'}.`);
      frame.setTable(hiddenTable({ caption: summary, headers: ['Period', name], rows: points.map((point) => [point.title, formatValue(point.value)]) }));
      frame.redraw();
    },
    destroy: () => frame.destroy(),
  };
}
