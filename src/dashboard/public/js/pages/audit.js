// The audit page: every AI call the tool made (data/ai-usage.jsonl), with its tokens, when, and what for. Five figures for the date
// range, a chart of the tokens used each day by provider, three tables that sum the calls by purpose, by provider and model, and
// by command and run, and the list of the calls, with filters for the provider, purpose, command, and outcome, paging, and an
// export. Lines are written from the version that added the log on, so an older call is not here.
//
// Every text of a call (the command, the model, the failure kind, the reference to the job or post) comes from a file, so each
// goes in as text, never as markup.

import { api, createLoader, isAbort, queryOf } from '../api.js';
import { bindAddress, rangePhrase } from '../address.js';
import { legend } from '../charts/common.js';
import { createStackedChart } from '../charts/stacked.js';
import { card } from '../components/card.js';
import { chip } from '../components/chip.js';
import { button, selectControl } from '../components/controls.js';
import { emptyState, errorCard } from '../components/empty.js';
import { kpiCard } from '../components/kpi.js';
import { skeletonCard } from '../components/skeleton.js';
import { exportAction, tableBatchBar } from '../components/batch-actions.js';
import { simpleTable } from '../components/simple-table.js';
import { DataTable } from '../components/table.js';
import { toast } from '../components/toast.js';
import { el, keepFocus } from '../dom.js';
import { duration, exactTime, formatDateTime, formatDay, NO_VALUE, number, percent, plural, relativeTime } from '../format.js';
import { hrefFor } from '../router.js';
import { rangeLabel, rangeParams, state } from '../state.js';

const PAGE_SIZES = [25, 50, 100];
const DEFAULT_PAGE_SIZE = 50;
const SKELETON_ROWS = 10;
const CHART_HEIGHT = 240;
/** One hue for each provider, in this order; a provider's place is its place among every provider the log holds, so its colour holds as the range changes. */
const PROVIDER_HUES = ['violet', 'teal', 'amber', 'rose', 'blue', 'green'];
/** The words for each purpose of a call, as src/dashboard/audit.ts PURPOSE_LABELS has them. */
const PURPOSE_WORDS = {
  answer: 'Screening answer',
  guess: 'Best guess',
  note: 'Wellfound note',
  email: 'Email',
  whatsapp: 'WhatsApp message',
  match: 'Job match',
  company_site_match: 'Company-site match',
  post: 'LinkedIn post',
  test: 'test-ai',
  other: 'Other',
};
const purposeWord = (purpose) => (Object.hasOwn(PURPOSE_WORDS, purpose) ? PURPOSE_WORDS[purpose] : purpose);

const muted = (text, attrs = {}) => el('span', { class: 'muted', ...attrs, text });
const count = (value) => (typeof value === 'number' ? el('span', { class: 'num', text: number(value) }) : muted(NO_VALUE, { title: 'The provider reported no count.' }));
const providerColour = (provider, every) => `var(--c-${PROVIDER_HUES[Math.max(0, every.indexOf(provider)) % PROVIDER_HUES.length]})`;

/** The tokens per call, over the calls that carried a count; null when none did. */
const perCall = (sums) => (sums.calls - sums.withoutCounts > 0 ? Math.round(sums.totalTokens / (sums.calls - sums.withoutCounts)) : null);
/** The share of the prompt tokens that were served from the cache; null when there were no prompt tokens. */
const cachedShare = (sums) => (sums.promptTokens > 0 ? sums.cachedTokens / sums.promptTokens : null);

// ---------------------------------------------------------------------------------------------------------------- the figures

