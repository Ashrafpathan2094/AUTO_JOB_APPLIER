// A donut of shares with the total in the middle and a legend with counts and percentages. Hovering a slice or a legend row
// lifts that slice. A hidden table carries the same numbers.

import { el, svg } from '../dom.js';
import { number, percent } from '../format.js';
import { createTooltip, hiddenTable } from './common.js';

const GAP = 2.5;

/**
 * `update({ slices, centerLabel, summary })` draws the donut. A slice is `{ key, label, value, color }` where `color` is a CSS
 * value such as "var(--ok)". Slices with no value are left out of the ring but kept in the legend.
 */
export function createDonut(container, { size = 168, thickness = 22 } = {}) {
  container.classList.add('donut');
  const canvas = svg('svg', { class: 'donut__svg', viewBox: `0 0 ${size} ${size}`, width: size, height: size, role: 'img' });
  const figure = el('div', { class: 'donut__figure', style: { width: `${size}px`, height: `${size}px` } }, canvas);
  const tooltip = createTooltip(figure);
  figure.append(tooltip.root);
  const legend = el('ul', { class: 'donut__legend' });
  const data = el('div', { class: 'chart__data' });
  container.replaceChildren(figure, legend, data);

  const parts = new Map();

  function setActive(key) {
    container.classList.toggle('is-dim', key !== null);
    for (const [partKey, part] of parts) {
      part.slice?.classList.toggle('is-active', partKey === key);
      part.row.classList.toggle('is-active', partKey === key);
    }
  }

  return {
    update({ slices, centerLabel = 'applications', summary }) {
      const total = slices.reduce((sum, slice) => sum + slice.value, 0);
      const radius = (size - thickness) / 2 - 2;
      const circumference = 2 * Math.PI * radius;
      const centre = size / 2;
      canvas.replaceChildren();
      legend.replaceChildren();
      parts.clear();
      tooltip.hide();

      canvas.append(svg('circle', { class: 'donut__track', cx: centre, cy: centre, r: radius, 'stroke-width': thickness }));
      let offset = 0;
      const drawn = slices.filter((slice) => slice.value > 0);
      for (const slice of slices) {
        const share = total > 0 ? slice.value / total : 0;
        const row = el('li', { class: 'donut__row', on: { pointerenter: () => setActive(slice.key), pointerleave: () => setActive(null) } }, [
          el('span', { class: 'donut__swatch', style: { background: slice.color } }),
          el('span', { class: 'donut__label', title: slice.label, text: slice.label }),
          el('span', { class: 'donut__count num', text: number(slice.value) }),
          el('span', { class: 'donut__share num', text: percent(share) }),
        ]);
        legend.append(row);
        let sliceNode = null;
        if (slice.value > 0) {
          const length = share * circumference;
          const gap = drawn.length > 1 ? GAP : 0;
          sliceNode = svg('circle', {
            class: 'donut__slice',
            cx: centre,
            cy: centre,
            r: radius,
            'stroke-width': thickness,
            'stroke-dasharray': `${Math.max(0.5, length - gap)} ${circumference}`,
            'stroke-dashoffset': -offset,
            transform: `rotate(-90 ${centre} ${centre})`,
            style: { stroke: slice.color },
          });
          sliceNode.addEventListener('pointermove', (event) => {
            const box = figure.getBoundingClientRect();
            setActive(slice.key);
            tooltip.show(event.clientX - box.left, event.clientY - box.top, {
              title: slice.label,
              rows: [{ label: 'Share', value: `${number(slice.value)} \u00b7 ${percent(share)}`, color: slice.color }],
            });
          });
          sliceNode.addEventListener('pointerleave', () => {
            setActive(null);
            tooltip.hide();
          });
          canvas.append(sliceNode);
          offset += length;
        }
        parts.set(slice.key, { slice: sliceNode, row });
      }
      canvas.append(
        svg('text', { class: 'donut__total', x: centre, y: centre + 4, 'text-anchor': 'middle' }, number(total)),
        svg('text', { class: 'donut__caption', x: centre, y: centre + 22, 'text-anchor': 'middle' }, centerLabel),
      );

      canvas.setAttribute('aria-label', `${summary}: ${number(total)} in total. ${slices.map((slice) => `${slice.label} ${number(slice.value)}`).join(', ')}.`);
      data.replaceChildren(
        hiddenTable({ caption: summary, headers: ['Stage', 'Count', 'Share'], rows: slices.map((slice) => [slice.label, slice.value, percent(total > 0 ? slice.value / total : 0)]) }),
      );
    },
    destroy() {},
  };
}
