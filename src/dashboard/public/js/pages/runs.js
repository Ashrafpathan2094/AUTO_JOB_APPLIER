// The runs page: one row for each time the tool ran, newest first, with when it started, how long it took, whether it was a
// dry run, how many applications it made, skipped, and failed, what it left out, and why it stopped. A row opens to the
// search filters and limits the run used. A run in progress is always on top. The date range limits which runs are listed.

import { api, createLoader } from '../api.js';
import { bindAddress, listOfQuery, rangePhrase } from '../address.js';
import { chip, siteChip } from '../components/chip.js';
import { button, iconButton } from '../components/controls.js';
import { emptyState, errorCard, runCommands } from '../components/empty.js';
import { skeleton } from '../components/skeleton.js';
import { exportAction, tableBatchBar } from '../components/batch-actions.js';
import { DataTable } from '../components/table.js';
import { el } from '../dom.js';
import { dayKey, duration, exactTime, formatDateTime, humanize, NO_VALUE, number, parseTime, plural, relativeTime } from '../format.js';
import { hrefFor } from '../router.js';
import { rangeLabel, rangeParams, siteParams, state } from '../state.js';

const SKELETON_ROWS = 6;
const NOT_RECORDED = 'not recorded';
const KINDS_OF_ATTEMPT = 'application,unknown,site_only,skipped,failed';
const LEGACY_NOTE = 'This run is from before runs were logged, so its filters and limits were not recorded.';
const pad = (n) => String(n).padStart(2, '0');

const muted = (text, attrs = {}) => el('span', { class: 'muted', ...attrs, text });

/** The runs that started within the days of a range. A run in progress is always kept. With no range every run stays. */
export function runsInRange(runs, { from, to } = {}) {
  if (from === undefined || to === undefined) return runs;
  return runs.filter((run) => {
    if (run.inProgress) return true;
    const time = parseTime(run.startedAt);
    if (Number.isNaN(time)) return false;
    const day = dayKey(new Date(time));
    return day >= from && day <= to;
  });
}

const skippedTotal = (run) => Object.values(run.counts.skipped).reduce((sum, count) => sum + count, 0);

// ---------------------------------------------------------------------------------------------------------------- cells

function expanderCell(run, { isOpen, toggle }) {
  const open = isOpen(run.runId);
  const control = iconButton({ iconName: 'chevron', small: true, label: (open ? 'Hide' : 'Show') + ' the filters and limits of run ' + run.runId, className: 'run-expander' });
  control.setAttribute('aria-expanded', String(open));
  control.addEventListener('click', () => toggle(run.runId));
  return control;
}

// The link keeps the site switch as it is: the list holds only runs of the site it shows (every site under All), so the run's
// rows show either way. It sets the range to All time, since a run's rows can fall outside a range the list is kept to.
function runCell(run) {
  const href = hrefFor('/applications', { run: run.runId, range: 'all', kind: KINDS_OF_ATTEMPT, ...siteParams() });
  return el('span', { class: 'cell' }, [siteChip(run.portal), el('a', { class: 'run-id mono', href, title: 'Show the applications and attempts of this run', text: run.runId })]);
}

function startedCell(run) {
  const when = parseTime(run.startedAt);
  const today = !Number.isNaN(when) && dayKey(new Date(when)) === dayKey();
  const clock = today ? pad(new Date(when).getHours()) + ':' + pad(new Date(when).getMinutes()) : formatDateTime(run.startedAt);
  const relative = el('span', { class: 'cell__text muted', title: exactTime(run.startedAt), text: relativeTime(run.startedAt) });
  if (run.inProgress) {
    return el('div', { class: 'run-time' }, [el('span', { class: 'run-live' }, [el('span', { class: 'pulse-dot' }), el('span', { class: 'cell__text', text: 'running since ' + clock })]), relative]);
  }
  return el('div', { class: 'run-time' }, [el('span', { class: 'cell__text', title: exactTime(run.startedAt), text: formatDateTime(run.startedAt) || NO_VALUE }), relative]);
}

const durationCell = (run) => (run.inProgress ? muted('running') : run.durationMs === null ? muted(NO_VALUE, { title: 'No end was recorded for this run.' }) : el('span', { class: 'num', text: duration(run.durationMs) }));

