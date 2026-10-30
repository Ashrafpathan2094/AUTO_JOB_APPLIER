// The address as the view of a page. A page's view (its filter, its sort, what is open) is read from the hash query when the page
// opens and when Back or Forward changes the address, and written back when the person changes it, so a view can be bookmarked and
// the Back button steps through the changes. A key that holds its default is left out of the address. On a page that takes the
// date range the range is always written, so a bookmark shows the same period.

import { daysBetween, parseDay } from './format.js';
import { hrefFor } from './router.js';
import { state } from './state.js';

const PRESETS = ['7d', '30d', '90d', 'all'];
const MAX_RANGE_DAYS = 3660;

/** The date range an address names (`range=30d`, or `range=custom&from=2026-10-01&to=2026-10-20`), or null when it names none. */
export function rangeOfQuery(query) {
  const value = query.get('range');
  if (PRESETS.includes(value)) return { preset: value, from: null, to: null };
  if (value !== 'custom') return null;
  const first = query.get('from');
  const second = query.get('to');
  if (parseDay(first) === null || parseDay(second) === null) return null;
  const [from, to] = first <= second ? [first, second] : [second, first];
  return daysBetween(from, to) + 1 > MAX_RANGE_DAYS ? null : { preset: 'custom', from, to };
}

/** The keys that name a date range in an address. */
export function rangeQuery(range = state.get('range')) {
  return range.preset === 'custom' ? { range: 'custom', from: range.from, to: range.to } : { range: range.preset };
}

/** A list of values from an address: a key given more than once, or values split by commas. Blank values are dropped. */
export function listOfQuery(query, name) {
  return query.getAll(name).flatMap((value) => value.split(',')).map((value) => value.trim()).filter(Boolean);
}

/**
 * Binds a page's view to the address. `read(query)` returns the whole view from a query (a default for every key that is not
 * there); `write(view)` returns the keys that differ from the default, as an object for `hrefFor`. `onView(view, source)` is
 * called after the view changed, with source `user` (by `set`) or `address` (Back, Forward, or an edited address). With `range`,
 * the page takes the date range: an address that names one sets it, and the range is written with the view.
 *
 * Returns `{ view, set(patch, { replace }), adopt(patch), sync(route), refresh() }`. `set` changes the view, writes the address
 * (a new history entry unless `replace`), and calls `onView`; `adopt` changes the view and nothing else; `sync(route)` is for the
 * page's `update(route)`; `refresh()` writes the address as it should be (the range changed, or the page just opened).
 */
export function bindAddress(ctx, { read, write, onView, range = false }) {
  const { router, signal } = ctx;
  const segments = () => ctx.route.segments;
  const queryOf = (view) => (range ? { ...write(view), ...rangeQuery() } : write(view));
  const readView = (query) => {
    if (range) {
      const named = rangeOfQuery(query);
      if (named !== null) state.set('range', named);
    }
    return read(query);
  };
  const same = (a, b) => JSON.stringify(write(a)) === JSON.stringify(write(b));

  let view = readView(ctx.route.query);

  function commit(replace) {
    const query = queryOf(view);
    if (hrefFor(segments(), query) === window.location.hash) return;
    if (replace) router.replaceQuery(query);
    else router.navigate(segments(), { query });
  }

  const address = {
    get view() {
      return view;
    },
    set(patch, { replace = false } = {}) {
      const next = typeof patch === 'function' ? patch(view) : { ...view, ...patch };
      if (same(next, view)) return false;
      view = next;
      commit(replace);
      onView?.(view, 'user');
      return true;
    },
    adopt(patch) {
      view = { ...view, ...patch };
    },
    sync(route) {
      const next = readView(route.query);
      if (same(next, view)) return false;
      view = next;
      onView?.(view, 'address');
      return true;
    },
    refresh() {
      commit(true);
    },
  };

  if (range) state.subscribe('range', () => address.refresh(), { signal });
  commit(true);
  return address;
}
