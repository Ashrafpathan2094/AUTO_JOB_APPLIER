// The command palette: one box to go to any page, do any of the dashboard's actions, or open an application by its words.
// Ctrl K (Cmd K on a Mac) opens it anywhere, the sidebar's Search or jump to opens it, and / opens it on a page that has no search
// box of its own (on one that has, / goes to that box). Up and Down move, Enter opens, Escape closes. It is a combobox over a
// listbox, so a screen reader follows the item chosen. Application titles and companies reach the page as text only.

import { api, createLoader, isAbort } from '../api.js';
import { el, icon, isTypingTarget, uid } from '../dom.js';
import { ROUTES } from '../router.js';
import { siteName } from '../sites.js';
import { state } from '../state.js';
import { monogram } from './chip.js';
import { closePopover } from './popover.js';
import { GO } from './shortcuts.js';
import { syncSites } from './sync.js';
import { currentTheme, toggleTheme } from './theme.js';

const SEARCH_DELAY_MS = 180;
const MIN_SEARCH = 2;
const RESULTS = 6;
const NARROW = window.matchMedia('(max-width: 1100px)');
const LEFT_QUOTE = '“';
const RIGHT_QUOTE = '”';

/** Every word of the query is in the text, whatever its case. */
const matches = (text, words) => words.every((word) => text.includes(word));

