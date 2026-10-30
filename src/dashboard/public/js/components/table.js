// A data table with a sticky header, sortable columns, keyboard movement between rows, and columns that drop out (lowest priority
// first) when the window is too narrow to hold them. Only one row is in the Tab order at a time (a roving tab stop), so Tab does not
// walk through fifty rows of controls; j and k, or the arrow keys, move between rows.

import { el, icon, isTypingTarget } from '../dom.js';
import { skeleton } from './skeleton.js';

const INTERACTIVE = 'a, button, select, input, textarea';

/**
 * A column is `{ key, label, width, min, priority, optional, sort, sorts, className, render(row), skeleton() }`. `width` is in
 * pixels; the column with none takes what is left and needs `min`. `sort` is the API's sort key; `sorts` is a list of
 * `{ key, label }` for a header that sorts more than one way. An `optional` column can be turned off, and drops out first when
 * there is no room, the lower its `priority` the sooner. With a `detail(row)` function, a row can open a second line under it
 * (`toggleDetail(key)`), which holds what `detail` builds and spans the whole row.
 */
export class DataTable {
  #columns;
  #getKey;
  #onOpen;
  #onSort;
  #detail;
  #open = new Set();
  #hidden = new Set();
  #disabled = new Set();
  #shown = [];
  #sort = { key: null, dir: 'desc' };
  #entries = new Map();
  #current = null;
  #selectedKey = null;
  #message = null;
  #loading = 0;
  #observer;
  #observed = null;

  constructor({ caption, columns, getKey, onOpen, onSort, detail, density = 'comfortable' }) {
    this.#columns = columns;
    this.#getKey = getKey;
    this.#onOpen = onOpen;
    this.#onSort = onSort;
    this.#detail = detail;
    this.colgroup = el('colgroup');
    this.headRow = el('tr');
    this.tbody = el('tbody');
    this.element = el('table', { class: 'table', dataset: { density } }, [
      el('caption', { class: 'sr-only', text: caption }),
      this.colgroup,
      el('thead', {}, this.headRow),
      this.tbody,
    ]);
    this.tbody.addEventListener('click', (event) => this.#click(event));
    this.tbody.addEventListener('keydown', (event) => this.#keydown(event));
    this.tbody.addEventListener('focusin', (event) => {
      const tr = event.target.closest?.('tr[data-key]');
      if (tr) this.#setCurrent(tr);
    });
    this.#observer = new ResizeObserver(() => this.#fit());
    this.#observer.observe(this.element);
    this.#fit();
  }

  #column(key) {
    return this.#columns.find((column) => column.key === key);
  }

  #visibleColumns() {
    return this.#shown.map((key) => this.#column(key));
  }

