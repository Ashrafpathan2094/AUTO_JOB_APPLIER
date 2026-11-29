// What the person chose, kept in one object and saved under one localStorage key: theme, sidebar, density, date range, the site
// (all, or one site), and the applications table's filters, sort, page size, and columns. The search text and the page number
// are not saved. Values are checked when they are read back, so a stale or edited entry falls back to a default instead of
// breaking the page.

import { addDays, dayKey, formatDay, parseDay } from './format.js';
import { cleanScoreFilter, leastScoreFilter } from './score-filter.js';

export const STORAGE_KEY = 'jobApplier.dashboard.v1';

export const KINDS = ['application', 'unknown', 'site_only', 'skipped', 'failed'];
export const DEFAULT_KINDS = ['application', 'unknown', 'site_only'];
/** The old name of the site_only kind, still read from saved states and old links. */
const LEGACY_KIND = 'naukri_only';

// The site ids the switch accepts: set by sites.js once the list is read; until then the ones the tool ships with (those of
// FALLBACK in sites.js). The saved choice is read against these before the list arrives, so a site missing here is lost.
let knownSiteIds = new Set(['naukri', 'indeed', 'wellfound']);

export function setKnownSites(ids) {
  knownSiteIds = new Set(ids);
}

export const isKnownSite = (value) => typeof value === 'string' && knownSiteIds.has(value);
export const SORT_KEYS = ['appliedAt', 'title', 'company', 'location', 'stage', 'match', 'questions', 'followUp', 'statusAt', 'aiScore'];
export const PAGE_SIZES = [25, 50, 100];
export const RANGE_PRESETS = ['7d', '30d', '90d', 'all', 'custom'];
export const OPTIONAL_COLUMNS = ['location', 'applied', 'status', 'match', 'ai', 'questions', 'stage', 'followUp'];

const MAX_LIST = 100;
const MAX_TEXT = 200;

export function defaultApplications() {
  return {
    kinds: [...DEFAULT_KINDS],
    stages: [],
    statuses: [],
    companies: [],
    runs: [],
    sources: [],
    // The score filters, as texts of score-filter.js: Naukri's own match, and the AI's score.
    match: null,
    ai: null,
    questions: null,
    starred: null,
    followUp: null,
    sort: 'appliedAt',
    dir: 'desc',
    pageSize: 50,
    columns: Object.fromEntries(OPTIONAL_COLUMNS.map((key) => [key, true])),
  };
}

const DEFAULTS = {
  theme: null,
  sidebarCollapsed: false,
  density: 'comfortable',
  range: { preset: '30d', from: null, to: null },
  site: 'all',
  // When the dashboard was last open or left, as an ISO time (the Overview's "since you were last here" reads it)
  lastSeenAt: null,
  applications: defaultApplications(),
  // Not saved
  search: '',
  page: 1,
};

const TRANSIENT = new Set(['search', 'page']);

const isObject = (value) => typeof value === 'object' && value !== null && !Array.isArray(value);
const oneOf = (value, allowed, fallback) => (allowed.includes(value) ? value : fallback);

function textList(value, allowed) {
  if (!Array.isArray(value)) return [];
  const seen = new Set();
  for (const item of value) {
    if (typeof item !== 'string' || item === '' || item.length > MAX_TEXT) continue;
    if (allowed === undefined || allowed.includes(item)) seen.add(item);
  }
  return [...seen].slice(0, MAX_LIST);
}

function cleanRange(value) {
  const range = isObject(value) ? value : {};
  const preset = oneOf(range.preset, RANGE_PRESETS, DEFAULTS.range.preset);
  let from = parseDay(range.from) === null ? null : range.from;
  let to = parseDay(range.to) === null ? null : range.to;
  if (from !== null && to !== null && from > to) [from, to] = [to, from];
  if (preset === 'custom' && (from === null || to === null)) return { ...DEFAULTS.range };
  return { preset, from: preset === 'custom' ? from : null, to: preset === 'custom' ? to : null };
}

function cleanApplications(value) {
  const input = isObject(value) ? value : {};
  const base = defaultApplications();
  // A state saved before the kind was renamed still names the old kind.
  const kinds = textList(Array.isArray(input.kinds) ? input.kinds.map((kind) => (kind === LEGACY_KIND ? 'site_only' : kind)) : input.kinds, KINDS);
  const columns = isObject(input.columns) ? input.columns : {};
  return {
    kinds: kinds.length > 0 ? kinds : base.kinds,
    stages: textList(input.stages),
    statuses: textList(input.statuses),
    companies: textList(input.companies),
    runs: textList(input.runs),
    sources: textList(input.sources, ['ai', 'note', 'rule', 'cache', 'human', 'guess']),
    // A state saved before the score box held Naukri's match as its least score, `matchMin`.
    match: 'match' in input ? cleanScoreFilter(input.match, { unscored: false }) : leastScoreFilter(input.matchMin),
    ai: cleanScoreFilter(input.ai),
    questions: oneOf(input.questions, ['yes', 'no'], null),
    starred: oneOf(input.starred, ['yes', 'no'], null),
    followUp: oneOf(input.followUp, ['due'], null),
    sort: oneOf(input.sort, SORT_KEYS, base.sort),
    dir: oneOf(input.dir, ['asc', 'desc'], base.dir),
    pageSize: oneOf(input.pageSize, PAGE_SIZES, base.pageSize),
    columns: Object.fromEntries(OPTIONAL_COLUMNS.map((key) => [key, columns[key] !== false])),
  };
}

