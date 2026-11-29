// Empty and error states. An empty state names what to do next; an error card says what failed and offers Retry.

import { el, icon } from '../dom.js';
import { ROUTES } from '../router.js';
import { sites } from '../sites.js';
import { state } from '../state.js';

// The hue of an empty state's icon when it names none: a page's icon takes that page's hue (as in the sidebar), a search or a
// filter that left nothing takes the accent, and a check (all done) is green.
const ICON_HUES = { ...Object.fromEntries(ROUTES.map((route) => [route.icon, route.hue])), search: 'accent', filter: 'accent', check: 'green' };

/**
 * A centred message. `text` may be a string or a list of nodes and strings (so it can hold a <code> element); `actions` is a
 * list of buttons or links. `hue` tints the icon's roundel (a hue of tokens.css); without it the icon's own hue does, and an
 * icon with none leaves the roundel neutral.
 */
export function emptyState({ icon: iconName = 'info', hue, title, text, actions = [], className } = {}) {
  return el('div', { class: ['empty', className] }, [
    el('span', { class: 'empty__icon', 'aria-hidden': 'true', dataset: { hue: hue ?? ICON_HUES[iconName] } }, icon(iconName, { size: 22 })),
    title ? el('h2', { class: 'empty__title', text: title }) : null,
    text ? el('p', { class: 'empty__text' }, text) : null,
    actions.length > 0 ? el('div', { class: 'empty__actions' }, actions) : null,
  ]);
}

/**
 * The run command of a site, as nodes for an empty state's text: the site the switch shows (or `site`), or each site's under
 * All, never the bare `npm run apply`, which is Naukri's alone. A page that does not split by site passes 'all'.
 */
export function runCommands({ site = state.get('site') } = {}) {
  const known = sites();
  const one = site && site !== 'all';
  const shown = one ? known.filter((entry) => entry.id === site) : known;
  if (shown.length === 0) return [el('code', { text: one ? `npm run apply:${site}` : 'npm run apply:all' })];
  return shown.flatMap((entry, index) => [
    index === 0 ? null : index === shown.length - 1 ? ' or ' : ', ',
    el('code', { text: `npm run apply:${entry.id}` }),
  ]);
}

/** The empty state for a database with nothing in it yet, shared by the overview and the applications page. */
export function noApplicationsYet() {
  return emptyState({
    icon: 'applications',
    title: 'No applications yet',
    text: ['Run ', ...runCommands(), ' from the project folder; this page fills in as the run goes.'],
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