function figures(view) {
  const { totals, today, allTime } = view;
  const share = cachedShare(totals);
  const perCallNow = perCall(totals);
  return el('div', { class: 'audit-kpis' }, [
    kpiCard({
      label: 'Tokens',
      icon: 'bolt',
      hue: 'violet',
      value: number(totals.totalTokens),
      caption: { text: number(allTime.totalTokens) + ' all time' },
      help: 'The tokens the AI calls of this period used: the provider’s own total, or the prompt and the reply added when it gave none.',
    }),
    kpiCard({ label: 'Calls', icon: 'layers', hue: 'blue', value: number(totals.calls), caption: { text: number(today.calls) + ' today' }, help: 'Every try at a provider counts as a call, so a provider that fails and the next that answers are two.' }),
    kpiCard({
      label: 'Failed calls',
      icon: 'warning',
      hue: 'rose',
      value: number(totals.failed),
      caption: { text: totals.calls > 0 ? percent(totals.failed / totals.calls) + ' of the calls' : 'no calls' },
      help: 'Calls the provider did not answer: a rate limit, an error, or a reply that could not be used.',
    }),
    kpiCard({
      label: 'Cached share',
      icon: 'percent',
      hue: 'teal',
      value: share === null ? NO_VALUE : percent(share),
      caption: { text: 'of the prompt tokens' },
      help: 'The part of the prompt tokens a provider served from its cache, which it counts at a lower price or not at all.',
    }),
    kpiCard({
      label: 'Tokens per call',
      icon: 'target',
      hue: 'amber',
      value: perCallNow === null ? NO_VALUE : number(perCallNow),
      caption: { text: totals.withoutCounts > 0 ? plural(totals.withoutCounts, 'call') + ' without a count' : 'every call had a count' },
      help: 'The tokens divided by the calls that carried a count.',
    }),
  ]);
}

// ---------------------------------------------------------------------------------------------------------------- the chart

function chartBody(view) {
  const every = view.filters.providers;
  const keys = view.providers.map((provider) => ({ key: provider, label: provider, color: providerColour(provider, every) }));
  // The calls would share the token axis and read near zero, so the day's calls go in the tooltip's heading instead of a line.
  const points = view.byDay.map((entry) => ({
    label: formatDay(entry.day),
    title: formatDay(entry.day, { weekday: true }) + ': ' + plural(entry.calls, 'call'),
    parts: entry.byProvider,
    line: 0,
  }));
  return { keys, points };
}

// ---------------------------------------------------------------------------------------------------------------- the summary tables

const sumColumns = [
  { label: 'Calls', width: 70, render: (row) => el('span', { class: 'num', text: number(row.calls) }) },
  { label: 'Failed', width: 70, render: (row) => (row.failed > 0 ? el('span', { class: 'num text-danger', text: number(row.failed) }) : muted('0')) },
  { label: 'Tokens', width: 96, render: (row) => el('span', { class: 'num', text: number(row.totalTokens) }) },
];

const noCalls = () => el('p', { class: 'page-note audit-none', text: 'No calls in this period.' });

function purposeTable(rows) {
  if (rows.length === 0) return noCalls();
  return simpleTable({
    caption: 'Tokens by purpose',
    columns: [{ label: 'Purpose', render: (row) => el('span', { class: 'cell__text', title: row.purpose, text: row.label }) }, ...sumColumns],
    rows,
  });
}

function providerTable(rows) {
  if (rows.length === 0) return noCalls();
  return simpleTable({
    caption: 'Tokens by provider and model',
    columns: [
      { label: 'Provider', width: 120, render: (row) => el('span', { class: 'cell__text', title: row.provider, text: row.provider }) },
      { label: 'Model', render: (row) => el('span', { class: 'cell__text mono', title: row.model, text: row.model }) },
      ...sumColumns,
    ],
    rows,
  });
}

/** A run of an apply command links to the Runs page, where that run is listed; any other run is its id as text. */
function runCell(row) {
  if (row.runId === null) return muted(NO_VALUE, { title: 'This command has no run id.' });
  const id = el('span', { class: 'mono', text: row.runId });
  if (!row.command.startsWith('apply:')) return id;
  return el('a', { class: 'run-id mono', href: hrefFor('/runs'), title: 'Open the Runs page', text: row.runId });
}

function commandTable(rows) {
  if (rows.length === 0) return noCalls();
  return simpleTable({
    caption: 'Tokens by command and run',
    columns: [
      { label: 'Command', width: 150, render: (row) => el('span', { class: 'cell__text mono', title: row.command, text: row.command }) },
      { label: 'Run', render: runCell },
      { label: 'Last call', width: 130, render: (row) => el('span', { class: 'cell__text', title: exactTime(row.lastAt), text: formatDateTime(row.lastAt) || NO_VALUE }) },
      ...sumColumns,
    ],
    rows,
  });
}

// ---------------------------------------------------------------------------------------------------------------- the list

const whenCell = (row) => el('span', { class: 'cell__text', title: exactTime(row.at), text: formatDateTime(row.at) || NO_VALUE });
const textCell = (value, className) => (value ? el('span', { class: ['cell__text', className], title: value, text: value }) : muted(NO_VALUE));

