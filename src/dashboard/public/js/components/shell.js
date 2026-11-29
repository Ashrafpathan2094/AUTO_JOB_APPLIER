// The app shell: the sidebar, which holds what is global (the brand, Search or jump to, the pages in three groups, and at its
// foot each site's running run, the last sync with the Sync menu, and the theme, shortcuts, and collapse buttons), and the
// content region, which starts with a sticky page header (the page's icon, title, and open item, and the page's own controls:
// the site switch and the date range, each only on a page that uses it). The shell stays put while pages come and go.

import { clear, el, icon } from '../dom.js';
import { number } from '../format.js';
import { hrefFor, NAV_GROUPS } from '../router.js';
import { loadSites } from '../sites.js';
import { on, state } from '../state.js';
import { iconButton } from './controls.js';
import { createRangeControl } from './range.js';
import { createSiteSwitch } from './site-switch.js';
import { createSyncControls } from './sync.js';
import { currentTheme, toggleTheme } from './theme.js';

const NARROW = window.matchMedia('(max-width: 1100px)');
/** How far the page must scroll before the page header shows its rule. */
const SCROLLED_PX = 4;
const IS_MAC = /Mac|iPhone|iPad/.test(navigator.platform);
/** The palette's key, as this computer's keyboard says it. */
export const PALETTE_KEY = IS_MAC ? '⌘K' : 'Ctrl K';

function navPath(route) {
  return route.path.replace(/\/:.*$/, '');
}

function buildSidebar(routes, sync) {
  const items = new Map();
  const groups = NAV_GROUPS.map((group) => {
    const list = el('ul', { class: 'nav-list' });
    for (const route of routes.filter((entry) => entry.group === group.id)) {
      const label = el('span', { class: 'nav-item__label', text: route.title });
      const badge = el('span', { class: 'badge', hidden: true });
      const link = el('a', { class: 'nav-item', href: hrefFor(navPath(route)), dataset: { route: route.name, hue: route.hue } }, [icon(route.icon), label, badge]);
      items.set(route.name, { link, badge, title: route.title });
      list.append(el('li', {}, link));
    }
    return el('div', { class: 'nav-group' }, [el('div', { class: 'nav-group__label', 'aria-hidden': 'true', text: group.label }), list]);
  });

  // Search or jump to: it looks like a box and opens the command palette (palette.js wires it).
  const search = el('button', { type: 'button', class: 'sidebar__search', 'aria-haspopup': 'dialog', 'aria-label': `Search or jump to (${PALETTE_KEY})` }, [
    icon('search'),
    el('span', { class: 'sidebar__search-label', text: 'Search or jump to' }),
    el('kbd', { 'aria-hidden': 'true', text: PALETTE_KEY }),
  ]);

  const themeButton = iconButton({ iconName: 'sun', label: 'Switch to light theme', onClick: () => toggleTheme() });
  const renderThemeButton = () => {
    const dark = currentTheme() === 'dark';
    const label = dark ? 'Switch to light theme' : 'Switch to dark theme';
    themeButton.setAttribute('aria-label', label);
    themeButton.title = label;
    themeButton.replaceChildren(icon(dark ? 'sun' : 'moon'));
  };
  renderThemeButton();
  state.subscribe('theme', renderThemeButton);
  window.matchMedia('(prefers-color-scheme: light)').addEventListener('change', renderThemeButton);

  const shortcuts = iconButton({ iconName: 'help', label: 'Keyboard shortcuts', title: 'Keyboard shortcuts (?)' });
  shortcuts.setAttribute('aria-haspopup', 'dialog');
  shortcuts.setAttribute('aria-expanded', 'false');
  const collapse = iconButton({ iconName: 'chevron', label: 'Collapse sidebar', className: 'sidebar__collapse' });

  const brand = el('div', { class: 'sidebar__brand' }, [
    el('span', { class: 'brand-mark', 'aria-hidden': 'true' }, icon('send')),
    el('span', { class: 'sidebar__brand-name', text: 'Job Applier' }),
  ]);
  const root = el('aside', { class: 'sidebar', 'aria-label': 'Sidebar' }, [
    brand,
    el('div', { class: 'sidebar__search-row' }, search),
    el('nav', { class: 'sidebar__nav', 'aria-label': 'Main' }, groups),
    el('div', { class: 'sidebar__status' }, [
      sync.indicator,
      sync.root,
      el('div', { class: 'sidebar__tools', role: 'group', 'aria-label': 'Display' }, [themeButton, shortcuts, collapse]),
    ]),
  ]);
  return { root, items, collapse, shortcuts, search };
}

/**
 * The page header: the page's icon in its colour, its title, the open item after it ("Senior Engineer · Acme"), and at its
 * right the page's own controls. It sticks to the top of the content, and gains a rule once the page scrolls under it.
 */
