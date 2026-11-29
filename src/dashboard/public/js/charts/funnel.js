// The funnel: one horizontal bar per step with its count, and between two bars the share of the step before that went on to
// the next. Drawn with SVG at the container's pixel width, with a tooltip and a hidden table.

import { svg } from '../dom.js';
import { number, percent, NO_VALUE } from '../format.js';
import { createFrame, hiddenTable } from './common.js';

const ROW = 32;
const GAP = 22;
const LABEL_WIDTH = 88;
const COUNT_WIDTH = 44;
const BAR = 16;

/**
 * `update({ steps, summary })` draws the funnel. A step is `{ label, count, rate, color }`: `rate` is the share (0 to 1) of the
 * step before it, and `color` (a CSS value such as "var(--stage-viewed)") fills its bar; without one the bar is the accent.
 */
export function createFunnel(container, { steps = 5 } = {}) {
  const height = steps * ROW + (steps - 1) * GAP;
  const frame = createFrame(container, { height });
  let data = { steps: [], summary: '' };

  frame.setDraw(({ svg: canvas, width, tooltip }) => {
    const list = data.steps;
    const trackLeft = LABEL_WIDTH + 8;
    const trackWidth = Math.max(40, width - trackLeft - COUNT_WIDTH - 8);
    const most = Math.max(1, ...list.map((step) => step.count));
    list.forEach((step, index) => {
      const top = index * (ROW + GAP);
      const middle = top + ROW / 2;
      const barTop = top + (ROW - BAR) / 2;
      canvas.append(
        svg('text', { class: 'funnel__label', x: 0, y: middle, 'dominant-baseline': 'middle' }, step.label),
        svg('rect', { class: 'funnel__track', x: trackLeft, y: barTop, width: trackWidth, height: BAR, rx: 4 }),
      );
      if (step.count > 0) {
        canvas.append(svg('rect', { class: 'funnel__bar', x: trackLeft, y: barTop, width: Math.max(4, (step.count / most) * trackWidth), height: BAR, rx: 4, style: step.color ? { fill: step.color } : {} }));
      }
      canvas.append(svg('text', { class: 'funnel__count', x: width, y: middle, 'text-anchor': 'end', 'dominant-baseline': 'middle' }, number(step.count)));
      if (index > 0) {
        canvas.append(
          svg('text', { class: 'funnel__rate', x: trackLeft, y: top - GAP / 2, 'dominant-baseline': 'middle' }, `\u2193 ${step.rate === null ? NO_VALUE : percent(step.rate)}`),
        );
      }
      const hit = svg('rect', { x: 0, y: top - (index > 0 ? GAP : 0), width, height: ROW + (index > 0 ? GAP : 0), fill: 'transparent' });
      hit.addEventListener('pointermove', (event) => {
        const box = container.getBoundingClientRect();
        const rows = [{ label: 'Applications', value: number(step.count), color: step.color ?? 'var(--accent)' }];
        if (index > 0) rows.push({ label: `Of ${list[index - 1].label.toLowerCase()}`, value: step.rate === null ? NO_VALUE : percent(step.rate) });
        if (index > 1 && list[0].count > 0) rows.push({ label: `Of ${list[0].label.toLowerCase()}`, value: percent(step.count / list[0].count) });
        tooltip.show(event.clientX - box.left, event.clientY - box.top, { title: step.label, rows });
      });
      hit.addEventListener('pointerleave', () => tooltip.hide());
      canvas.append(hit);
    });
  });

  return {
    update(next) {
      data = next;
      const { steps: list, summary } = data;
      const sentence = list.map((step, index) => `${number(step.count)} ${step.label.toLowerCase()}${index > 0 && step.rate !== null ? ` (${percent(step.rate)} of ${list[index - 1].label.toLowerCase()})` : ''}`).join('; ');
      frame.setLabel(`${summary}: ${sentence}.`);
      frame.setTable(
        hiddenTable({
          caption: summary,
          headers: ['Step', 'Applications', 'Share of the step before'],
          rows: list.map((step) => [step.label, step.count, step.rate === null ? NO_VALUE : percent(step.rate)]),
        }),
      );
      frame.redraw();
    },
    destroy: () => frame.destroy(),
  };
}
