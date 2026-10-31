// The detail panel opened over a page other than Applications, with the open application in the page's own address
// (`#/pipeline?open=naukri:123`). Opening adds a history entry, so Back closes the panel and Forward opens it again; a panel
// opened from a typed or bookmarked address closes by rewriting the address instead. Applications keeps its own route
// (`#/applications/<id>`), so this is for the pages that cannot.

import { openApplicationPanel } from './application-detail.js';

/**
 * `address` is the page's `bindAddress` result and its view holds `open` (an application id or null). The page calls `sync(id,
 * source)` from its `onView`, `open(id)` when a card or chip is chosen, and `close()` to close the panel in code. `onChanged(row)`
 * is called when something is saved in the panel, and `onClosed(id)` when the panel closes, however it was closed, with the id of
 * the application it showed.
 */
export function createPanelLink(ctx, address, { onChanged, onClosed } = {}) {
  let panel = null;
  let pushedEntry = false;
  let closingFromAddress = false;

  function handleClosed() {
    const closedId = panel?.id ?? null;
    panel = null;
    ctx.setCrumb(null);
    onClosed?.(closedId);
    if (closingFromAddress || address.view.open === null) return;
    if (pushedEntry) {
      // The entry that opened the panel is the one before this; going back is what closes it everywhere.
      pushedEntry = false;
      address.adopt({ open: null });
      window.history.back();
    } else {
      address.set({ open: null }, { replace: true });
    }
  }

  function show(id, source) {
    if (id === null) {
      if (panel?.isOpen) {
        closingFromAddress = true;
        panel.close();
        closingFromAddress = false;
      }
      return;
    }
    if (panel?.isOpen) {
      if (panel.id !== id) {
        ctx.setCrumb(null);
        void panel.show(id);
      }
      return;
    }
    // Forward, or a view the address names after the page opened, has an entry behind it to go back to.
    if (source === 'address') pushedEntry = true;
    panel = openApplicationPanel({
      id,
      onChanged,
      onLoaded: (detail) => {
        if (panel?.id === detail.row.id) ctx.setCrumb([detail.row.title || 'Untitled job', detail.row.company].filter(Boolean).join(' \u00b7 '));
      },
      onClose: handleClosed,
    });
  }

  return {
    sync: show,
    open(id) {
      if (address.view.open === id) return;
      pushedEntry = address.view.open === null;
      address.set({ open: id });
    },
    close() {
      show(null);
    },
    get id() {
      return panel?.id ?? null;
    },
  };
}