  #headerCell(column) {
    const sorts = column.sorts ?? (column.sort ? [{ key: column.sort, label: column.label }] : []);
    const attrs = { scope: 'col', class: column.className, dataset: { col: column.key } };
    const active = sorts.find((entry) => entry.key === this.#sort.key);
    if (active) attrs['aria-sort'] = this.#sort.dir === 'asc' ? 'ascending' : 'descending';
    if (sorts.length === 0) return el('th', attrs, column.label ? el('span', { text: column.label }) : el('span', { class: 'sr-only', text: column.srLabel ?? '' }));
    const parts = sorts.flatMap((entry, index) => {
      const on = entry.key === this.#sort.key;
      const direction = this.#sort.dir === 'asc' ? 'ascending' : 'descending';
      const button = el(
        'button',
        {
          type: 'button',
          class: 'th-sort',
          'aria-pressed': String(on),
          dataset: { sort: entry.key },
          title: on ? `Sorted by ${entry.label}, ${direction}. Click to reverse.` : `Sort by ${entry.label}`,
          on: { click: () => this.#onSort(entry.key) },
        },
        [el('span', { text: entry.label }), icon(on ? (this.#sort.dir === 'asc' ? 'arrow-up' : 'arrow-down') : 'sort')],
      );
      return index > 0 ? [el('span', { class: 'th-sep', 'aria-hidden': 'true', text: '\u00b7' }), button] : [button];
    });
    return el('th', attrs, parts);
  }

  #renderHeader() {
    const columns = this.#visibleColumns();
    const held = document.activeElement instanceof HTMLElement ? document.activeElement.closest('.th-sort')?.dataset.sort : undefined;
    this.colgroup.replaceChildren(...columns.map((column) => el('col', { style: column.width ? { width: `${column.width}px` } : {} })));
    this.headRow.replaceChildren(...columns.map((column) => this.#headerCell(column)));
    // The header is rebuilt when the sort changes; the button that was pressed keeps focus.
    if (held) this.headRow.querySelector(`.th-sort[data-sort="${held}"]`)?.focus({ preventScroll: true });
  }

  #buildRow(row) {
    const key = this.#getKey(row);
    return el(
      'tr',
      { tabindex: '-1', dataset: { key }, 'aria-current': key === this.#selectedKey ? 'true' : undefined },
      this.#visibleColumns().map((column) => el('td', { class: column.className, dataset: { col: column.key } }, column.render(row))),
    );
  }

  #buildDetail(row) {
    return el('tr', { class: 'is-detail' }, el('td', { class: 'cell-detail', colspan: String(this.#shown.length) }, this.#detail(row)));
  }

  #stops(node) {
    return [...node.querySelectorAll(INTERACTIVE)];
  }

  #demote(tr) {
    tr.tabIndex = -1;
    for (const node of this.#stops(tr)) node.tabIndex = -1;
  }

  // Only the current row, and what is in it, can be reached with Tab.
  #setCurrent(tr) {
    if (tr === this.#current) return;
    if (this.#current?.isConnected) this.#demote(this.#current);
    this.#current = tr;
    if (tr === null) return;
    tr.tabIndex = 0;
    for (const node of this.#stops(tr)) node.removeAttribute('tabindex');
  }

  #skeletonRow() {
    return el(
      'tr',
      { 'aria-hidden': 'true', class: 'is-skeleton' },
      this.#visibleColumns().map((column) => el('td', { class: column.className }, column.skeleton ? column.skeleton() : skeleton({ width: '60%', height: 12 }))),
    );
  }

  #renderBody(keepKey) {
    const previous = keepKey ?? this.#current?.dataset.key ?? null;
    this.#current = null;
    if (this.#loading > 0) {
      this.tbody.replaceChildren(...Array.from({ length: this.#loading }, () => this.#skeletonRow()));
      return;
    }
    if (this.#message !== null) {
      const cell = el('td', { class: 'cell-state', colspan: String(this.#shown.length) }, this.#message);
      this.tbody.replaceChildren(el('tr', { class: 'is-message', style: { height: 'auto' } }, cell));
      return;
    }
    const trs = [];
    for (const [key, entry] of this.#entries) {
      entry.tr = this.#buildRow(entry.row);
      this.#demote(entry.tr);
      trs.push(entry.tr);
      entry.detailTr = this.#detail && this.#open.has(key) ? this.#buildDetail(entry.row) : null;
      if (entry.detailTr) trs.push(entry.detailTr);
    }
    this.tbody.replaceChildren(...trs);
    this.#setCurrent((previous !== null ? this.#entries.get(previous)?.tr : undefined) ?? trs[0] ?? null);
  }

  #observe(parent) {
    if (parent && parent !== this.#observed) {
      this.#observer.observe(parent);
      this.#observed = parent;
    }
  }

  #fit() {
    const parent = this.element.parentElement;
    this.#observe(parent);
    const available = parent?.clientWidth ?? 0;
    let list = this.#columns.filter((column) => !this.#hidden.has(column.key) && !this.#disabled.has(column.key));
    if (available > 0) {
      const need = (columns) => columns.reduce((sum, column) => sum + (column.width ?? column.min ?? 0), 0);
      while (need(list) > available) {
        const drop = list.filter((column) => column.optional).sort((a, b) => a.priority - b.priority)[0];
        if (!drop) break;
        list = list.filter((column) => column !== drop);
      }
    }
    const keys = list.map((column) => column.key);
    if (keys.join('|') === this.#shown.join('|')) return;
    this.#shown = keys;
    this.#renderHeader();
    this.#renderBody();
  }

  #click(event) {
    const tr = event.target.closest('tr[data-key]');
    if (!tr || event.target.closest(INTERACTIVE) || event.target.closest('label')) return;
    this.#onOpen(this.#entries.get(tr.dataset.key).row, tr);
  }

  #keydown(event) {
    const tr = event.target.closest('tr[data-key]');
    if (!tr || event.ctrlKey || event.metaKey || event.altKey) return;
    const onRow = event.target === tr;
    if (event.key === 'Enter' && onRow) {
      event.preventDefault();
      this.#onOpen(this.#entries.get(tr.dataset.key).row, tr);
      return;
    }
    if (isTypingTarget(event.target)) return;
    const step = { j: 1, ArrowDown: 1, k: -1, ArrowUp: -1 }[event.key];
    if (step !== undefined && (onRow || event.key === 'j' || event.key === 'k')) {
      event.preventDefault();
      this.moveFocus(step, tr);
    } else if (onRow && (event.key === 'Home' || event.key === 'End')) {
      event.preventDefault();
      const all = [...this.tbody.querySelectorAll('tr[data-key]')];
      this.#focusTr(event.key === 'Home' ? all[0] : all[all.length - 1]);
    }
  }

  #focusTr(tr) {
    if (!tr) return;
    this.#setCurrent(tr);
    tr.focus({ preventScroll: true });
    tr.scrollIntoView({ block: 'nearest' });
  }

  /** Opens (or, with `open` false, closes) the line under a row that `detail` builds. Returns whether it is open now. */
  toggleDetail(key, open = !this.#open.has(key)) {
    if (!this.#detail) return false;
    const entry = this.#entries.get(key);
    if (open) this.#open.add(key);
    else this.#open.delete(key);
    if (!entry?.tr?.isConnected || open === Boolean(entry.detailTr)) return open;
    entry.detailTr?.remove();
    entry.detailTr = open ? this.#buildDetail(entry.row) : null;
    if (entry.detailTr) entry.tr.after(entry.detailTr);
    return open;
  }

  /** Whether the line under a row is open. */
  isDetailOpen(key) {
    return this.#open.has(key);
  }

  /** Shows these rows. A row that was the current one stays current when it is still there. */
  setRows(rows) {
    this.#message = null;
    this.#loading = 0;
    this.element.removeAttribute('aria-busy');
    const previous = this.#current?.dataset.key;
    const held = this.#heldFocus();
    this.#entries = new Map(rows.map((row) => [this.#getKey(row), { row, tr: null }]));
    this.#renderBody(previous);
    this.#restoreFocus(held);
  }

  /** What has keyboard focus inside the body: its row, its column, and what kind of control. */
  #heldFocus() {
    const active = document.activeElement;
    if (!(active instanceof HTMLElement) || !this.tbody.contains(active)) return null;
    const tr = active.closest('tr[data-key]');
    if (!tr) return null;
    return { key: tr.dataset.key, onRow: active === tr, column: active.closest('td')?.dataset.col, tag: active.tagName.toLowerCase() };
  }

  /** Puts focus back on the same kind of control in the same column of the same row, or on the row. */
  #restoreFocus(held) {
    if (held === null) return;
    const tr = this.#entries.get(held.key)?.tr;
    if (!tr?.isConnected) return;
    const control = held.onRow ? tr : (tr.querySelector(`td[data-col="${held.column}"] ${held.tag}`) ?? tr);
    control.focus({ preventScroll: true });
  }

  /** Shows `count` placeholder rows of the real row height. */
  setLoading(count) {
    this.#loading = count;
    this.element.setAttribute('aria-busy', 'true');
    this.#renderBody();
  }

  /** Shows a message (an empty or error state) in place of the rows, under the header. `null` shows the rows again. */
  setMessage(node) {
    this.#message = node;
    this.#loading = 0;
    this.element.removeAttribute('aria-busy');
    if (node !== null) this.#entries = new Map();
    this.#renderBody();
  }

  setSort(sort) {
    this.#sort = sort;
    this.#renderHeader();
  }

  setDensity(density) {
    this.element.dataset.density = density;
  }

  /** The optional columns the person turned off. */
  setHiddenColumns(keys) {
    this.#hidden = new Set(keys);
    this.#shown = [];
    this.#fit();
  }

  /** Turns a column on or off for a reason of the page's own (the reason column appears only when attempts are listed). */
  setColumnEnabled(key, enabled) {
    if (enabled === !this.#disabled.has(key)) return;
    if (enabled) this.#disabled.delete(key);
    else this.#disabled.add(key);
    this.#shown = [];
    this.#fit();
  }

  /** The labels of columns the person asked for that the window has no room for. */
  hiddenForFit() {
    return this.#columns.filter((column) => column.optional && !this.#hidden.has(column.key) && !this.#disabled.has(column.key) && !this.#shown.includes(column.key)).map((column) => column.label);
  }

  /** Replaces one row's contents, keeping keyboard focus on the same kind of control in the same column. */
  updateRow(key, row) {
    const entry = this.#entries.get(key);
    if (!entry?.tr?.isConnected) return;
    const old = entry.tr;
    const held = this.#heldFocus();
    const wasCurrent = old === this.#current;
    entry.row = row;
    entry.tr = this.#buildRow(row);
    this.#demote(entry.tr);
    old.replaceWith(entry.tr);
    if (wasCurrent) {
      this.#current = null;
      this.#setCurrent(entry.tr);
    }
    if (held?.key === key) this.#restoreFocus(held);
  }

  setSelected(key) {
    this.#selectedKey = key;
    for (const [entryKey, entry] of this.#entries) {
      if (entry.tr) {
        if (entryKey === key) entry.tr.setAttribute('aria-current', 'true');
        else entry.tr.removeAttribute('aria-current');
      }
    }
  }

  /** Puts keyboard focus on the row with this key, when it is on the page. Returns whether it was. */
  focusRow(key) {
    const tr = this.#entries.get(key)?.tr;
    if (!tr?.isConnected) return false;
    this.#focusTr(tr);
    return true;
  }

  /** Moves keyboard focus to the next (1) or previous (-1) row, from `from` or from the current row. */
  moveFocus(step, from = this.#current) {
    const all = [...this.tbody.querySelectorAll('tr[data-key]')];
    if (all.length === 0) return;
    const index = from ? all.indexOf(from) : -1;
    this.#focusTr(all[Math.max(0, Math.min(all.length - 1, index === -1 ? 0 : index + step))]);
  }

  get rowCount() {
    return this.#entries.size;
  }

  destroy() {
    this.#observer.disconnect();
  }
}
