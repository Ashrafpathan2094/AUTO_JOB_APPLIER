// Toasts at the bottom right. Each is a polite live region, goes away after six seconds (not while the pointer or keyboard focus
// is on it), and has a dismiss button. A sticky toast stays until it is dismissed in code.

import { el, icon } from '../dom.js';

const DURATION_MS = 6000;
const MAX_VISIBLE = 4;
const TONE_ICONS = { ok: 'check', warn: 'warning', danger: 'warning', info: 'info' };

let host = null;

function ensureHost() {
  if (host === null || !host.isConnected) {
    host = el('div', { class: 'toast-host' });
    document.body.append(host);
  }
  return host;
}

/**
 * Shows a toast and returns `{ dismiss }`. `message` is a string, and `lines` more strings under it; both are set as text.
 * `tone` is ok, warn, danger, or info.
 */
export function toast({ title, message, lines = [], tone = 'info', sticky = false, duration = DURATION_MS } = {}) {
  const container = ensureHost();
  let timer = 0;
  let gone = false;

  const body = el('div', { class: 'toast__body' }, [
    title ? el('div', { class: 'toast__title', text: title }) : null,
    message ? el('div', { class: 'toast__text', text: message }) : null,
    lines.map((line) => el('div', { class: 'toast__text', text: line })),
  ]);
  const close = el(
    'button',
    { type: 'button', class: 'icon-btn icon-btn--sm', 'aria-label': 'Dismiss notification', on: { click: () => dismiss() } },
    icon('close'),
  );
  const node = el('div', { class: ['toast', `toast--${tone}`], role: 'status', 'aria-live': 'polite' }, [
    el('span', { class: 'toast__icon' }, icon(TONE_ICONS[tone] ?? 'info')),
    body,
    close,
  ]);

  function dismiss() {
    if (gone) return;
    gone = true;
    window.clearTimeout(timer);
    node.remove();
  }

  function arm() {
    window.clearTimeout(timer);
    if (!sticky) timer = window.setTimeout(dismiss, duration);
  }

  node.addEventListener('mouseenter', () => window.clearTimeout(timer));
  node.addEventListener('mouseleave', arm);
  node.addEventListener('focusin', () => window.clearTimeout(timer));
  node.addEventListener('focusout', arm);

  container.append(node);
  while (container.children.length > MAX_VISIBLE) container.firstElementChild?.remove();
  arm();
  return { dismiss };
}

toast.ok = (message, options) => toast({ ...options, message, tone: 'ok' });
toast.info = (message, options) => toast({ ...options, message, tone: 'info' });
toast.warn = (message, options) => toast({ ...options, message, tone: 'warn' });
toast.error = (message, options) => toast({ ...options, message, tone: 'danger' });
