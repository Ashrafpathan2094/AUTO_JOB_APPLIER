// One popover at a time, opened under (or above) the control that owns it. The control gets aria-expanded; Escape closes the
// popover and returns focus to the control, and a click or Tab outside closes it.

import { el, focusableIn, uid } from '../dom.js';

const MARGIN = 8;
let current = null;

/** Closes the open popover, if any. */
export function closePopover(options) {
  current?.close(options);
}

/** True when the open popover belongs to this control. */
export function isOpenFor(anchor) {
  return current !== null && current.anchor === anchor;
}

/**
 * Opens a popover for `anchor` with `content` (a node or a list of nodes). Returns `{ root, close, reposition }`. `align` is
 * where the popover lines up with the control: start (left edges) or end (right edges). With `focus` false focus stays where it is.
 */
export function openPopover(anchor, content, { label, className, align = 'start', focus = true, onClose } = {}) {
  closePopover();
  const id = uid('popover');
  const root = el('div', { id, class: ['popover', className], role: 'dialog', 'aria-label': label, tabindex: '-1' }, content);
  document.body.append(root);
  anchor.setAttribute('aria-expanded', 'true');
  anchor.setAttribute('aria-controls', id);

  function reposition() {
    if (!anchor.isConnected) {
      close();
      return;
    }
    const box = anchor.getBoundingClientRect();
    const width = root.offsetWidth;
    const height = root.offsetHeight;
    let left = align === 'end' ? box.right - width : box.left;
    left = Math.max(MARGIN, Math.min(left, window.innerWidth - width - MARGIN));
    let top = box.bottom + 4;
    if (top + height > window.innerHeight - MARGIN && box.top - height - 4 > MARGIN) top = box.top - height - 4;
    root.style.left = `${left}px`;
    root.style.top = `${Math.max(MARGIN, top)}px`;
  }

  const controller = new AbortController();
  const { signal } = controller;
  let closed = false;

  function close({ restoreFocus = false } = {}) {
    if (closed) return;
    closed = true;
    controller.abort();
    root.remove();
    anchor.setAttribute('aria-expanded', 'false');
    anchor.removeAttribute('aria-controls');
    if (current === handle) current = null;
    if (restoreFocus && anchor.isConnected) anchor.focus();
    onClose?.();
  }

  const handle = { anchor, root, close, reposition };
  current = handle;

  document.addEventListener(
    'pointerdown',
    (event) => {
      if (!root.contains(event.target) && !anchor.contains(event.target)) close();
    },
    { signal, capture: true },
  );
  document.addEventListener(
    'keydown',
    (event) => {
      if (event.key === 'Escape') {
        event.stopPropagation();
        close({ restoreFocus: true });
      }
    },
    { signal, capture: true },
  );
  document.addEventListener(
    'focusin',
    (event) => {
      if (!root.contains(event.target) && !anchor.contains(event.target)) close();
    },
    { signal },
  );
  window.addEventListener('resize', reposition, { signal });
  document.addEventListener('scroll', reposition, { signal, capture: true });

  reposition();
  if (focus) (focusableIn(root)[0] ?? root).focus();
  return handle;
}

/** Opens a popover for the control, or closes it when this control's popover is already open. */
export function togglePopover(anchor, build, options) {
  if (isOpenFor(anchor)) {
    closePopover({ restoreFocus: true });
    return null;
  }
  return openPopover(anchor, build(), options);
}
