// A Sync button for a page to carry (an empty state, the health page, a site's block): it starts the same sync as the menu in
// the top bar, for one site or for every site ('all'), and shows the same state while it runs, disabled and "Syncing" with an
// ellipsis. A site's button is also disabled while a run of that site is going, since both would use its saved browser.

import { el, icon } from '../dom.js';
import { siteName } from '../sites.js';

const SYNCING = 'Syncing' + String.fromCharCode(0x2026);

export function syncButton(ctx, { variant, site = 'all' } = {}) {
  const sync = ctx.shell.sync;
  const one = site !== 'all';
  const name = one ? siteName(site) : null;
  const text = one ? `Sync ${name}` : 'Sync';
  const mark = icon('sync');
  const label = el('span', { text });
  const control = el(
    'button',
    {
      type: 'button',
      class: ['btn', variant && 'btn--' + variant],
      title: one
        ? `Pull the latest statuses from ${name}. A browser window opens for a few seconds.`
        : 'Pull the latest statuses from every site. A browser window opens for a few seconds for each.',
      on: { click: () => sync.start(site) },
    },
    [mark, label],
  );
  const render = () => {
    const on = one ? sync.syncing(site) : sync.syncing();
    control.disabled = on || (one && sync.running?.(site) === true);
    label.textContent = on ? SYNCING : text;
    mark.classList.toggle('icon--spin', on);
  };
  render();
  sync.watch(render, { signal: ctx.signal });
  return control;
}
