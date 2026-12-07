// The companies page: one row for each company the owner has applied to, with how many applications, how many outcomes are unknown,
// the newest site status, the stages the applications are in, the average match, whether the per-company limit is reached,
// and a trend. A company's name opens the applications page filtered to it. The date range limits which applications are counted.

import { api, createLoader } from '../api.js';
import { bindAddress, rangePhrase, rangeQuery } from '../address.js';
import { loadTrackedApplications } from '../applications-data.js';
import { chip, matchBar, monogram, stageLabel, statusChip } from '../components/chip.js';
import { button } from '../components/controls.js';
import { emptyState, errorCard, runCommands } from '../components/empty.js';
import { skeleton } from '../components/skeleton.js';
import { sparkline } from '../components/sparkline.js';
import { exportAction, tableBatchBar } from '../components/batch-actions.js';
import { DataTable } from '../components/table.js';
import { el, icon } from '../dom.js';
import { exactTime, NO_VALUE, number, parseTime, plural, relativeTime } from '../format.js';
import { hrefFor } from '../router.js';
import { siteName } from '../sites.js';
import { rangeLabel, rangeParams, siteParams, state } from '../state.js';

const SORT_KEYS = ['company', 'applications', 'unknown', 'newest', 'match', 'cap'];
const DEFAULT_SORT = 'applications';
const DEFAULT_DIR = { company: 'asc', applications: 'desc', unknown: 'desc', newest: 'desc', match: 'desc', cap: 'desc' };
const STAGE_ORDER = ['applied', 'viewed', 'shortlisted', 'interview', 'offer', 'rejected', 'withdrawn', 'unknown', 'none'];
const SEARCH_DEBOUNCE_MS = 250;
const SKELETON_ROWS = 10;
const UNNAMED = 'No company name';
const LEFT_QUOTE = String.fromCharCode(0x201c);
const RIGHT_QUOTE = String.fromCharCode(0x201d);

const keyOf = (name) => String(name ?? '').trim().toLowerCase();

/**
 * The companies of the applications in a date range, in the shape the API gives them. The API's own list is for all time and
 * carries the cap and the 30-day trend; those are not limited by the range, so they are taken from it by name.
 */
export function companiesOf(rows, all) {
  const known = new Map(all.map((company) => [keyOf(company.company), company]));
  const groups = new Map();
  for (const row of rows) {
    const key = keyOf(row.company);
    const group = groups.get(key) ?? [];
    group.push(row);
    groups.set(key, group);
  }
  const list = [];
  for (const [key, group] of groups) {
    const spellings = new Map();
    for (const row of group) spellings.set(row.company.trim(), (spellings.get(row.company.trim()) ?? 0) + 1);
    const name = [...spellings.entries()].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))[0][0];
    let newest = null;
    const stages = new Map();
    const scores = [];
    const bySite = {};
    const unknownBySite = {};
    for (const row of group) {
      stages.set(row.stage, (stages.get(row.stage) ?? 0) + 1);
      bySite[row.portal] = (bySite[row.portal] ?? 0) + 1;
      if (row.kind === 'unknown') unknownBySite[row.portal] = (unknownBySite[row.portal] ?? 0) + 1;
      if (typeof row.naukri?.arsScore === 'number') scores.push(row.naukri.arsScore);
      const time = parseTime(row.status?.at);
      if (row.status?.text && !Number.isNaN(time) && (newest === null || time > newest.time)) newest = { value: row.status.text, at: row.status.at, time };
    }
    const server = known.get(key);
    list.push({
      company: name,
      applications: group.length,
      unknown: group.filter((row) => row.kind === 'unknown').length,
      newestStatus: newest?.value ?? null,
      newestAt: newest?.at ?? null,
      stages: STAGE_ORDER.filter((stage) => stages.has(stage)).map((stage) => ({ stage, count: stages.get(stage) })),
      avgMatch: scores.length > 0 ? Math.round((scores.reduce((sum, score) => sum + score, 0) / scores.length) * 10) / 10 : null,
      capReached: server?.capReached ?? false,
      bySite,
      capReachedBySite: server?.capReachedBySite ?? {},
      unknownBySite,
      spark: server?.spark ?? [],
    });
  }
  return list;
}

