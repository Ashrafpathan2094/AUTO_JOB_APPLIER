// Hash routes: #/overview, #/applications, #/applications/<id>, and so on, with an optional query after a question mark
// (#/applications?search=acme). The route table is here because the sidebar is built from it too.

// The sidebar's groups, in order: the hunt itself, reaching out beyond the job sites, and the tool's own workings.
export const NAV_GROUPS = [
  { id: 'hunt', label: 'The hunt' },
  { id: 'reach', label: 'Reach out' },
  { id: 'tool', label: 'The tool' },
];

// `range`: the page takes the date range. `site`: the page splits by site, so the site switch shows on it. `hue`: the page's
// colour (tokens.css), on its menu item and its page header. `group`: its sidebar group. The order here is the order in a group.
export const ROUTES = [
  { name: 'overview', path: '/overview', title: 'Overview', icon: 'overview', hue: 'violet', group: 'hunt', range: true, site: true, load: () => import('./pages/overview.js') },
  { name: 'applications', path: '/applications/:id?', title: 'Applications', icon: 'applications', hue: 'blue', group: 'hunt', range: true, site: true, load: () => import('./pages/applications.js') },
  { name: 'skipped', path: '/skipped', title: 'Skipped', icon: 'skipped', hue: 'amber', group: 'hunt', range: true, site: true, load: () => import('./pages/skipped.js') },
  { name: 'pipeline', path: '/pipeline', title: 'Pipeline', icon: 'pipeline', hue: 'green', group: 'hunt', range: false, site: true, load: () => import('./pages/pipeline.js') },
  { name: 'companies', path: '/companies', title: 'Companies', icon: 'companies', hue: 'orange', group: 'hunt', range: true, site: true, load: () => import('./pages/companies.js') },
  { name: 'emails', path: '/emails', title: 'Emails', icon: 'emails', hue: 'rose', group: 'reach', range: true, site: true, load: () => import('./pages/emails.js') },
  { name: 'links', path: '/links', title: 'Links', icon: 'links', hue: 'teal', group: 'reach', range: true, site: true, load: () => import('./pages/links.js') },
  { name: 'phones', path: '/phones', title: 'Phones', icon: 'phones', hue: 'green', group: 'reach', range: true, site: true, load: () => import('./pages/phones.js') },
  { name: 'posts', path: '/posts/:id?', title: 'Posts', icon: 'posts', hue: 'cyan', group: 'reach', range: true, site: false, load: () => import('./pages/posts.js') },
  { name: 'answers', path: '/answers', title: 'Answers', icon: 'answers', hue: 'lime', group: 'tool', range: false, site: false, load: () => import('./pages/answers.js') },
  { name: 'runs', path: '/runs', title: 'Runs', icon: 'runs', hue: 'slate', group: 'tool', range: true, site: true, load: () => import('./pages/runs.js') },
  { name: 'visibility', path: '/visibility', title: 'Visibility', icon: 'visibility', hue: 'pink', group: 'tool', range: false, site: false, load: () => import('./pages/visibility.js') },
  { name: 'health', path: '/health', title: 'Health', icon: 'health', hue: 'indigo', group: 'tool', range: false, site: false, load: () => import('./pages/health.js') },
  { name: 'audit', path: '/audit', title: 'Audit', icon: 'audit', hue: 'orange', group: 'tool', range: true, site: false, load: () => import('./pages/audit.js') },
];

const DEFAULT_PATH = '/overview';

function safeDecode(text) {
  try {
    return decodeURIComponent(text);
  } catch {
    return text;
  }
}

/** The link for a path (a string, or a list of segments that are encoded here) and an optional query object. */
export function hrefFor(path, query) {
  const segments = Array.isArray(path) ? path : path.split('/').filter(Boolean);
  const search = new URLSearchParams();
  for (const [key, value] of Object.entries(query ?? {})) {
    for (const item of Array.isArray(value) ? value : [value]) {
      if (item !== undefined && item !== null && item !== '') search.append(key, String(item));
    }
  }
  const text = search.toString();
  return `#/${segments.map((segment) => encodeURIComponent(segment)).join('/')}${text === '' ? '' : `?${text}`}`;
}

/** The link to the detail panel of one application. */
export const detailHref = (id) => hrefFor(['applications', id]);

function matchPattern(pattern, segments) {
  const parts = pattern.split('/').filter(Boolean);
  const params = {};
  for (let index = 0; index < parts.length; index += 1) {
    const part = parts[index];
    if (part.startsWith(':')) {
      const optional = part.endsWith('?');
      const name = part.slice(1, optional ? -1 : undefined);
      if (segments[index] === undefined) {
        if (!optional) return null;
      } else {
        params[name] = segments[index];
      }
    } else if (segments[index] !== part) {
      return null;
    }
  }
  return segments.length > parts.length ? null : params;
}

/** Reads a hash into its path segments, the route it matches (null when none does), its params, and its query. */
export function resolveHash(hash, routes = ROUTES) {
  const raw = hash.startsWith('#') ? hash.slice(1) : hash;
  const mark = raw.indexOf('?');
  const pathText = mark === -1 ? raw : raw.slice(0, mark);
  const query = new URLSearchParams(mark === -1 ? '' : raw.slice(mark + 1));
  const segments = pathText.split('/').filter(Boolean).map(safeDecode);
  for (const route of routes) {
    const params = matchPattern(route.path, segments);
    if (params !== null) return { route, name: route.name, params, query, segments, path: `/${segments.join('/')}` };
  }
  return { route: null, name: 'not-found', params: {}, query, segments, path: `/${segments.join('/')}` };
}

export function createRouter({ routes = ROUTES } = {}) {
  let current = null;
  let previous = null;
  const listeners = new Set();

  function dispatch() {
    // The bare address (#/, #, or no hash at all) is the Overview wherever it comes from, as it is when the page opens in
    // start(): a hand-typed #/ or a link to it must not land on the not-found page.
    const hash = window.location.hash;
    if (hash === '' || hash === '#' || hash === '#/') window.history.replaceState(null, '', `#${DEFAULT_PATH}`);
    previous = current;
    current = resolveHash(window.location.hash, routes);
    for (const listener of [...listeners]) listener(current, previous);
  }

  window.addEventListener('hashchange', dispatch);

  return {
    get current() {
      return current;
    },
    get previous() {
      return previous;
    },

    start() {
      const hash = window.location.hash;
      if (hash === '' || hash === '#' || hash === '#/') window.history.replaceState(null, '', `#${DEFAULT_PATH}`);
      dispatch();
    },

    /** Calls `listener(route, previousRoute)` after every navigation. */
    subscribe(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },

    /** Goes to a path. With `replace` the current history entry is replaced instead of a new one added. */
    navigate(path, { query, replace = false } = {}) {
      const hash = hrefFor(path, query);
      if (replace) {
        window.history.replaceState(window.history.state, '', hash);
        dispatch();
      } else if (window.location.hash === hash) {
        dispatch();
      } else {
        window.location.hash = hash;
      }
    },

    /** Rewrites the query of the current address without adding a history entry or running the route again. */
    replaceQuery(query) {
      if (current === null) return;
      const hash = hrefFor(current.segments, query);
      window.history.replaceState(window.history.state, '', hash);
      current = resolveHash(hash, routes);
    },
  };
}
