// A KPI tile: a label, an icon on a roundel in the tile's hue, a big tabular value, the change since the previous period as a
// small chip (or a short caption when there is nothing to compare with), and a sparkline in the tile's hue. A tile can link
// somewhere or run an action, and one can carry a "?" that explains its figure.

import { el, icon } from '../dom.js';
import { sparkline } from './sparkline.js';
import { togglePopover } from './popover.js';

/**
 * `delta` is `{ text, direction, title, sr }` (see format.js `deltaOf`) or null. `caption` shows when there is no delta.
 * `help` is the sentence the "?" explains. `href` makes the tile a link, `onClick` makes it a button. `icon` names an icon of
 * icons.js and `hue` a hue of tokens.css (violet, blue, ...); a tile without a hue takes the accent. `grouped` drops the tile's
 * own border and shadow (and softens its glow), for a cell inside a card that holds several (the Overview's figures).
 */
export function kpiCard({ label, value, icon: iconName, hue, delta = null, caption = null, spark = null, sparkLabel, help = null, href, onClick, title, grouped = false }) {
  const interactive = href !== undefined || onClick !== undefined;
  const tag = href !== undefined ? 'a' : onClick !== undefined ? 'button' : 'div';

  let helpButton = null;
  if (help !== null && !interactive) {
    helpButton = el('button', { type: 'button', class: 'kpi__help', 'aria-label': `About ${label}`, 'aria-haspopup': 'dialog', 'aria-expanded': 'false', text: '?' });
    helpButton.addEventListener('click', () => togglePopover(helpButton, () => el('p', { class: 'popover__text', text: help }), { label: `About ${label}` }));
  }
  const labelNode = el('span', { class: 'kpi__label', title: help ?? undefined }, [el('span', { text: label }), helpButton]);

  const deltaNode = delta
    ? el('span', { class: ['kpi__delta', `kpi__delta--${delta.direction}`], title: delta.title }, [
        el('span', { 'aria-hidden': 'true', text: delta.text }),
        el('span', { class: 'sr-only', text: delta.sr ?? delta.text }),
      ])
    : el('span', { class: 'kpi__caption', title: caption?.title, text: caption?.text ?? '' });

  const card = el(tag, { class: ['kpi', grouped && 'kpi--grouped', interactive && 'kpi--link'], href, type: tag === 'button' ? 'button' : undefined, title, dataset: { hue } }, [
    el('div', { class: 'kpi__top' }, [labelNode, iconName ? el('span', { class: 'kpi__icon', 'aria-hidden': 'true' }, icon(iconName, { size: 17 })) : null]),
    el('div', { class: 'kpi__value num', text: value }),
    el('div', { class: 'kpi__foot' }, [deltaNode, spark ? sparkline(spark, { label: sparkLabel }) : null]),
  ]);
  if (onClick) card.addEventListener('click', onClick);
  return card;
}

/** The same tile with shimmering blocks, so the strip does not change size when the numbers arrive. */
export function kpiSkeleton({ grouped = false } = {}) {
  return el('div', { class: ['kpi', grouped && 'kpi--grouped', 'kpi--skeleton'], 'aria-hidden': 'true' }, [
    el('div', { class: 'kpi__top' }, [el('span', { class: 'skeleton', style: { width: '60%', height: '12px', marginTop: '4px' } }), el('span', { class: 'skeleton', style: { width: '32px', height: '32px', borderRadius: '10px' } })]),
    el('div', { class: 'kpi__value' }, el('span', { class: 'skeleton', style: { width: '45%', height: '28px', marginTop: '4px' } })),
    el('div', { class: 'kpi__foot' }, [el('span', { class: 'skeleton', style: { width: '30%', height: '12px' } }), el('span', { class: 'skeleton', style: { width: '64px', height: '20px' } })]),
  ]);
}
