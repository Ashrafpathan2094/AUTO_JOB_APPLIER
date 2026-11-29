// A card: a header with a title (and, when the card is about something, an icon in that thing's hue), what goes beside the
// title at the right, and a body. The Overview, Health, and Visibility pages build their cards with it, so every card's header
// is the same.

import { el, icon } from '../dom.js';

/**
 * `title` is the heading's text. `icon` names an icon of icons.js and `hue` a hue of tokens.css (violet, blue, ...), drawn as
 * a tinted roundel before the title; with no `icon` there is none. The hue is the whole card's, so what is drawn in it (a bar
 * list's bars) takes it too. `aside` is a node, a string, or a list of them, at the
 * right of the header. `flush` takes the body's padding away, as on a card that holds a table or a list. `id` names the card
 * for `aria-labelledby`, and its title gets `<id>-title`. `body` is the content: a node, a string, or a list.
 */
export function card(title, { icon: iconName, hue, aside, flush = false, id, body, className } = {}) {
  const titleId = id ? `${id}-title` : undefined;
  return el('section', { class: ['card', flush && 'card--flush', className], id, 'aria-labelledby': titleId, dataset: { hue } }, [
    el('div', { class: 'card__header' }, [
      el('div', { class: 'card__heading' }, [
        iconName ? el('span', { class: 'card__icon', 'aria-hidden': 'true' }, icon(iconName)) : null,
        el('h2', { class: 'card__title', id: titleId, tabindex: id ? '-1' : undefined, text: title }),
      ]),
      aside ? el('div', { class: 'card__aside' }, aside) : null,
    ]),
    el('div', { class: 'card__body' }, body),
  ]);
}
