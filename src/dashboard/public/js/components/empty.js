// Empty and error states. An empty state names what to do next; an error card says what failed and offers Retry.

import { el, icon } from '../dom.js';
import { sites } from '../sites.js';
import { state } from '../state.js';

/**
 * A centred message. `text` may be a string or a list of nodes and strings (so it can hold a <code> element); `actions` is a
 * list of buttons or links.
 */
export function emptyState({ icon: iconName = 'info', title, text, actions = [], className } = {}) {
  return el('div', { class: ['empty', className] }, [
    el('span', { class: 'empty__icon' }, icon(iconName, { size: 20 })),
    title ? el('h2', { class: 'empty__title', text: title }) : null,
    text ? el('p', { class: 'empty__text' }, text) : null,
    actions.length > 0 ? el('div', { class: 'empty__actions' }, actions) : null,
  ]);
}

/**
 * The empty state for a database with nothing in it yet, shared by the overview and the applications page. It names the run
 * command of the site the switch shows, or of every site under All.
 */
export function noApplicationsYet() {
  const chosen = state.get('site');
  const known = sites();
  const shown = chosen && chosen !== 'all' ? known.filter((site) => site.id === chosen) : known;
  const commands = shown.flatMap((site, index) => [
    index === 0 ? null : index === shown.length - 1 ? ' or ' : ', ',
    el('code', { text: `npm run apply:${site.id}` }),
  ]);
  return emptyState({
    icon: 'applications',
    title: 'No applications yet',
    text: ['Run ', ...(commands.length > 0 ? commands : [el('code', { text: 'npm run apply' })]), ' from the project folder; this page fills in as the run goes.'],
  });
}

/** An error in the region it happened in. Without `onRetry` there is no button. */
export function errorCard({ title = 'Could not load this', message, onRetry } = {}) {
  return el('div', { class: 'error-card', role: 'alert' }, [
    el('span', { class: 'error-card__icon' }, icon('warning')),
    el('div', { class: 'error-card__body' }, [
      el('div', { class: 'error-card__title', text: title }),
      message ? el('p', { class: 'error-card__text', text: message }) : null,
      onRetry
        ? el('div', { class: 'error-card__actions' }, el('button', { type: 'button', class: 'btn btn--sm', on: { click: onRetry } }, 'Retry'))
        : null,
    ]),
  ]);
}