export function installPalette({ router, shell }) {
  let current = null;

  function pages() {
    return ROUTES.map((route) => {
      const path = route.path.replace(/\/:.*$/, '');
      const letter = GO.find(([, to]) => to === path)?.[0];
      return { group: 'Pages', label: route.title, iconName: route.icon, hue: route.hue, hint: letter ? `g ${letter}` : null, run: () => router.navigate(path) };
    });
  }

  function actions() {
    const list = syncSites();
    const dark = currentTheme() === 'dark';
    const collapsed = state.get('sidebarCollapsed');
    return [
      list.length > 1 ? { group: 'Actions', label: 'Sync every site', detail: 'Pull the latest statuses from each site', iconName: 'sync', hue: 'green', run: () => shell.sync.start('all') } : null,
      ...list.map((site) => ({ group: 'Actions', label: `Sync ${siteName(site)}`, detail: `Pull the latest statuses from ${siteName(site)}`, iconName: 'sync', hue: 'green', run: () => shell.sync.start(site) })),
      { group: 'Actions', label: dark ? 'Switch to the light theme' : 'Switch to the dark theme', iconName: dark ? 'sun' : 'moon', hue: 'amber', run: () => toggleTheme() },
      NARROW.matches ? null : { group: 'Actions', label: collapsed ? 'Expand the sidebar' : 'Collapse the sidebar', iconName: 'columns', hue: 'slate', run: () => state.set('sidebarCollapsed', !collapsed) },
      { group: 'Actions', label: 'Keyboard shortcuts', iconName: 'help', hue: 'slate', hint: '?', run: () => shell.shortcutsButton.click() },
    ].filter(Boolean);
  }

  function open() {
    if (current) {
      current.input.focus();
      return;
    }
    closePopover();
    const opener = document.activeElement;
    const app = document.querySelector('.shell');
    const loader = createLoader();
    // Ends the palette's own listeners (Back or Forward closing it) when it closes.
    const listening = new AbortController();
    const listId = uid('palette-list');
    let items = [];
    let active = 0;
    let found = [];
    let timer = 0;

    const input = el('input', {
      type: 'text',
      class: 'palette__input',
      placeholder: 'Search pages, actions, and applications',
      role: 'combobox',
      'aria-expanded': 'true',
      'aria-controls': listId,
      'aria-autocomplete': 'list',
      'aria-label': 'Search or jump to',
      autocomplete: 'off',
      spellcheck: 'false',
    });
    const list = el('div', { class: 'palette__list', id: listId, role: 'listbox', 'aria-label': 'Results' });
    const scrim = el('div', { class: 'palette-scrim' });
    const root = el('div', { class: 'palette', role: 'dialog', 'aria-modal': 'true', 'aria-label': 'Search or jump to', tabindex: '-1' }, [
      el('div', { class: 'palette__field' }, [icon('search', { size: 18 }), input, el('kbd', { 'aria-hidden': 'true', text: 'Esc' })]),
      list,
      el('div', { class: 'palette__foot', 'aria-hidden': 'true' }, [
        el('span', {}, [el('kbd', { text: '↑' }), el('kbd', { text: '↓' }), ' to move']),
        el('span', {}, [el('kbd', { text: 'Enter' }), ' to open']),
        el('span', {}, [el('kbd', { text: 'Esc' }), ' to close']),
      ]),
    ]);

    function close({ restore = true } = {}) {
      if (current !== handle) return;
      current = null;
      window.clearTimeout(timer);
      loader.cancel();
      listening.abort();
      scrim.remove();
      root.remove();
      // The page behind stays out of reach only while a detail panel is open now: the panel may have closed while the palette was up.
      if (app) app.inert = document.querySelector('.panel.is-open') !== null;
      if (restore && opener instanceof HTMLElement && opener.isConnected) opener.focus({ preventScroll: true });
    }

    function choose(index) {
      const item = items[index];
      if (!item) return;
      close({ restore: true });
      item.run();
    }

    function setActive(index) {
      active = Math.max(0, Math.min(items.length - 1, index));
      for (const node of list.querySelectorAll('[role="option"]')) node.setAttribute('aria-selected', String(Number(node.dataset.index) === active));
      const node = list.querySelector(`[data-index="${active}"]`);
      if (node) {
        input.setAttribute('aria-activedescendant', node.id);
        node.scrollIntoView({ block: 'nearest' });
      } else {
        input.removeAttribute('aria-activedescendant');
      }
    }

    function option(item, index) {
      const mark = item.company !== undefined
        ? monogram(item.company)
        : el('span', { class: 'palette__icon', dataset: { hue: item.hue } }, icon(item.iconName));
      return el(
        'div',
        {
          class: 'palette__option',
          role: 'option',
          id: `${listId}-${index}`,
          dataset: { index },
          'aria-selected': 'false',
          on: {
            pointermove: () => {
              if (active !== index) setActive(index);
            },
            click: () => choose(index),
          },
        },
        [
          mark,
          el('span', { class: 'palette__text' }, [
            el('span', { class: 'palette__label', text: item.label }),
            item.detail ? el('span', { class: 'palette__detail', text: item.detail }) : null,
          ]),
          item.hint ? el('kbd', { class: 'palette__hint', 'aria-hidden': 'true', text: item.hint }) : null,
        ],
      );
    }

    function render() {
      const query = input.value.trim();
      const words = query.toLowerCase().split(/\s+/).filter(Boolean);
      const keep = (item) => words.length === 0 || matches(`${item.label} ${item.detail ?? ''}`.toLowerCase(), words);
      items = [...pages().filter(keep), ...actions().filter(keep)];
      if (query.length >= MIN_SEARCH) {
        items.push(...found);
        items.push({
          group: 'Applications',
          label: `Search all applications for ${LEFT_QUOTE}${query}${RIGHT_QUOTE}`,
          detail: 'Titles, companies, places, and questions, over all time',
          iconName: 'search',
          hue: 'blue',
          run: () => router.navigate('/applications', { query: { search: query, range: 'all' } }),
        });
      }
      const groups = [];
      items.forEach((item, index) => {
        let group = groups.find((entry) => entry.name === item.group);
        if (!group) {
          group = { name: item.group, nodes: [] };
          groups.push(group);
        }
        group.nodes.push(option(item, index));
      });
      list.replaceChildren(
        ...groups.map((group) => {
          const headingId = uid('palette-group');
          return el('div', { class: 'palette__group', role: 'group', 'aria-labelledby': headingId }, [
            el('div', { class: 'palette__heading', id: headingId, text: group.name }),
            ...group.nodes,
          ]);
        }),
      );
      if (items.length === 0) list.append(el('p', { class: 'palette__empty', text: `Nothing matches ${LEFT_QUOTE}${query}${RIGHT_QUOTE}.` }));
      setActive(Math.min(active, Math.max(0, items.length - 1)));
    }

    async function search(query) {
      try {
        const result = await loader.run((signal) =>
          api.get('/api/applications', { search: query, pageSize: RESULTS, kind: ['application', 'unknown', 'site_only'] }, { signal }),
        );
        if (result === null || current !== handle || input.value.trim() !== query) return;
        found = result.value.rows.map((row) => ({
          group: 'Applications',
          label: row.title || 'Untitled job',
          detail: [row.company, siteName(row.portal)].filter(Boolean).join(' · '),
          company: row.company ?? '',
          run: () => router.navigate(['applications', row.id]),
        }));
        render();
      } catch (error) {
        if (!isAbort(error)) found = [];
      }
    }

    input.addEventListener('input', () => {
      active = 0;
      found = [];
      render();
      window.clearTimeout(timer);
      const query = input.value.trim();
      if (query.length >= MIN_SEARCH) timer = window.setTimeout(() => void search(query), SEARCH_DELAY_MS);
    });

    // Every key pressed in the palette is the palette's: none reaches the page's own listeners (the detail panel's Escape and focus
    // trap, the g shortcuts) under it, so Ctrl K closing the palette is handled here too.
    root.addEventListener('keydown', (event) => {
      event.stopPropagation();
      if ((event.ctrlKey || event.metaKey) && !event.altKey && !event.shiftKey && event.key.toLowerCase() === 'k') {
        event.preventDefault();
        close();
      } else if (event.key === 'Escape') {
        event.preventDefault();
        close();
      } else if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
        event.preventDefault();
        if (items.length > 0) setActive((active + (event.key === 'ArrowDown' ? 1 : -1) + items.length) % items.length);
      } else if (event.key === 'Home' && event.ctrlKey) {
        event.preventDefault();
        setActive(0);
      } else if (event.key === 'End' && event.ctrlKey) {
        event.preventDefault();
        setActive(items.length - 1);
      } else if (event.key === 'Enter') {
        event.preventDefault();
        choose(active);
      } else if (event.key === 'Tab') {
        // The box is the palette's one stop: the options are reached with the arrow keys.
        event.preventDefault();
      }
    });
    scrim.addEventListener('click', () => close());
    // A press anywhere in the palette but the box (a heading, the foot, the gap between options) leaves the focus in the box, so the
    // keys keep working; a press on an option still opens it, by its click.
    root.addEventListener('mousedown', (event) => {
      if (event.target !== input) event.preventDefault();
    });
    // Back or Forward while the palette is up: the page changes under it, so it closes, and leaves the focus where the page put it.
    window.addEventListener('hashchange', () => close({ restore: false }), { signal: listening.signal });

    const handle = { input, close };
    current = handle;
    if (app) app.inert = true;
    document.body.append(scrim, root);
    render();
    input.focus();
  }

  document.addEventListener('keydown', (event) => {
    const key = event.key.toLowerCase();
    if ((event.ctrlKey || event.metaKey) && !event.altKey && !event.shiftKey && key === 'k') {
      event.preventDefault();
      if (current) current.close();
      else open();
      return;
    }
    if (event.key !== '/' || event.ctrlKey || event.metaKey || event.altKey || current) return;
    if (isTypingTarget(event.target) || document.querySelector('.panel[aria-modal="true"]')) return;
    event.preventDefault();
    // A page with a search box of its own takes the key; otherwise the palette opens.
    const own = shell.main.querySelector('[data-page-search]');
    if (own) {
      own.focus();
      own.select();
    } else {
      open();
    }
  });
  shell.searchButton.addEventListener('click', () => open());

  return { open };
}
