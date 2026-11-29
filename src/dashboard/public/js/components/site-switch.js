// The site switch in the top bar: All first, then one button per site, each with its application count, as a row of toggle
// buttons. The choice is kept in state under `site`, and the pages that split by site read it from there.

import { el, keepFocus } from '../dom.js';
import { number } from '../format.js';
import { on, state } from '../state.js';
import { sites } from '../sites.js';

export function createSiteSwitch() {
  const root = el('div', { class: 'segmented site-switch', role: 'group', 'aria-label': 'Site' });
  let counts = null;

  // A count is null until it is known (the list from the server, or counts a page set): a button then shows no number at all,
  // where a zero would say the site has no applications.
  function entries() {
    const list = sites();
    const countOf = (site) =>
      counts !== null && typeof counts[site.id] === 'number' ? counts[site.id] : typeof site.applications === 'number' ? site.applications : null;
    const known = list.map(countOf);
    const total = known.every((count) => count !== null) ? known.reduce((sum, count) => sum + count, 0) : null;
    return [
      { id: 'all', name: 'All', count: total, title: 'Every site together' },
      ...list.map((site, index) => ({ id: site.id, name: site.name, count: known[index], title: `${site.name} only` })),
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
              title: entry.count === null ? entry.title : `${entry.title}: ${number(entry.count)} applications`,
              dataset: { site: entry.id },
              on: { click: () => state.set('site', entry.id) },
            },
            [
              // The site's own colour before its name, the same the chips and the run indicators use; All has none.
              entry.id === 'all' ? null : el('span', { class: `site-dot site-dot--${entry.id}`, 'aria-hidden': 'true' }),
              el('span', { text: entry.name }),
              entry.count === null ? null : el('span', { class: 'segmented__count', text: number(entry.count) }),
            ],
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