function purposeCell(row) {
  const word = purposeWord(row.purpose);
  return el('span', { class: 'cell' }, [el('span', { class: 'cell__text', title: row.purpose, text: word }), row.correction ? chip('Again', { title: 'A second ask, made after the first reply was refused.' }) : null]);
}

function outcomeCell(row) {
  if (row.ok) return chip('Answered', { tone: 'ok' });
  const why = [row.kind, row.status === null ? null : 'HTTP ' + row.status].filter(Boolean).join(', ');
  return el('span', { class: 'cell' }, [chip('Failed', { tone: 'danger', title: why || 'The provider did not answer.' }), why ? muted(row.kind ?? 'HTTP ' + row.status, { title: why }) : null]);
}

const columns = [
  { key: 'at', label: 'When', width: 118, render: whenCell },
  { key: 'command', label: 'Command', width: 112, render: (row) => textCell(row.command, 'mono') },
  { key: 'purpose', label: 'Purpose', width: 180, render: purposeCell },
  { key: 'about', label: 'About', min: 120, optional: true, priority: 10, render: (row) => textCell(row.about, 'mono') },
  { key: 'provider', label: 'Provider', width: 84, render: (row) => textCell(row.provider) },
  { key: 'model', label: 'Model', min: 120, optional: true, priority: 20, render: (row) => textCell(row.model, 'mono') },
  { key: 'prompt', label: 'Prompt', width: 68, render: (row) => count(row.promptTokens) },
  { key: 'cached', label: 'Cached', width: 68, optional: true, priority: 30, render: (row) => count(row.cachedTokens) },
  { key: 'completion', label: 'Completion', width: 88, optional: true, priority: 40, render: (row) => count(row.completionTokens) },
  { key: 'total', label: 'Total', width: 68, render: (row) => count(row.totalTokens) },
  { key: 'time', label: 'Time', width: 56, render: (row) => el('span', { class: 'num', title: number(row.ms) + ' ms', text: duration(row.ms) }) },
  { key: 'outcome', label: 'Outcome', width: 140, render: outcomeCell },
];

// ---------------------------------------------------------------------------------------------------------------- the page

const read = (query) => {
  const page = Number(query.get('page'));
  const size = Number(query.get('pageSize'));
  return {
    provider: (query.get('provider') ?? '').trim().slice(0, 200),
    purpose: Object.hasOwn(PURPOSE_WORDS, query.get('purpose')) ? query.get('purpose') : '',
    command: (query.get('command') ?? '').trim().slice(0, 200),
    outcome: ['ok', 'failed'].includes(query.get('outcome')) ? query.get('outcome') : '',
    page: Number.isInteger(page) && page >= 1 ? page : 1,
    pageSize: PAGE_SIZES.includes(size) ? size : DEFAULT_PAGE_SIZE,
  };
};

const write = (view) => ({
  provider: view.provider || undefined,
  purpose: view.purpose || undefined,
  command: view.command || undefined,
  outcome: view.outcome || undefined,
  page: view.page > 1 ? view.page : undefined,
  pageSize: view.pageSize === DEFAULT_PAGE_SIZE ? undefined : view.pageSize,
});

