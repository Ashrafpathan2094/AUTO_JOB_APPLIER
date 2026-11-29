// Boot: the theme, the shell, and the router. A page is a module with `mount(root, ctx)`, which returns an object with an optional
// `update(route)` (the route changed but the page stays, as when a detail panel opens over the table) and an optional
// `unmount()`. The context carries a signal that aborts when the page is left, so its requests and listeners stop with it.

import { emptyState, errorCard } from './components/empty.js';
import { installPalette } from './components/palette.js';
import { createShell } from './components/shell.js';
import { installShortcuts } from './components/shortcuts.js';
import { initTheme } from './components/theme.js';
import { clear, el } from './dom.js';
import { createRouter, hrefFor, ROUTES } from './router.js';
import { loadSites } from './sites.js';
import { on } from './state.js';

initTheme();
// The site list arrives while the shell is built; the switch draws itself again when it does.
void loadSites();

const router = createRouter({ routes: ROUTES });
const shell = createShell({ routes: ROUTES, router });
installShortcuts({ router, shell });
installPalette({ router, shell });
const host = document.getElementById('app');
host.replaceChildren(shell.root);
host.removeAttribute('aria-busy');

let mounted = null;
let serial = 0;

function unmount() {
  if (mounted === null) return;
  const { controller, instance } = mounted;
  mounted = null;
  controller.abort();
  try {
    instance?.unmount?.();
  } catch (error) {
    console.error('A page failed to clean up', error);
  }
  clear(shell.page);
  shell.setCrumb(null);
}

function showNotFound(route) {
  shell.setPage({ title: 'Not found', routeName: null, showRange: false, showSite: false });
  shell.page.replaceChildren(
    el('div', { class: 'card' }, emptyState({
      icon: 'search',
      title: 'Page not found',
      text: `There is no page at ${route.path}.`,
      actions: [el('a', { class: 'btn btn--primary', href: hrefFor('/overview') }, 'Go to Overview')],
    })),
  );
}

function showFailure(route, error) {
  console.error(`The ${route.name} page failed`, error);
  shell.page.replaceChildren(
    errorCard({
      title: `Could not open ${route.title}`,
      message: error instanceof Error ? error.message : String(error),
      onRetry: () => {
        unmount();
        void show(router.current);
      },
    }),
  );
}

async function show(current) {
  const route = current.route;
  if (route === null) {
    unmount();
    showNotFound(current);
    return;
  }
  // The same page with another route (a detail panel opening or closing) is not mounted again.
  if (mounted !== null && mounted.name === route.name) {
    mounted.ctx.route = current;
    await mounted.instance?.update?.(current);
    return;
  }

  unmount();
  serial += 1;
  const mine = serial;
  const controller = new AbortController();
  const ctx = {
    root: shell.page,
    route: current,
    signal: controller.signal,
    shell,
    router,
    setCrumb: (text) => shell.setCrumb(text),
    /** Calls `handler` when data changed elsewhere (a sync finished, a run added applications). Stops when the page is left. */
    onDataChanged: (handler) => on('data-changed', handler, { signal: controller.signal }),
  };
  mounted = { name: route.name, controller, ctx, instance: null };
  shell.setPage({ title: route.title, routeName: route.name, showRange: route.range, showSite: route.site === true });
  shell.main.scrollTop = 0;
  try {
    const module = await route.load();
    if (mine !== serial) return;
    const instance = (await module.mount(shell.page, ctx)) ?? {};
    if (mine !== serial) {
      instance.unmount?.();
      return;
    }
    mounted.instance = instance;
  } catch (error) {
    if (mine === serial) showFailure(route, error);
  }
}

router.subscribe((current) => {
  void show(current);
});
router.start();
