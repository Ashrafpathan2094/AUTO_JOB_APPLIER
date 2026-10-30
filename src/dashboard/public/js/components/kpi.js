// A KPI card: a label, a big tabular value, the change since the previous period (or a short caption when there is nothing to
// compare with), and a sparkline. A card can link somewhere or run an action, and one can carry a "?" that explains its figure.

import { el } from '../dom.js';
import { sparkline } from './sparkline.js';
import { togglePopover } from './popover.js';

/**
 * `delta` is `{ text, direction, title, sr }` (see format.js `deltaOf`) or null. `caption` shows when there is no delta.
 * `help` is the sentence the "?" explains. `href` makes the card a link, `onClick` makes it a button.
 */
export function kpiCard({ label, value, delta = null, caption = null, spark = null, sparkLabel, help = null, href, onClick, title }) {
  const interactive = href !== undefined || onClick !== undefined;
  const tag = href !== undefined ? 'a' : onClick !== undefined ? 'button' : 'div';

  const labelNode = el('span', { class: 'kpi__label', title: help ?? undefined, text: label });
  let helpButton = null;
  if (help !== null && !interactive) {
    helpButton = el('button', { type: 'button', class: 'kpi__help', 'aria-label': `About ${label}`, 'aria-haspopup': 'dialog', 'aria-expanded': 'false', text: '?' });
    helpButton.addEventListener('click', () => togglePopover(helpButton, () => el('p', { class: 'popover__text', text: help }), { label: `About ${label}` }));
  }

  const deltaNode = delta
    ? el('span', { class: ['kpi__delta', `kpi__delta--${delta.direction}`], title: delta.title }, [
        el('span', { 'aria-hidden': 'true', text: delta.text }),
        el('span', { class: 'sr-only', text: delta.sr ?? delta.text }),
      ])
    : el('span', { class: 'kpi__caption', title: caption?.title, text: caption?.text ?? '' });

  const card = el(tag, { class: ['kpi', interactive && 'kpi--link'], href, type: tag === 'button' ? 'button' : undefined, title }, [
    el('div', { class: 'kpi__top' }, [labelNode, helpButton]),
    el('div', { class: 'kpi__value num', text: value }),
    el('div', { class: 'kpi__foot' }, [deltaNode, spark ? sparkline(spark, { label: sparkLabel }) : null]),
  ]);
  if (onClick) card.addEventListener('click', onClick);
  return card;
}

/** The same card with shimmering blocks, so the strip does not change size when the numbers arrive. */
export function kpiSkeleton() {
  return el('div', { class: 'kpi kpi--skeleton', 'aria-hidden': 'true' }, [
    el('div', { class: 'kpi__top' }, el('span', { class: 'skeleton', style: { width: '70%', height: '12px' } })),
    el('div', { class: 'kpi__value' }, el('span', { class: 'skeleton', style: { width: '45%', height: '24px', marginTop: '4px' } })),
    el('div', { class: 'kpi__foot' }, [el('span', { class: 'skeleton', style: { width: '30%', height: '12px' } }), el('span', { class: 'skeleton', style: { width: '64px', height: '20px' } })]),
  ]);
}