const COMPARE = {
  company: (a, b) => a.company.localeCompare(b.company),
  applications: (a, b) => a.applications - b.applications,
  unknown: (a, b) => a.unknown - b.unknown,
  newest: (a, b) => (parseTime(a.newestAt) || 0) - (parseTime(b.newestAt) || 0),
  match: (a, b) => (a.avgMatch ?? -1) - (b.avgMatch ?? -1),
  cap: (a, b) => Number(a.capReached) - Number(b.capReached),
};

/** The rows in the order asked. A tie is settled by the name, so the order never jumps about. */
export function sortCompanies(list, key, dir) {
  const sign = dir === 'asc' ? 1 : -1;
  return [...list].sort((a, b) => sign * COMPARE[key](a, b) || a.company.localeCompare(b.company));
}

const muted = (text, attrs = {}) => el('span', { class: 'muted', ...attrs, text });

// ---------------------------------------------------------------------------------------------------------------- cells

function companyCell(row) {
  const name = row.company || UNNAMED;
  const link = row.company
    ? el('a', { class: 'job__title', href: hrefFor('/applications', { company: row.company, ...rangeQuery() }), title: 'Show the applications to ' + name, text: name })
    : el('span', { class: 'job__title', title: name, text: name });
  return el('div', { class: 'job' }, [monogram(row.company), el('div', { class: 'job__text' }, link)]);
}

const companySkeleton = () =>
  el('div', { class: 'job' }, [skeleton({ width: 28, height: 28, shape: 'circle' }), el('div', { style: { flex: '1' } }, skeleton({ width: '55%', height: 12 }))]);

const applicationsCell = (row) => el('span', { class: 'num', text: number(row.applications) });

/** Where the unknown outcomes are, to check each on its site: "Naukri", or "Naukri (2) and Wellfound (1)". */
function unknownSites(row) {
  const parts = Object.entries(row.unknownBySite ?? {}).filter(([, count]) => count > 0);
  if (parts.length === 0) return 'their site';
  if (parts.length === 1) return siteName(parts[0][0]);
  const words = parts.map(([site, count]) => siteName(site) + ' (' + count + ')');
  return words.slice(0, -1).join(', ') + ' and ' + words[words.length - 1];
}

function unknownCell(row) {
  if (row.unknown === 0) return muted('0');
  return chip(String(row.unknown), { tone: 'warn', title: plural(row.unknown, 'outcome') + ' to check on ' + unknownSites(row) + ': Apply was clicked and no confirmation was seen.' });
}

function newestCell(row) {
  if (!row.newestStatus) return muted(NO_VALUE, { title: 'Naukri has no status for these applications yet.' });
  const when = relativeTime(row.newestAt);
  return el('span', { class: 'cell' }, [
    statusChip(row.newestStatus),
    when === NO_VALUE ? null : el('span', { class: 'cell__text muted', title: exactTime(row.newestAt), text: when }),
  ]);
}

function stagesCell(row) {
  const text = row.stages.map((entry) => stageLabel(entry.stage) + ' ' + entry.count).join(', ');
  const parts = row.stages.map((entry) => el('span', { class: 'stage-bar__part', style: { flexGrow: entry.count, background: 'var(--stage-' + entry.stage + ')' } }));
  return el('span', { class: 'stage-bar', role: 'img', 'aria-label': 'Stages: ' + text, title: text }, parts);
}

function matchCell(row) {
  if (row.avgMatch === null) return muted(NO_VALUE, { title: 'Naukri has not scored these applications yet.' });
  const bar = matchBar(row.avgMatch);
  bar.title = 'Average Naukri match score: ' + row.avgMatch + ' of 100';
  return bar;
}

/** "Naukri 2, Indeed 1": the applications by site. */
function bySiteCell(row) {
  const parts = Object.entries(row.bySite ?? {}).filter(([, count]) => count > 0);
  if (parts.length === 0) return muted(NO_VALUE);
  const text = parts.map(([site, count]) => siteName(site) + ' ' + count).join(', ');
  return el('span', { class: 'cell__text', title: text, text });
}

