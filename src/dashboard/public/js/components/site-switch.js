// The site switch in the top bar: All first, then one button per site, each with its application count, as a row of toggle
// buttons. The choice is kept in state under `site`, and the pages that split by site read it from there.

import { el, keepFocus } from '../dom.js';
import { number } from '../format.js';
import { on, state } from '../state.js';
import { sites } from '../sites.js';

export function createSiteSwitch() {
  const root = el('div', { class: 'segmented site-switch', role: 'group', 'aria-label': 'Site' });
  let counts = null;

  function entries() {
    const list = sites();
    const countOf = (site) => (counts !== null && typeof counts[site.id] === 'number' ? counts[site.id] : (site.applications ?? 0));
    const total = list.reduce((sum, site) => sum + countOf(site), 0);
    return [
      { id: 'all', name: 'All', count: total, title: 'Every site together' },
      ...list.map((site) => ({ id: site.id, name: site.name, count: countOf(site), title: `${site.name} only` })),
    ];
  }

  function render() {
    const current = state.get('site');
    keepFocus(root, () =>
      root.replaceChildren(
        ...entries().map((entry) =>
          el(
            'button',
            {
              type: 'button',
              class: 'segmented__btn',
              'aria-pressed': String(entry.id === current),
              title: `${entry.title}: ${number(entry.count)} applications`,
              dataset: { site: entry.id },
              on: { click: () => state.set('site', entry.id) },
            },
            [el('span', { text: entry.name }), el('span', { class: 'segmented__count', text: number(entry.count) })],
          ),
        ),
      ),
    );
  }

  state.subscribe('site', render);
  on('sites', render);
  render();

  return {
    root,
    setVisible(visible) {
      root.hidden = !visible;
    },
    /** Application counts by site id, when a page knows better than the list (null goes back to the list's own). */
    setCounts(next) {
      counts = next === null || next === undefined ? null : { ...next };
      render();
    },
  };
}
