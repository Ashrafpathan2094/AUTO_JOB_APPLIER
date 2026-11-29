// Applications per day as an accent area, with recruiter actions per day as info bars behind it. Drawn with SVG at the
// container's pixel width, with gridlines, a hover band, a tooltip, and a hidden table with the same numbers.

import { svg, uid } from '../dom.js';
import { number } from '../format.js';
import { addHoverLayer, bandScale, createFrame, createNavigator, drawGrid, drawXLabels, hiddenTable, niceScale } from './common.js';

const MARGIN = { top: 12, right: 12, bottom: 28, left: 40 };

/**
 * `update({ points, areaName, barsName, barsColor, summary })` draws the chart; `barsColor` (a CSS value, the info colour by
 * default) fills the bars and their tooltip swatch. A point is `{ label, title, area, bars }`: `label` goes
 * under the axis, `title` heads the tooltip, `area` and `bars` are the two values.
 */
export function createAreaChart(container, { height = 260 } = {}) {
  const frame = createFrame(container, { height });
  const navigator = createNavigator(container, 'Chart. Use the left and right arrow keys to read each value.');
  const fadeId = uid('area-fade');
  let data = { points: [], areaName: 'Applications', barsName: 'Recruiter actions', barsColor: 'var(--info)', summary: '' };

  frame.setDraw(({ svg: canvas, width, height: drawHeight, tooltip }) => {
    const { points, areaName, barsName, barsColor = 'var(--info)' } = data;
    const plot = { left: MARGIN.left, right: width - MARGIN.right, top: MARGIN.top, bottom: drawHeight - MARGIN.bottom };
    const peak = Math.max(0, ...points.map((point) => Math.max(point.area, point.bars)));
    const scale = niceScale(peak, 4);
    const y = (value) => plot.bottom - (value / scale.max) * (plot.bottom - plot.top);
    const xs = bandScale(points.length, plot.left, plot.right);

    drawGrid(canvas, { plot, ticks: scale.ticks, y });

    const band = svg('rect', { class: 'chart__hover-band', y: plot.top, width: xs.band, height: plot.bottom - plot.top, visibility: 'hidden' });
    canvas.append(band);

    const barWidth = Math.max(2, Math.min(18, xs.band * 0.62));
    points.forEach((point, index) => {
      if (point.bars <= 0) return;
      canvas.append(svg('rect', { class: 'chart__bar chart__bar--info', x: xs.center(index) - barWidth / 2, y: y(point.bars), width: barWidth, height: y(0) - y(point.bars), rx: 2, style: { fill: barsColor } }));
    });

    const path = points.map((point, index) => `${index === 0 ? 'M' : 'L'}${xs.center(index).toFixed(1)} ${y(point.area).toFixed(1)}`).join(' ');
    if (points.length > 1) {
      // The area fades from the accent at the line to nothing at the baseline.
      const fade = svg('linearGradient', { id: fadeId, x1: '0', y1: '0', x2: '0', y2: '1' }, [
        svg('stop', { offset: '0%', style: { stopColor: 'var(--accent)', stopOpacity: '0.34' } }),
        svg('stop', { offset: '100%', style: { stopColor: 'var(--accent)', stopOpacity: '0.02' } }),
      ]);
      canvas.append(
        svg('defs', {}, fade),
        svg('path', { class: 'chart__area', d: `${path} L${xs.center(points.length - 1).toFixed(1)} ${y(0)} L${xs.center(0).toFixed(1)} ${y(0)} Z`, style: { fill: `url(#${fadeId})`, fillOpacity: '1' } }),
        svg('path', { class: 'chart__line', d: path }),
      );
    } else if (points.length === 1) {
      canvas.append(svg('line', { class: 'chart__line', x1: xs.center(0), x2: xs.center(0), y1: y(0), y2: y(points[0].area) }));
    }

    drawXLabels(canvas, { count: points.length, center: xs.center, plot, labelOf: (index) => points[index].label });
    if (peak === 0) {
      canvas.append(svg('text', { class: 'chart__empty', x: (plot.left + plot.right) / 2, y: (plot.top + plot.bottom) / 2, 'text-anchor': 'middle' }, 'Nothing in this period'));
    }

    const dot = svg('circle', { class: 'chart__dot', r: 4, visibility: 'hidden' });
    canvas.append(dot);

    const hide = () => {
      band.setAttribute('visibility', 'hidden');
      dot.setAttribute('visibility', 'hidden');
      tooltip.hide();
    };
    const show = (index, pointer) => {
      const point = points[index];
      const x = xs.center(index);
      band.setAttribute('x', x - xs.band / 2);
      band.setAttribute('visibility', 'visible');
      dot.setAttribute('cx', x);
      dot.setAttribute('cy', y(point.area));
      dot.setAttribute('visibility', 'visible');
      tooltip.show((pointer ?? { x }).x, (pointer ?? { y: plot.top + 28 }).y, {
        title: point.title,
        rows: [
          { label: areaName, value: number(point.area), color: 'var(--accent)' },
          { label: barsName, value: number(point.bars), color: barsColor },
        ],
      });
    };
    addHoverLayer(canvas, container, { plot, scale: xs, show, hide });
    navigator.count = points.length;
    navigator.show = show;
    navigator.hide = hide;
  });

  return {
    update(next) {
      data = next;
      const { points, areaName, barsName, summary } = data;
      const areaTotal = points.reduce((sum, point) => sum + point.area, 0);
      const barsTotal = points.reduce((sum, point) => sum + point.bars, 0);
      const busiest = points.reduce((best, point) => (point.area > (best?.area ?? -1) ? point : best), null);
      const busiestText = busiest && busiest.area > 0 ? `, the most on ${busiest.title} with ${number(busiest.area)}` : '';
      frame.setLabel(`${summary}: ${number(areaTotal)} ${areaName.toLowerCase()} in total${busiestText}; ${number(barsTotal)} ${barsName.toLowerCase()} in total.`);
      frame.setTable(hiddenTable({ caption: summary, headers: ['Period', areaName, barsName], rows: points.map((point) => [point.title, point.area, point.bars]) }));
      frame.redraw();
    },
    destroy: () => frame.destroy(),
  };
}