const modeCell = (run) => (run.dryRun ? chip('Dry run', { tone: 'info', title: 'A dry run fills in the forms and submits nothing.' }) : chip('Live', { title: 'A live run submits applications.' }));

function skippedCell(run) {
  const total = skippedTotal(run);
  if (total === 0) return muted('0');
  const lines = Object.entries(run.counts.skipped).map(([reason, count]) => humanize(reason) + ': ' + count);
  return el('span', { class: 'num', title: lines.join('\n'), text: number(total) });
}

function leftOutCell(run) {
  const { leftOutCompanySite: site, leftOutUntrusted: untrusted } = run.counts;
  if (site === null && untrusted === null) return muted(NOT_RECORDED, { title: 'Runs from before the run log do not record what was left out.' });
  const title = plural(site ?? 0, 'job') + " that apply on the company's own site, " + plural(untrusted ?? 0, 'job') + ' with a link that could not be trusted';
  return el('span', { class: 'num', title, text: number((site ?? 0) + (untrusted ?? 0)) });
}

function stoppedCell(run) {
  if (run.inProgress) return muted('running');
  if (run.stoppedBecause) return el('span', { class: 'cell__text', title: run.stoppedBecause, text: run.stoppedBecause });
  if (run.filters === null) return muted(NOT_RECORDED, { title: LEGACY_NOTE });
  return muted('completed', { title: 'The run went through its search results without stopping early.' });
}

// ---------------------------------------------------------------------------------------------------------------- the details

const fact = (label, value) => el('div', { class: 'fact' }, [el('dt', { text: label }), el('dd', {}, value)]);
const words = (list) => (list.length === 0 ? muted('none') : el('div', { class: 'chips' }, list.map((word) => chip(word))));
const orAny = (value, unit) => (value === null || value === undefined ? muted('any') : value + (unit ? ' ' + unit : ''));

function detailOf(run) {
  if (run.filters === null || run.caps === null) return el('p', { class: 'run-detail__none', text: LEGACY_NOTE });
  const f = run.filters;
  return el('div', { class: 'run-detail' }, [
    el('section', {}, [
      el('p', { class: 'section__title', text: 'Search filters' }),
      el('dl', { class: 'facts' }, [
        fact('Keywords', words(f.keywords)),
        fact('Locations', words(f.locations)),
        fact('Experience', orAny(f.experienceYears, f.experienceYears === 1 ? 'year' : 'years')),
        fact('Job age', orAny(f.jobAgeDays, f.jobAgeDays === 1 ? 'day' : 'days')),
        fact('Pages searched', orAny(f.maxPages)),
        fact('Left out when the title has', words(f.excludeTitleKeywords)),
        fact('Needed in the title', words(f.requireTitleKeywords)),
        fact('Companies left out', words(f.excludeCompanies)),
      ]),
    ]),
    el('section', {}, [
      el('p', { class: 'section__title', text: 'Limits' }),
      el('dl', { class: 'facts facts--single' }, [
        fact('Applications in one run', orAny(run.caps.perRun)),
        fact('Applications to one company', orAny(run.caps.perCompany)),
        fact('Applications in one day', orAny(run.caps.perDay)),
        fact('Stop after failures in a row', orAny(run.caps.consecutiveFailures)),
      ]),
    ]),
  ]);
}

// ---------------------------------------------------------------------------------------------------------------- the page