export function mount(root, ctx) {
  const { signal } = ctx;
  const loader = createLoader(signal);
  let data = null;
  let loaded = false;
  let queryKey = null;
  let chart = null;

  const keyOf = (view) => [view.provider, view.purpose, view.command, view.outcome, view.page, view.pageSize].join('|');
  const address = bindAddress(ctx, {
    range: true,
    site: false,
    read,
    write,
    onView: (view) => {
      if (keyOf(view) !== queryKey) void load();
    },
  });

  const table = new DataTable({ caption: 'AI calls', columns, getKey: (row) => row.key, density: state.get('density'), selectable: { label: (row) => 'the call at ' + (row.at ?? 'an unknown time') } });
  tableBatchBar({ table, ctx, noun: 'call', nouns: 'calls', actions: [exportAction({ table, filename: 'ai-calls-selected.csv', noun: 'call', nouns: 'calls' })] });
  state.subscribe('density', (value) => table.setDensity(value), { signal });

  const note = el('p', { class: 'page-note' });
  const body = el('div', { class: 'stack' });
  const summary = el('span', { class: 'toolbar__note', 'aria-live': 'polite' });
  const toolbarHost = el('div', { class: 'toolbar audit-toolbar' });
  const footerHost = el('div', { class: 'table-footer', hidden: true });

  const filterParams = (view) => ({ ...rangeParams(), provider: view.provider, purpose: view.purpose, command: view.command, outcome: view.outcome });
  const listParams = (view) => ({ ...filterParams(view), page: view.page, pageSize: view.pageSize });

  const exportButton = button({
    text: 'Export',
    iconName: 'download',
    title: 'Download the calls these filters keep as a CSV file',
    onClick: () => {
      const link = el('a', { href: '/api/audit' + queryOf({ ...filterParams(address.view), format: 'csv' }), download: 'ai-usage.csv' });
      document.body.append(link);
      link.click();
      link.remove();
      toast.info('Exporting ' + plural(data?.total ?? 0, 'call') + ' as a CSV file.');
    },
  });

  function renderToolbar() {
    if (data === null) return;
    const view = address.view;
    const every = (label, values, wordOf = (value) => value) => [{ value: '', label }, ...values.map((value) => ({ value, label: wordOf(value) }))];
    keepFocus(toolbarHost, () =>
      toolbarHost.replaceChildren(
        selectControl({ label: 'Provider', value: view.provider, options: every('Every provider', data.filters.providers), onChange: (value) => address.set({ provider: value, page: 1 }) }),
        selectControl({ label: 'Purpose', value: view.purpose, options: every('Every purpose', data.filters.purposes, purposeWord), onChange: (value) => address.set({ purpose: value, page: 1 }) }),
        selectControl({ label: 'Command', value: view.command, options: every('Every command', data.filters.commands), onChange: (value) => address.set({ command: value, page: 1 }) }),
        selectControl({
          label: 'Outcome',
          value: view.outcome,
          options: [
            { value: '', label: 'Every outcome (' + number(data.counts.all) + ')' },
            { value: 'ok', label: 'Answered (' + number(data.counts.ok) + ')' },
            { value: 'failed', label: 'Failed (' + number(data.counts.failed) + ')' },
          ],
          onChange: (value) => address.set({ outcome: value, page: 1 }),
        }),
        exportButton,
        summary,
      ),
    );
  }

  function renderFooter() {
    const { total, page, pageSize } = data;
    if (total === 0) {
      footerHost.hidden = true;
      return;
    }
    const first = (page - 1) * pageSize + 1;
    const last = Math.min(total, page * pageSize);
    const size = selectControl({
      label: 'Rows per page',
      small: true,
      value: String(pageSize),
      options: PAGE_SIZES.map((value) => ({ value: String(value), label: `${value} per page` })),
      onChange: (value) => address.set({ pageSize: Number(value), page: 1 }),
    });
    const move = (to) => {
      address.set({ page: to });
      ctx.shell.main.scrollTop = 0;
    };
    const previous = button({ text: 'Previous', iconName: 'chevron', small: true, onClick: () => move(page - 1), disabled: page <= 1 });
    previous.querySelector('.icon').classList.add('icon--prev');
    const next = button({ text: 'Next', iconName: 'chevron', small: true, onClick: () => move(page + 1), disabled: last >= total });
    next.append(next.querySelector('.icon'));
    footerHost.hidden = false;
    keepFocus(footerHost, () =>
      footerHost.replaceChildren(
        el('span', { class: 'num', 'aria-live': 'polite', text: `${number(first)}–${number(last)} of ${number(total)}` }),
        el('div', { class: 'table-footer__group' }, [size, previous, next]),
      ),
    );
  }

  function emptyLog() {
    return el('div', { class: 'card' }, [
      emptyState({
        icon: 'audit',
        title: 'No AI call recorded yet',
        text: [
          'Every AI call is written to ',
          el('code', { text: 'data/ai-usage.jsonl' }),
          ', from this version on, so calls made before it are not here. Run ',
          el('code', { text: 'npm run test-ai' }),
          ' to make one, or any run that asks the AI.',
        ],
      }),
    ]);
  }

  function emptyList() {
    const { provider, purpose, command, outcome } = address.view;
    if (provider !== '' || purpose !== '' || command !== '' || outcome !== '') {
      return emptyState({
        icon: 'filter',
        title: 'No call matches these filters',
        text: 'Clear the provider, purpose, command, and outcome to see every call of this period.',
        actions: [button({ text: 'Clear filters', variant: 'primary', onClick: () => address.set({ provider: '', purpose: '', command: '', outcome: '', page: 1 }) })],
      });
    }
    return emptyState({
      icon: 'audit',
      title: 'No call ' + rangePhrase(state.get('range')),
      text: 'Look further back to see earlier calls.',
      actions: [button({ text: 'Show all time', variant: 'primary', onClick: () => state.set('range', { preset: 'all', from: null, to: null }) })],
    });
  }

  function destroyChart() {
    chart?.destroy();
    chart = null;
  }

  function render() {
    destroyChart();
    if (data.allTime.calls === 0) {
      body.replaceChildren(emptyLog());
      return;
    }
    const range = rangeLabel(state.get('range'));
    const chartHost = el('div');
    const { keys, points } = chartBody(data);
    const hasUndated = data.undated > 0;
    const undated = el('p', { class: 'page-note audit-undated', text: plural(data.undated, 'call') + ' with no readable time ' + (data.undated === 1 ? 'is' : 'are') + ' left out.' });
    body.replaceChildren(
      figures(data),
      card('Tokens per day', {
        icon: 'trending',
        hue: 'orange',
        aside: [el('span', { text: range }), legend(keys.map((key) => ({ label: key.label, color: key.color })))],
        body: hasUndated ? [chartHost, undated] : chartHost,
      }),
      el('div', { class: 'dash-grid dash-grid--even' }, [
        card('By purpose', { icon: 'layers', hue: 'violet', aside: range, flush: data.byPurpose.length > 0, body: purposeTable(data.byPurpose) }),
        card('By provider and model', { icon: 'bolt', hue: 'amber', aside: range, flush: data.byProvider.length > 0, body: providerTable(data.byProvider) }),
      ]),
      card('By command and run', { icon: 'runs', hue: 'slate', aside: range, flush: data.byCommand.length > 0, body: commandTable(data.byCommand) }),
      card('The calls', {
        icon: 'audit',
        hue: 'orange',
        aside: plural(data.counts.all, 'call'),
        flush: true,
        body: [toolbarHost, el('div', { class: 'table-card audit-calls' }, [table.element, footerHost])],
      }),
    );
    chart = createStackedChart(chartHost, { height: CHART_HEIGHT });
    chart.update({ points, keys, lineName: null, lineColor: 'var(--c-slate)', summary: `Tokens per day by provider, the calls of each day in its heading, ${range}` });
    renderToolbar();
    summary.textContent = plural(data.total, 'call') + ' listed';
    const numbered = data.rows.map((row, index) => ({ ...row, key: `${data.page}:${index}` }));
    // A row's key is its place on its page, so a page read again (a refresh, a filter) is another set of calls: the selection ends.
    table.setQueryKey(keyOf(address.view) + '|' + (data.total));
    if (numbered.length > 0) table.setRows(numbered);
    else table.setMessage(emptyList());
    renderFooter();
  }

  async function load({ quiet = false } = {}) {
    if (signal.aborted) return;
    const view = address.view;
    queryKey = keyOf(view);
    const limited = Object.keys(rangeParams()).length > 0;
    note.textContent =
      (limited ? 'Date range: ' + rangeLabel(state.get('range')) + '. The figures and the calls are those made in that period. ' : 'All time. ') +
      'Every AI call the tool makes is recorded with its tokens from this version on; calls from before it are not here.';
    // Only the first look shows placeholders; a filter or a page change keeps the page and swaps its figures when they arrive.
    if (!loaded) {
      body.replaceChildren(el('div', { 'aria-busy': 'true', class: 'stack' }, [skeletonCard({ height: 90 }), skeletonCard({ height: 260 }), skeletonCard({ height: 200 })]));
    }
    try {
      const result = await loader.run((s) => api.get('/api/audit', listParams(view), { signal: s }));
      if (result === null) return;
      data = result.value;
      loaded = true;
      const lastPage = Math.max(1, Math.ceil(data.total / data.pageSize));
      if (data.total > 0 && view.page > lastPage) {
        address.set({ page: lastPage }, { replace: true });
        return;
      }
      keepFocus(root, render);
    } catch (error) {
      if (isAbort(error)) return;
      if (quiet && loaded) return;
      loaded = false;
      destroyChart();
      body.replaceChildren(errorCard({ title: 'Could not load the AI calls', message: error.message, onRetry: () => load() }));
    }
  }

  root.replaceChildren(el('div', { class: 'apps' }, [note, body]));
  state.subscribe('range', () => (address.view.page > 1 ? address.set({ page: 1 }, { replace: true }) : load()), { signal });
  ctx.onDataChanged(() => load({ quiet: true }));
  void load();

  return {
    update(route) {
      address.sync(route);
    },
    unmount() {
      destroyChart();
      table.destroy();
    },
  };
}