function buildPageHeader({ siteSwitch, range }) {
  const iconHost = el('span', { class: 'page-header__icon', 'aria-hidden': 'true' });
  const heading = el('h1', { class: 'page-header__title', text: 'Job Applier' });
  const crumbText = el('span');
  const crumb = el('span', { class: 'page-header__crumb', hidden: true }, [icon('chevron'), crumbText]);
  const controls = el('div', { class: 'page-header__controls' }, [siteSwitch.root, range.root]);
  const root = el('header', { class: 'page-header' }, el('div', { class: 'page-header__inner' }, [iconHost, el('div', { class: 'page-header__text' }, [heading, crumb]), controls]));
  return { root, iconHost, heading, crumb, crumbText };
}

export function createShell({ routes }) {
  const range = createRangeControl();
  const sync = createSyncControls();
  const siteSwitch = createSiteSwitch();
  const sidebar = buildSidebar(routes, sync);
  const header = buildPageHeader({ siteSwitch, range });
  // The counts on the switch follow the data: a sync or a run that added applications reads the site list again.
  on('data-changed', () => void loadSites());
  const page = el('div', { class: 'page' });
  const main = el('main', { class: 'content', id: 'main', tabindex: '-1' }, [header.root, page]);
  const skip = el('button', { type: 'button', class: 'skip-link', on: { click: () => main.focus() } }, 'Skip to content');
  const root = el('div', { class: 'shell' }, [skip, sidebar.root, main]);

  // The header's rule once the page scrolls; and its height, for what sticks under it (a table's own header row).
  main.addEventListener('scroll', () => main.toggleAttribute('data-scrolled', main.scrollTop > SCROLLED_PX), { passive: true });
  new ResizeObserver(() => main.style.setProperty('--sticky-top', `${header.root.offsetHeight}px`)).observe(header.root);

  // The saved choice, and always collapsed in a narrow window.
  function applySidebar() {
    const collapsed = state.get('sidebarCollapsed') || NARROW.matches;
    const html = document.documentElement;
    if (collapsed) html.setAttribute('data-sidebar', 'collapsed');
    else html.removeAttribute('data-sidebar');
    for (const { link, title } of sidebar.items.values()) {
      if (collapsed) link.title = title;
      else link.removeAttribute('title');
    }
    const label = collapsed ? 'Expand sidebar' : 'Collapse sidebar';
    sidebar.collapse.setAttribute('aria-label', label);
    sidebar.collapse.title = label;
    sidebar.collapse.hidden = NARROW.matches;
  }
  sidebar.collapse.addEventListener('click', () => state.set('sidebarCollapsed', !state.get('sidebarCollapsed')));
  state.subscribe('sidebarCollapsed', applySidebar);
  NARROW.addEventListener('change', applySidebar);
  applySidebar();

  function setBadges({ applications, attention, skippedPending = 0 }) {
    const apps = sidebar.items.get('applications');
    const skipped = sidebar.items.get('skipped');
    if (skipped) {
      skipped.badge.hidden = !(skippedPending > 0);
      skipped.badge.textContent = skippedPending > 0 ? number(skippedPending) : '';
      skipped.badge.title = skippedPending > 0 ? `${skippedPending} skipped jobs to apply to by hand` : '';
    }
    const overview = sidebar.items.get('overview');
    if (apps) {
      apps.badge.hidden = !(applications > 0);
      apps.badge.textContent = applications > 0 ? number(applications) : '';
    }
    if (overview) {
      overview.badge.hidden = !(attention > 0);
      overview.badge.classList.add('badge--warn');
      overview.badge.textContent = attention > 0 ? number(attention) : '';
      overview.badge.title = attention > 0 ? `${attention} need attention` : '';
    }
  }
  on('summary', setBadges);
  if (sync.summary()) setBadges(sync.summary());

  return {
    root,
    main,
    page,
    sync,
    range,
    siteSwitch,
    shortcutsButton: sidebar.shortcuts,
    searchButton: sidebar.search,
    /** Sets the title and icon in the page header and the tab, the page's colour, the route marked current in the sidebar, and which of the page's controls show. */
    setPage({ title, routeName, showRange, showSite }) {
      const route = routes.find((entry) => entry.name === routeName) ?? null;
      const hue = route?.hue ?? 'slate';
      header.heading.textContent = title;
      header.iconHost.replaceChildren(icon(route?.icon ?? 'search'));
      header.root.dataset.hue = hue;
      main.style.setProperty('--page-hue', `var(--c-${hue})`);
      document.title = `${title} · Job Applier`;
      range.setVisible(showRange === true);
      siteSwitch.setVisible(showSite === true);
      for (const [name, { link }] of sidebar.items) {
        if (name === routeName) link.setAttribute('aria-current', 'page');
        else link.removeAttribute('aria-current');
      }
    },
    /** The selected item after the page title ("Applications > Senior Engineer, Acme"), or none. */
    setCrumb(text) {
      header.crumb.hidden = !text;
      header.crumbText.textContent = text ?? '';
      header.crumbText.title = text ?? '';
    },
    setBadges,
    clearPage: () => clear(page),
  };
}