/** The sites on which the limit is reached: it counts each site on its own. */
function capCell(row) {
  const reached = Object.entries(row.capReachedBySite ?? {}).filter(([, value]) => value === true).map(([site]) => siteName(site));
  if (reached.length === 0) return muted(NO_VALUE);
  return chip(reached.join(', ') + ': cap reached', { className: 'chip--plain', title: 'The tool has applied to as many jobs here as its limit for one company allows on ' + reached.join(' and ') + ', so it skips this company there now. The limit counts each site on its own.' });
}

function trendCell(row) {
  if (row.spark.length === 0) return muted(NO_VALUE);
  return sparkline(row.spark, { label: 'Applications per day, last 30 days' });
}

// ---------------------------------------------------------------------------------------------------------------- the page

export function mount(root, ctx) {
  const { signal } = ctx;
  const loader = createLoader(signal);
  let companies = [];
  let everyCompany = 0;
  let loaded = false;
  let searchTimer = 0;

  const address = bindAddress(ctx, {
    range: true,
    site: true,
    read: (query) => {
      const sort = SORT_KEYS.includes(query.get('sort')) ? query.get('sort') : DEFAULT_SORT;
      const dir = ['asc', 'desc'].includes(query.get('dir')) ? query.get('dir') : DEFAULT_DIR[sort];
      return { q: (query.get('q') ?? '').trim().slice(0, 200), sort, dir };
    },
    write: (view) => ({
      q: view.q || undefined,
      sort: view.sort === DEFAULT_SORT ? undefined : view.sort,
      dir: view.dir === DEFAULT_DIR[view.sort] ? undefined : view.dir,
    }),
    onView: (view, source) => {
      table.setSort({ key: view.sort, dir: view.dir });
      if (source === 'address' && search.value.trim() !== view.q) search.value = view.q;
      show();
    },
  });

  const columns = [
    { key: 'company', label: 'Company', min: 170, sort: 'company', render: companyCell, skeleton: companySkeleton },
    { key: 'applications', label: 'Applications', width: 100, sort: 'applications', render: applicationsCell },
    { key: 'bySite', label: 'By site', width: 150, optional: true, priority: 65, render: bySiteCell },
    { key: 'unknown', label: 'Unknown outcomes', width: 136, optional: true, priority: 60, sort: 'unknown', render: unknownCell },
    { key: 'newest', label: 'Newest site status', width: 188, optional: true, priority: 70, sort: 'newest', render: newestCell },
    { key: 'stages', label: 'Stages', width: 104, optional: true, priority: 40, render: stagesCell },
    { key: 'match', label: 'Average match', width: 112, optional: true, priority: 50, sort: 'match', render: matchCell },
    { key: 'cap', label: 'Cap', width: 100, optional: true, priority: 30, sort: 'cap', render: capCell },
    { key: 'trend', label: 'Trend', width: 84, optional: true, priority: 20, render: trendCell, skeleton: () => skeleton({ width: 64, height: 20 }) },
  ];

  const table = new DataTable({
    caption: 'Companies',
    columns,
    getKey: (row) => keyOf(row.company),
    density: state.get('density'),
    selectable: { label: (row) => row.company || 'no company' },
    onOpen: (row) => {
      if (row.company) ctx.router.navigate('/applications', { query: { company: row.company, ...rangeQuery() } });
    },
    onSort: (key) => {
      const { sort, dir } = address.view;
      address.set({ sort: key, dir: sort === key ? (dir === 'asc' ? 'desc' : 'asc') : DEFAULT_DIR[key] });
    },
  });
  table.setSort({ key: address.view.sort, dir: address.view.dir });
  state.subscribe('density', (value) => table.setDensity(value), { signal });
  tableBatchBar({ table, ctx, noun: 'company', nouns: 'companies', actions: [exportAction({ table, filename: 'companies-selected.csv', noun: 'company', nouns: 'companies' })] });

  const search = el('input', {
    type: 'search',
    class: 'input',
    placeholder: 'Search companies',
    'aria-label': 'Search companies',
    autocomplete: 'off',
    spellcheck: 'false',
    value: address.view.q,
    dataset: { pageSearch: '' },
  });
  const commitSearch = () => {
    window.clearTimeout(searchTimer);
    address.set({ q: search.value.trim() }, { replace: true });
  };
  search.addEventListener('input', () => {
    window.clearTimeout(searchTimer);
    searchTimer = window.setTimeout(commitSearch, SEARCH_DEBOUNCE_MS);
  });
  search.addEventListener('keydown', (event) => {
    if (event.key === 'Escape' && search.value !== '') {
      event.stopPropagation();
      search.value = '';
      commitSearch();
    }
  });
  signal.addEventListener('abort', () => window.clearTimeout(searchTimer), { once: true });

  const summary = el('span', { class: 'toolbar__note', 'aria-live': 'polite' });
  const note = el('p', { class: 'page-note' });
  root.replaceChildren(
    el('div', { class: 'apps' }, [
      el('div', { class: 'toolbar' }, [el('div', { class: 'toolbar__search', role: 'search' }, [icon('search'), search]), summary]),
      note,
      el('div', { class: 'table-card' }, table.element),
    ]),
  );

  function noCompanies() {
    const range = state.get('range');
    // With no company at all, in any period, the page says so; the range only matters when there are some.
    if (range.preset === 'all' || everyCompany === 0) {
      return emptyState({
        icon: 'companies',
        title: 'No companies yet',
        text: ['Run ', ...runCommands(), ' from the project folder; each company appears here once the tool has applied to it.'],
      });
    }
    return emptyState({
      icon: 'companies',
      title: 'No applications ' + rangePhrase(range),
      text: 'Nothing was applied to in this period. Look further back to see the companies.',
      actions: [button({ text: 'Show all time', variant: 'primary', onClick: () => state.set('range', { preset: 'all', from: null, to: null }) })],
    });
  }

  /** What the table shows now: the loaded companies, narrowed by the search, in the sort order. */
  function show() {
    if (!loaded) return;
    const { q, sort, dir } = address.view;
    const needle = q.toLowerCase();
    const list = sortCompanies(companies.filter((company) => needle === '' || company.company.toLowerCase().includes(needle)), sort, dir);
    const all = plural(companies.length, 'company', 'companies');
    summary.textContent = q === '' ? all : list.length + ' of ' + all;
    if (list.length > 0) {
      // The selection is of the search and the sort: changing either clears it.
      table.setQueryKey(JSON.stringify([q, sort, dir, rangeParams(), siteParams()]));
      table.setRows(list);
    } else if (companies.length === 0) {
      table.setMessage(noCompanies());
    } else {
      const clear = () => {
        search.value = '';
        commitSearch();
      };
      const title = 'No company matches ' + LEFT_QUOTE + q + RIGHT_QUOTE;
      table.setMessage(emptyState({ icon: 'search', title, text: 'Check the spelling, or clear the search.', actions: [button({ text: 'Clear search', variant: 'primary', onClick: clear })] }));
    }
  }

  async function load({ quiet = false } = {}) {
    if (signal.aborted) return;
    const limited = Object.keys(rangeParams()).length > 0;
    note.textContent = limited
      ? 'Date range: ' + rangeLabel(state.get('range')) + '. Applications are counted in that period; the cap and the 30-day trend are not limited by it.'
      : 'All time. The cap and the 30-day trend are not limited by the date range.';
    if (!quiet || !loaded) table.setLoading(SKELETON_ROWS);
    try {
      const result = await loader.run(async (s) => {
        const params = { ...rangeParams(), ...siteParams() };
        // The API lists every company for all time; with a range the companies are worked out from the applications in it.
        const [all, ranged] = await Promise.all([api.get('/api/companies', siteParams(), { signal: s }), limited ? loadTrackedApplications({ params, signal: s }) : null]);
        return { list: limited ? companiesOf(ranged.rows, all) : all, every: all.length };
      });
      if (result === null) return;
      companies = result.value.list;
      everyCompany = result.value.every;
      loaded = true;
      show();
    } catch (error) {
      if (quiet && loaded) return;
      loaded = false;
      summary.textContent = '';
      table.setMessage(errorCard({ title: 'Could not load the companies', message: error.message, onRetry: () => load() }));
    }
  }

  state.subscribe('range', () => load(), { signal });
  state.subscribe('site', () => load(), { signal });
  ctx.onDataChanged(() => load({ quiet: true }));
  void load();

  return {
    update(route) {
      address.sync(route);
    },
    unmount() {
      table.destroy();
    },
  };
}