export function mount(root, ctx) {
  const { signal } = ctx;
  const loader = createLoader(signal);
  let runs = [];
  let shown = [];
  let loaded = false;

  const address = bindAddress(ctx, {
    range: true,
    site: true,
    read: (query) => ({ expand: listOfQuery(query, 'expand').slice(0, 50) }),
    write: (view) => ({ expand: view.expand }),
    onView: (view) => syncDetails(view.expand),
  });

  const isOpen = (id) => address.view.expand.includes(id);
  const toggle = (id) => {
    const open = address.view.expand;
    address.set({ expand: open.includes(id) ? open.filter((entry) => entry !== id) : [...open, id] }, { replace: true });
  };

  const columns = [
    { key: 'expand', label: '', srLabel: 'Filters and limits', width: 40, className: 'col-center', render: (run) => expanderCell(run, { isOpen, toggle }), skeleton: () => skeleton({ width: 16, height: 16 }) },
    { key: 'run', label: 'Run', width: 176, render: runCell },
    { key: 'started', label: 'Started', width: 140, render: startedCell },
    { key: 'duration', label: 'Duration', width: 84, optional: true, priority: 50, render: durationCell },
    { key: 'mode', label: 'Mode', width: 84, optional: true, priority: 60, render: modeCell },
    { key: 'applied', label: 'Applied', width: 76, render: (run) => el('span', { class: 'num', text: number(run.counts.applied) }) },
    { key: 'skipped', label: 'Skipped', width: 76, render: skippedCell },
    { key: 'failed', label: 'Failed', width: 70, render: (run) => (run.counts.failed > 0 ? el('span', { class: 'num text-danger', text: number(run.counts.failed) }) : muted('0')) },
    { key: 'leftOut', label: 'Left out', width: 100, optional: true, priority: 40, render: leftOutCell },
    { key: 'stopped', label: 'Stopped because', min: 160, optional: true, priority: 30, render: stoppedCell },
  ];

  const table = new DataTable({
    caption: 'Runs',
    columns,
    getKey: (run) => run.runId,
    detail: detailOf,
    density: state.get('density'),
    selectable: { label: (run) => 'run ' + run.runId },
  });
  tableBatchBar({ table, ctx, noun: 'run', nouns: 'runs', actions: [exportAction({ table, filename: 'runs-selected.csv', noun: 'run', nouns: 'runs' })] });
  state.subscribe('density', (value) => table.setDensity(value), { signal });

  const note = el('p', { class: 'page-note' });
  const summary = el('span', { class: 'page-note', 'aria-live': 'polite' });
  root.replaceChildren(el('div', { class: 'page-head' }, [note, summary]), el('div', { class: 'table-card' }, table.element));

  /** Makes every row's line match the address: open for the runs it lists, closed for the rest. */
  function syncDetails(expand) {
    for (const run of shown) {
      const open = expand.includes(run.runId);
      if (table.isDetailOpen(run.runId) === open) continue;
      table.toggleDetail(run.runId, open);
      table.updateRow(run.runId, run);
    }
  }

  function noRuns() {
    const range = state.get('range');
    if (runs.length === 0) {
      return emptyState({ icon: 'runs', title: 'No runs yet', text: ['Run ', ...runCommands(), ' from the project folder; each run is listed here with what it did.'] });
    }
    return emptyState({
      icon: 'runs',
      title: 'No runs ' + rangePhrase(range),
      text: 'No run started in this period. Look further back to see the earlier ones.',
      actions: [button({ text: 'Show all time', variant: 'primary', onClick: () => state.set('range', { preset: 'all', from: null, to: null }) })],
    });
  }

  function show() {
    if (!loaded) return;
    const inRange = runsInRange(runs, rangeParams());
    shown = [...inRange.filter((run) => run.inProgress), ...inRange.filter((run) => !run.inProgress)];
    summary.textContent = inRange.length === runs.length ? plural(runs.length, 'run') : inRange.length + ' of ' + plural(runs.length, 'run');
    if (shown.length === 0) {
      table.setMessage(noRuns());
      return;
    }
    table.setQueryKey(JSON.stringify([rangeParams(), siteParams()]));
    table.setRows(shown);
    syncDetails(address.view.expand);
  }

  async function load({ quiet = false } = {}) {
    if (signal.aborted) return;
    const limited = Object.keys(rangeParams()).length > 0;
    note.textContent = limited
      ? 'Date range: ' + rangeLabel(state.get('range')) + '. Runs that started in that period are listed; a run in progress is always on top.'
      : 'All runs. A run in progress is always on top.';
    if (!quiet || !loaded) table.setLoading(SKELETON_ROWS);
    try {
      const result = await loader.run((s) => api.get('/api/runs', { ...rangeParams(), ...siteParams() }, { signal: s }));
      if (result === null) return;
      runs = result.value;
      loaded = true;
      show();
    } catch (error) {
      if (quiet && loaded) return;
      loaded = false;
      summary.textContent = '';
      table.setMessage(errorCard({ title: 'Could not load the runs', message: error.message, onRetry: () => load() }));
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
