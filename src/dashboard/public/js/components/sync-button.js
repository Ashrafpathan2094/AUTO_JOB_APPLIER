// A Sync button for a page to carry (an empty state, the health page): it starts the same sync as the one in the top bar and
// shows the same state while it runs, disabled and "Syncing" with an ellipsis.

import { el, icon } from '../dom.js';

const SYNCING = 'Syncing' + String.fromCharCode(0x2026);

export function syncButton(ctx, { variant } = {}) {
  const mark = icon('sync');
  const label = el('span', { text: 'Sync' });
  const control = el(
    'button',
    {
      type: 'button',
      class: ['btn', variant && 'btn--' + variant],
      title: 'Pull the latest statuses and profile performance from Naukri. A browser window opens for a few seconds.',
      on: { click: () => ctx.shell.sync.start() },
    },
    [mark, label],
  );
  const render = (on) => {
    control.disabled = on;
    label.textContent = on ? SYNCING : 'Sync';
    mark.classList.toggle('icon--spin', on);
  };
  render(ctx.shell.sync.syncing());
  ctx.shell.sync.watch(render, { signal: ctx.signal });
  return control;
}
