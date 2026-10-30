// The side panel: 560px, slides in from the right over a scrim, closes with Escape or a click outside, keeps keyboard focus inside
// while it is open, and puts focus back where it came from. The rest of the page is made inert while it is open.

import { el, focusableIn, uid } from '../dom.js';

let active = null;

/** Closes the open panel, if any. */
export function closePanel() {
  active?.close();
}

/**
 * Opens the side panel and returns `{ header, body, close, setLabel }`: `header` and `body` are the elements to fill. `onClose`
 * is called when the panel closes, however it was closed, and may put focus where it belongs; if it does not, focus goes back to
 * the element that had it when the panel opened.
 */
export function openPanel({ label = 'Details', onClose } = {}) {
  closePanel();
  const opener = document.activeElement;
  const app = document.querySelector('.shell');
  const header = el('header', { class: 'panel__header' });
  const body = el('div', { class: 'panel__body' });
  const scrim = el('div', { class: 'scrim' });
  const panel = el('div', { class: 'panel', role: 'dialog', 'aria-modal': 'true', 'aria-label': label, tabindex: '-1' }, [header, body]);
  document.body.append(scrim, panel);
  if (app) app.inert = true;
  requestAnimationFrame(() => {
    scrim.classList.add('is-open');
    panel.classList.add('is-open');
  });
  panel.focus({ preventScroll: true });

  const controller = new AbortController();
  let closed = false;

  function close() {
    if (closed) return;
    closed = true;
    controller.abort();
    if (active === handle) active = null;
    scrim.classList.remove('is-open');
    panel.classList.remove('is-open');
    if (app) app.inert = false;
    window.setTimeout(() => {
      scrim.remove();
      panel.remove();
    }, 200);
    onClose?.();
    if ((document.activeElement === document.body || panel.contains(document.activeElement)) && opener instanceof HTMLElement && opener.isConnected) opener.focus({ preventScroll: true });
  }

  document.addEventListener(
    'keydown',
    (event) => {
      if (event.key === 'Escape' && !document.querySelector('.popover')) {
        event.preventDefault();
        close();
      } else if (event.key === 'Tab') {
        const items = focusableIn(panel);
        if (items.length === 0) {
          event.preventDefault();
          return;
        }
        const first = items[0];
        const last = items[items.length - 1];
        const inside = panel.contains(document.activeElement);
        if (event.shiftKey && (document.activeElement === first || document.activeElement === panel || !inside)) {
          event.preventDefault();
          last.focus();
        } else if (!event.shiftKey && (document.activeElement === last || !inside)) {
          event.preventDefault();
          first.focus();
        }
      }
    },
    { signal: controller.signal },
  );
  scrim.addEventListener('click', close, { signal: controller.signal });

  const handle = {
    header,
    body,
    panel,
    close,
    setLabel: (text) => panel.setAttribute('aria-label', text),
    get isOpen() {
      return !closed;
    },
  };
  active = handle;
  return handle;
}

/**
 * A tab list with its panels. `tabs` is a list of `{ id, label, badge }`; the panels are `panels.get(id)`. Arrow keys, Home and
 * End move between tabs, and the selected tab is the only one in the Tab order.
 */
export function createTabs({ label, tabs, selected = tabs[0].id, onSelect }) {
  const prefix = uid('tabs');
  const list = el('div', { class: 'tabs', role: 'tablist', 'aria-label': label });
  const buttons = new Map();
  const badges = new Map();
  const panels = new Map();
  let current = selected;

  for (const tab of tabs) {
    const badge = el('span', { class: 'badge', hidden: tab.badge === undefined, text: tab.badge ?? '' });
    const button = el(
      'button',
      { type: 'button', class: 'tab', role: 'tab', id: `${prefix}-tab-${tab.id}`, 'aria-controls': `${prefix}-panel-${tab.id}`, on: { click: () => select(tab.id, true) } },
      [el('span', { text: tab.label }), badge],
    );
    buttons.set(tab.id, button);
    badges.set(tab.id, badge);
    list.append(button);
    panels.set(tab.id, el('div', { role: 'tabpanel', id: `${prefix}-panel-${tab.id}`, 'aria-labelledby': `${prefix}-tab-${tab.id}`, tabindex: '0' }));
  }

  function select(id, focus = false) {
    current = id;
    for (const [tabId, button] of buttons) {
      const on = tabId === id;
      button.setAttribute('aria-selected', String(on));
      button.tabIndex = on ? 0 : -1;
      panels.get(tabId).hidden = !on;
    }
    if (focus) buttons.get(id).focus();
    onSelect?.(id);
  }

  list.addEventListener('keydown', (event) => {
    const ids = tabs.map((tab) => tab.id);
    const index = ids.indexOf(current);
    const target = { ArrowRight: ids[(index + 1) % ids.length], ArrowLeft: ids[(index - 1 + ids.length) % ids.length], Home: ids[0], End: ids[ids.length - 1] }[event.key];
    if (target !== undefined) {
      event.preventDefault();
      select(target, true);
    }
  });

  select(selected);
  return {
    list,
    panels,
    select,
    setBadge(id, text) {
      const badge = badges.get(id);
      badge.hidden = text === undefined || text === null;
      badge.textContent = text ?? '';
    },
    get selected() {
      return current;
    },
  };
}
