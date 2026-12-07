// A selection of rows: the ids of the rows picked, and the row each id was last seen as, so Copy and Export selected can work on rows
// that are not on the page now (the selection is kept across paging). One selection serves a DataTable and the custom lists (the
// Pipeline's cards, the written emails); the batch bar (batch-bar.js) reads it.

export class Selection {
  #rows = new Map();
  #listeners = new Set();
  /** The id last clicked, where a Shift+click range starts. */
  anchor = null;

  get size() {
    return this.#rows.size;
  }

  has(id) {
    return this.#rows.has(id);
  }

  ids() {
    return [...this.#rows.keys()];
  }

  /** The selected rows, as each was last seen. */
  rows() {
    return [...this.#rows.values()];
  }

  /** Calls `listener(selection)` after every change. Returns the function that stops it. */
  subscribe(listener) {
    this.#listeners.add(listener);
    return () => this.#listeners.delete(listener);
  }

  #emit() {
    for (const listener of this.#listeners) listener(this);
  }

  /** Adds (or, with `on` false, removes) these `[id, row]` pairs; one change however many. */
  toggleMany(pairs, on) {
    let changed = false;
    for (const [id, row] of pairs) {
      if (on && !this.#rows.has(id)) {
        this.#rows.set(id, row);
        changed = true;
      } else if (!on && this.#rows.delete(id)) {
        changed = true;
      }
    }
    if (changed) this.#emit();
  }

  /** Makes the selection exactly these `[id, row]` pairs. */
  set(pairs) {
    const next = new Map(pairs);
    const same = next.size === this.#rows.size && [...next.keys()].every((id) => this.#rows.has(id));
    this.#rows = next;
    if (!same) this.#emit();
  }

  clear() {
    this.anchor = null;
    if (this.#rows.size === 0) return;
    this.#rows.clear();
    this.#emit();
  }

  /** Keeps the row an id was last seen as up to date, without a change event. */
  refresh(id, row) {
    if (this.#rows.has(id)) this.#rows.set(id, row);
  }

  /** Drops the ids that `keep` does not name (rows that are gone). */
  retain(keep) {
    const gone = this.ids().filter((id) => !keep.has(id));
    if (gone.length > 0) this.toggleMany(gone.map((id) => [id]), false);
  }
}
