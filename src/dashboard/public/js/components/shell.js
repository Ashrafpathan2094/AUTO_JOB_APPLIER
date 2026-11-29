// The app shell: the sidebar (the pages in three groups, each with its hue), the top bar (search, site switch, date range,
// sync, run indicators, theme), the page header (the page's icon and title, and the open item after it), and the content
// region that pages render into. The shell stays put while pages come and go.

import { clear, el, icon, isTypingTarget } from '../dom.js';
import { number } from '../format.js';
import { hrefFor, NAV_GROUPS } from '../router.js';
import { loadSites } from '../sites.js';
import { on, state } from '../state.js';
import { iconButton } from './controls.js';
import { createRangeControl } from './range.js';
import { createSiteSwitch } from './site-switch.js';
import { createSyncControls } from './sync.js';
import { currentTheme, toggleTheme } from './theme.js';

const SITE_NOTE = 'All sites: this page does not split by site.';

const SEARCH_DEBOUNCE_MS = 250;
const NARROW = window.matchMedia('(max-width: 1100px)');

function navPath(route) {
  return route.path.replace(/\/:.*$/, '');
}

function buildSidebar(routes) {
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
  const collapseIcon = icon('chevron', { className: 'sidebar__collapse-icon' });
  const collapseLabel = el('span', { class: 'nav-item__label', text: 'Collapse' });
  const collapse = el('button', { type: 'button', class: 'nav-item nav-item--plain' }, [collapseIcon, collapseLabel]);
  const shortcuts = el('button', { type: 'button', class: 'nav-item nav-item--plain', 'aria-haspopup': 'dialog', 'aria-expanded': 'false', 'aria-label': 'Keyboard shortcuts' }, [
    icon('help'),
    el('span', { class: 'nav-item__label', text: 'Shortcuts' }),
    el('kbd', { 'aria-hidden': 'true', text: '?' }),
  ]);
  const brand = el('div', { class: 'sidebar__brand' }, [
    el('span', { class: 'brand-mark', 'aria-hidden': 'true' }, icon('send')),
    el('span', { class: 'sidebar__brand-name', text: 'Job Applier' }),
  ]);
  const root = el('aside', { class: 'sidebar', 'aria-label': 'Sidebar' }, [
    brand,
    el('nav', { class: 'sidebar__nav', 'aria-label': 'Main' }, groups),
    el('div', { class: 'sidebar__footer' }, [shortcuts, collapse]),
  ]);
  return { root, items, collapse, shortcuts };
}

function buildSearch(onSubmit) {
  const input = el('input', {
    type: 'search',
    class: 'input',
    placeholder: 'Search applications',
    'aria-label': 'Search applications',
    autocomplete: 'off',
    spellcheck: 'false',
  });
  let timer = 0;
  const submit = () => {
    window.clearTimeout(timer);
    onSubmit(input.value.trim());
  };
  input.addEventListener('input', () => {
    window.clearTimeout(timer);
    timer = window.setTimeout(submit, SEARCH_DEBOUNCE_MS);
  });
  input.addEventListener('keydown', (event) => {
    if (event.key === 'Enter') submit();
    if (event.key === 'Escape' && input.value !== '') {
      input.value = '';
      submit();
    }
  });
  const root = el('div', { class: 'search', role: 'search' }, [icon('search'), input, el('kbd', { 'aria-hidden': 'true', text: '/' })]);
  return { root, input };
}

function buildTopbar({ router, range, sync, siteSwitch, siteNote }) {
  const search = buildSearch((value) => {
    if (router.current?.name === 'applications') state.set('search', value);
    else if (value !== '') router.navigate('/applications', { query: { search: value } });
  });
  state.subscribe('search', (value) => {
    if (document.activeElement !== search.input) search.input.value = value;
  });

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

  const root = el('header', { class: 'topbar' }, [
    el('div', { class: 'topbar__controls' }, [search.root, siteSwitch.root, siteNote, range.root, sync.root, sync.indicator, themeButton]),
  ]);
  return { root, search };
}

/** The page header: the page's icon in its hue, its title, and the open item after it ("Senior Engineer · Acme"). */
function buildPageHeader() {
  const iconHost = el('span', { class: 'page-header__icon', 'aria-hidden': 'true' });
  const heading = el('h1', { class: 'page-header__title', text: 'Job Applier' });
  const crumbText = el('span');
  const crumb = el('span', { class: 'page-header__crumb', hidden: true }, [icon('chevron'), crumbText]);
  const root = el('header', { class: 'page-header' }, [iconHost, el('div', { class: 'page-header__text' }, [heading, crumb])]);
  return { root, iconHost, heading, crumb, crumbText };
}

export function createShell({ routes, router }) {
  const sidebar = buildSidebar(routes);
  const range = createRangeControl();
  const sync = createSyncControls();
  const siteSwitch = createSiteSwitch();
  // On a page that does not split by site, the switch's place says so.
  const siteNote = el('span', { class: 'site-note', title: SITE_NOTE, text: SITE_NOTE, hidden: true });
  const topbar = buildTopbar({ router, range, sync, siteSwitch, siteNote });
  const header = buildPageHeader();
  // The counts on the switch follow the data: a sync or a run that added applications reads the site list again.
  on('data-changed', () => void loadSites());
  const page = el('div', { class: 'page' });
  const main = el('main', { class: 'content', id: 'main', tabindex: '-1' }, [header.root, page]);
  const skip = el('button', { type: 'button', class: 'skip-link', on: { click: () => main.focus() } }, 'Skip to content');
  const root = el('div', { class: 'shell' }, [skip, sidebar.root, topbar.root, main]);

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
    if (collapsed) sidebar.collapse.title = label;
    else sidebar.collapse.removeAttribute('title');
    sidebar.collapse.hidden = NARROW.matches;
    if (collapsed) sidebar.shortcuts.title = 'Keyboard shortcuts (?)';
    else sidebar.shortcuts.removeAttribute('title');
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

  document.addEventListener('keydown', (event) => {
    if (event.key === '/' && !event.ctrlKey && !event.metaKey && !event.altKey && !isTypingTarget(event.target)) {
      event.preventDefault();
      // A page with a search box of its own (the companies page) takes the key; otherwise it is the search in the top bar.
      const target = main.querySelector('[data-page-search]') ?? topbar.search.input;
      target.focus();
      target.select();
    }
  });

  return {
    root,
    main,
    page,
    sync,
    range,
    siteSwitch,
    shortcutsButton: sidebar.shortcuts,
    /** Sets the title and icon in the page header and the tab, the route marked current in the sidebar, and whether the date range and the site switch show. */
    setPage({ title, routeName, showRange, showSite }) {
      const route = routes.find((entry) => entry.name === routeName) ?? null;
      header.heading.textContent = title;
      header.iconHost.replaceChildren(icon(route?.icon ?? 'search'));
      header.root.dataset.hue = route?.hue ?? 'slate';
      document.title = `${title} · Job Applier`;
      range.setVisible(showRange === true);
      siteSwitch.setVisible(showSite === true);
      siteNote.hidden = showSite === true;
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
    focusSearch: () => topbar.search.input.focus(),
    clearPage: () => clear(page),
  };
}
