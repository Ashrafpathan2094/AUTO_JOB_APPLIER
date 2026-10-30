// Placeholders sized like the content they stand in for, so nothing moves when the data arrives.

import { el } from '../dom.js';

/** A shimmering block. A number is pixels; a string is any CSS length. */
export function skeleton({ width = '100%', height = 16, shape } = {}) {
  const size = (value) => (typeof value === 'number' ? `${value}px` : value);
  return el('span', {
    class: ['skeleton', shape === 'pill' && 'skeleton--pill', shape === 'circle' && 'skeleton--circle'],
    'aria-hidden': 'true',
    style: { width: size(width), height: size(height) },
  });
}

/** Lines of text, the last one shorter. */
export function skeletonLines(count = 3, { height = 14, gap = 8 } = {}) {
  return el(
    'div',
    { 'aria-hidden': 'true', style: { display: 'flex', flexDirection: 'column', gap: `${gap}px` } },
    Array.from({ length: count }, (_, index) => skeleton({ height, width: index === count - 1 && count > 1 ? '60%' : '100%' })),
  );
}

/** A card with a title bar and a body of a fixed height. `flush` takes the body's padding away, as on a card that holds a list. */
export function skeletonCard({ height = 240, titleWidth = 180, flush = false } = {}) {
  return el('div', { class: ['card', flush && 'card--flush'], 'aria-hidden': 'true' }, [
    el('div', { class: 'card__header' }, skeleton({ width: titleWidth, height: 16 })),
    el('div', { class: 'card__body' }, skeleton({ height })),
  ]);
}