const CLEANERS = {
  theme: (value) => oneOf(value, ['dark', 'light'], null),
  sidebarCollapsed: (value) => value === true,
  density: (value) => oneOf(value, ['comfortable', 'compact'], 'comfortable'),
  range: cleanRange,
  site: (value) => (value === 'all' || isKnownSite(value) ? value : 'all'),
  lastSeenAt: (value) => (typeof value === 'string' && value.length <= MAX_TEXT && !Number.isNaN(Date.parse(value)) ? value : null),
  applications: cleanApplications,
  search: (value) => (typeof value === 'string' ? value.slice(0, MAX_TEXT) : ''),
  page: (value) => (Number.isInteger(value) && value >= 1 ? value : 1),
};

function load() {
  const loaded = structuredClone(DEFAULTS);
  try {
    const saved = JSON.parse(localStorage.getItem(STORAGE_KEY) ?? 'null');
    if (isObject(saved)) {
      for (const key of Object.keys(CLEANERS)) {
        if (!TRANSIENT.has(key) && key in saved) loaded[key] = CLEANERS[key](saved[key]);
      }
    }
  } catch {
    // Storage that cannot be read, or text that is not JSON, means the defaults.
  }
  return loaded;
}

const values = load();
const listeners = new Map();
let saveTimer = 0;

function save() {
  window.clearTimeout(saveTimer);
  saveTimer = window.setTimeout(() => {
    const saved = Object.fromEntries(Object.entries(values).filter(([key]) => !TRANSIENT.has(key)));
    try {
      localStorage.setItem(STORAGE_KEY, JSON.stringify(saved));
    } catch {
      // Storage that is full or blocked: the choices last until the page is closed.
    }
  }, 100);
}

function notify(key, value, previous) {
  for (const listener of [...(listeners.get(key) ?? [])]) listener(value, previous);
}

export const state = {
  /** The value for a key. Objects are copies: change one with `set` or `patch`. */
  get(key) {
    return structuredClone(values[key]);
  },

  set(key, value) {
    const previous = values[key];
    const next = CLEANERS[key](value);
    if (JSON.stringify(previous) === JSON.stringify(next)) return;
    values[key] = next;
    if (!TRANSIENT.has(key)) save();
    notify(key, structuredClone(next), structuredClone(previous));
  },

  /** Changes some fields of an object value. */
  patch(key, partial) {
    this.set(key, { ...values[key], ...partial });
  },

  /** Calls `fn(value, previous)` whenever the key changes. Returns a function that stops it; a `signal` stops it too. */
  subscribe(key, fn, { signal } = {}) {
    const set = listeners.get(key) ?? new Set();
    listeners.set(key, set);
    set.add(fn);
    const stop = () => set.delete(fn);
    signal?.addEventListener('abort', stop, { once: true });
    return stop;
  },
};

/** The `from` and `to` days for a request, as the date range control has them. An empty object means all time. */
export function rangeParams(range = values.range) {
  const today = dayKey();
  if (range.preset === '7d') return { from: addDays(today, -6), to: today };
  if (range.preset === '30d') return { from: addDays(today, -29), to: today };
  if (range.preset === '90d') return { from: addDays(today, -89), to: today };
  if (range.preset === 'custom' && range.from !== null && range.to !== null) return { from: range.from, to: range.to };
  return {};
}

/** The `site` key for a request, as the site switch has it. An empty object means every site. */
export function siteParams(site = values.site) {
  return site === 'all' ? {} : { site };
}

/** The range in words: "Last 30 days", "All time", "12 Oct to 30 Oct". */
export function rangeLabel(range = values.range) {
  if (range.preset === '7d') return 'Last 7 days';
  if (range.preset === '30d') return 'Last 30 days';
  if (range.preset === '90d') return 'Last 90 days';
  if (range.preset === 'custom' && range.from !== null && range.to !== null) return `${formatDay(range.from)} \u2013 ${formatDay(range.to)}`;
  return 'All time';
}

// Messages between parts of the page that do not know each other: 'data-changed' (a sync finished, or a run added
// applications) and 'summary' (the shell read the totals again).
const bus = new EventTarget();

export function emit(name, detail) {
  bus.dispatchEvent(new CustomEvent(name, { detail }));
}

/** Listens for a message until the `signal` aborts. Returns a function that stops it. */
export function on(name, handler, { signal } = {}) {
  const listener = (event) => handler(event.detail);
  bus.addEventListener(name, listener, { signal });
  return () => bus.removeEventListener(name, listener);
}
