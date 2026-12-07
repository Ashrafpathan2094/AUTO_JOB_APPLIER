// The applications page: a toolbar (search, filter chips, density, columns, export), the bar of applied filters, the table with
// sorting and paging, and the detail panel that opens over it at #/applications/<id>.

import { api, createLoader, queryOf, saveAnnotation, saveAnnotations } from '../api.js';
import { bindAddress, listOfQuery } from '../address.js';
import { openApplicationPanel } from '../components/application-detail.js';
import { copyAction, exportAction, readEveryRow, tableBatchBar } from '../components/batch-actions.js';
import { chip, matchBar, monogram, scoreChip, siteChip, sourceDots, stageLabel, stageTone, statusChip } from '../components/chip.js';
import { button, iconButton, optionRow, selectControl } from '../components/controls.js';
import { emptyState, errorCard, noApplicationsYet } from '../components/empty.js';
import { aiScorePicks, appliedBar, filterChip, multiSelectContent, scoreFilterChip, singleSelectContent } from '../components/filters.js';
import { togglePopover } from '../components/popover.js';
import { skeleton } from '../components/skeleton.js';
import { DataTable } from '../components/table.js';
import { toast } from '../components/toast.js';
import { clear, el, icon, isTypingTarget, keepFocus, srOnly } from '../dom.js';
import { dayKey, daysBetween, exactTime, formatDay, NO_VALUE, number, plural, relativeDay, relativeTime } from '../format.js';
import { detailHref } from '../router.js';
import { cleanScoreFilter, leastScoreFilter, parseScoreFilter, scoreBounds, scoreFilterWords } from '../score-filter.js';
import { siteName } from '../sites.js';
import { DEFAULT_KINDS, defaultApplications, KINDS, OPTIONAL_COLUMNS, PAGE_SIZES, rangeLabel, rangeParams, siteParams, SORT_KEYS, state } from '../state.js';

const STAGES = ['applied', 'viewed', 'shortlisted', 'interview', 'offer', 'rejected', 'withdrawn'];
const KIND_LABELS = { application: 'Applied by the tool', unknown: 'Unknown outcome', site_only: 'Outside the tool', skipped: 'Skipped', failed: 'Failed' };
const SOURCES = [
  { value: 'ai', label: 'AI' },
  { value: 'rule', label: 'Rule' },
  { value: 'cache', label: 'Cache' },
  { value: 'human', label: 'You' },
  { value: 'guess', label: 'Guess' },
  { value: 'note', label: 'Note' },
];
const COLUMN_LABELS = { location: 'Location', applied: 'Applied', status: 'Site status', match: 'Match', ai: 'AI score', questions: 'Questions', stage: 'Stage', followUp: 'Follow-up' };
const SKELETON_ROWS = 12;
const SEARCH_DEBOUNCE_MS = 250;
const AUTO = '__auto';
/** The limits of a tag, as the server keeps them (the Notes tab has the same). */
const MAX_TAGS = 12;
const MAX_TAG_CHARS = 32;
// The quick picks of the Match score filter (Naukri's own figure): the choices its list had before the box.
const MATCH_PICKS = [25, 50, 75].map((score) => ({ score, label: String(score) }));
const YOUR_SCORE_TITLE = 'AI_MATCH_MIN_SCORE: a run applies to a job scored this or more';
/** Strong AI match's score while the list has not said AI_MATCH_MIN_SCORE yet: the AI scale's "must-haves met". */
const STRONG_FALLBACK = 70;

/**
 * The quick views above the toolbar: a name, its hue (a dot before the name), what it shows in its tooltip, and the filters it
 * sets over the cleared ones (a function of AI_MATCH_MIN_SCORE for Strong AI match).
 */
const QUICK_VIEWS = [
  { key: 'all', label: 'All', hue: 'slate', title: 'Every application, with no filter', patch: {} },
  { key: 'waiting', label: 'Waiting to hear', hue: 'violet', title: 'Applied, and nothing from the site since', patch: { stages: ['applied'] } },
  { key: 'heard', label: 'Heard back', hue: 'blue', title: 'Viewed or further, rejections included', patch: { stages: ['viewed', 'shortlisted', 'interview', 'offer', 'rejected'] } },
  { key: 'shortlisted', label: 'Shortlisted or further', hue: 'green', title: 'Shortlisted, interview, or offer', patch: { stages: ['shortlisted', 'interview', 'offer'] } },
  { key: 'followUp', label: 'Follow-up due', hue: 'rose', title: 'Follow-up dates that are today or earlier', patch: { followUp: 'due' } },
  { key: 'starred', label: 'Starred', hue: 'amber', title: 'The applications you starred', patch: { starred: 'yes' } },
  {
    key: 'strong',
    label: 'Strong AI match',
    hue: 'teal',
    title: 'An AI score of your score (AI_MATCH_MIN_SCORE) or more',
    patch: (min) => ({ ai: String(Number.isInteger(min) ? min : STRONG_FALLBACK) }),
  },
];

const muted = (text, attrs = {}) => el('span', { class: 'muted', ...attrs, text });

// ---------------------------------------------------------------------------------------------------------------- cells

function jobCell(row) {
  const title = row.title || 'Untitled job';
  return el('div', { class: 'job' }, [
    monogram(row.company),
    el('div', { class: 'job__text' }, [
      el('a', { class: 'job__title', href: detailHref(row.id), title, text: title }),
      el('span', { class: 'job__company', title: row.company, text: row.company || NO_VALUE }),
    ]),
  ]);
}

const jobSkeleton = () =>
  el('div', { class: 'job' }, [
    skeleton({ width: 28, height: 28, shape: 'circle' }),
    el('div', { style: { flex: '1' } }, [skeleton({ width: '70%', height: 12 }), el('div', { style: { height: '5px' } }), skeleton({ width: '40%', height: 10 })]),
  ]);

const locationCell = (row) => (row.location ? el('span', { class: 'cell__text', title: row.location, text: row.location }) : muted(NO_VALUE));

// A row the site lists with no date of its own (an Indeed one made outside the tool): its time is when a sync first listed it.
const appliedCell = (row) =>
  row.appliedDateKnown === false
    ? muted('not known', { title: `${siteName(row.portal)} gives no date for this application. A sync first listed it ${exactTime(row.appliedAt)}.` })
    : el('span', { class: 'cell__text', title: exactTime(row.appliedAt), text: relativeTime(row.appliedAt) });

function statusCell(row) {
  if (row.status === null) {
    if (row.kind === 'unknown') return chip('Outcome unknown', { tone: 'warn', title: `Apply was clicked but no confirmation was seen, and ${siteName(row.portal)} has not been read for it.` });
    if (row.kind === 'skipped' || row.kind === 'failed') return muted(NO_VALUE);
    return muted('not synced', { title: `${siteName(row.portal)} has not been read for this application yet. Use Sync.` });
  }
  if (!row.status.text) return muted('no status yet');
  const when = relativeTime(row.status.at);
  return el('span', { class: 'cell' }, [
    statusChip(row.status.text),
    when === NO_VALUE ? null : el('span', { class: 'cell__text muted', title: exactTime(row.status.at), text: when }),
  ]);
}

const matchCell = (row) => (row.naukri?.arsScore === null || row.naukri?.arsScore === undefined ? muted(NO_VALUE) : matchBar(row.naukri.arsScore));

/** The AI's score of the job, toned against your score (AI_MATCH_MIN_SCORE), apart from Naukri's own Match. */
const aiScoreCell = (row, minScore) => (row.match ? scoreChip(row.match, minScore) : muted(NO_VALUE, { title: 'Not scored by the AI' }));

function questionsCell(row) {
  if (row.kind === 'site_only') return chip('Outside the tool', { className: 'chip--plain', title: 'Applied outside the tool, so no answers were recorded.' });
  if (row.questionsAsked === 0) return muted(NO_VALUE, { title: 'No questions were asked.' });
  const by = Object.entries(row.sources)
    .filter(([, count]) => count > 0)
    .map(([source, count]) => `${source} ${count}`)
    .join(', ');
  return el('span', { class: 'cell', title: by === '' ? undefined : `Answered by: ${by}` }, [
    el('span', { class: 'num', text: String(row.questionsAsked) }),
    sourceDots(row.sources),
    by === '' ? null : srOnly(`answered by ${by}`),
  ]);
}

function followUpCell(row) {
  const day = row.annotation?.followUpAt;
  if (!day) return muted(NO_VALUE);
  const gap = daysBetween(dayKey(), day);
  return el('span', { class: ['cell__text', gap < 0 && 'due--overdue', gap === 0 && 'due--today'], title: `Follow up ${relativeDay(day)}`, text: formatDay(day) });
}

const reasonCell = (row) => (row.reason ? el('span', { class: 'cell__text mono muted', title: row.reason, text: row.reason }) : muted(NO_VALUE));

// ---------------------------------------------------------------------------------------------------------------- the query

/** The filters of the table as the API's query. */
function tableParams() {
  const filters = state.get('applications');
  const match = parseScoreFilter(filters.match);
  const ai = scoreBounds(filters.ai);
  return {
    search: state.get('search') || undefined,
    kind: filters.kinds,
    stage: filters.stages,
    status: filters.statuses,
    company: filters.companies,
    run: filters.runs,
    source: filters.sources,
    matchMin: match?.op === 'atLeast' ? match.score : undefined,
    matchBelow: match?.op === 'below' ? match.score : undefined,
    aiMin: ai.min,
    aiMax: ai.max,
    ai: ai.scored === undefined ? undefined : ai.scored ? 'scored' : 'unscored',
    questions: filters.questions ?? undefined,
    starred: filters.starred ?? undefined,
    followUp: filters.followUp ?? undefined,
    ...rangeParams(),
    ...siteParams(),
    sort: filters.sort,
    dir: filters.dir,
    page: state.get('page'),
    pageSize: filters.pageSize,
  };
}

const sameKinds = (kinds) => kinds.length === DEFAULT_KINDS.length && DEFAULT_KINDS.every((kind) => kinds.includes(kind));

/** The filters (not the sort, page size, or columns) as they are when nothing is applied. */
function clearedFilters() {
  const { kinds, stages, statuses, companies, runs, sources, match, ai, questions, starred, followUp } = defaultApplications();
  return { kinds, stages, statuses, companies, runs, sources, match, ai, questions, starred, followUp };
}

// ---------------------------------------------------------------------------------------------------------------- the address

// `matchMin` is the Match score filter of links made before the score box (a least score), still read.
const ADDRESS_KEYS = ['search', 'kind', 'stage', 'status', 'company', 'run', 'source', 'match', 'matchMin', 'ai', 'questions', 'starred', 'followUp', 'sort', 'dir', 'page', 'pageSize', 'range'];
const ANSWER_SOURCES = ['ai', 'note', 'rule', 'cache', 'human', 'guess'];
const yesNoOf = (value) => (value === 'yes' || value === 'no' ? value : null);
const unique = (values) => [...new Set(values.filter((value) => value !== '' && value.length <= 200))].slice(0, 100);

/**
 * The view an address names, as the keys of a link give it (#/applications?followUp=due&range=all): the filters it names, and no
 * others, are set. An address with none of the keys names no view, so the remembered one stands. The sort and the page size are
 * the person's own habits: a page that is opening and a link that does not name them leaves them as they were; Back and Forward
 * go to the view the entry had, so there they are the defaults when the entry does not name them.
 */
function readAddress(query, current, initial) {
  if (!ADDRESS_KEYS.some((key) => query.has(key))) return current;
  const habits = initial ? current : { sort: 'appliedAt', dir: 'desc', pageSize: 50 };
  const list = (name) => listOfQuery(query, name);
  // A link saved before the rename says naukri_only for what is now site_only.
  const kinds = list('kind')
    .map((kind) => (kind === 'naukri_only' ? 'site_only' : kind))
    .filter((kind) => KINDS.includes(kind));
  const named = SORT_KEYS.includes(query.get('sort'));
  const sort = named ? query.get('sort') : habits.sort;
  const dir = ['asc', 'desc'].includes(query.get('dir')) ? query.get('dir') : named ? DEFAULT_DIR[sort] : habits.dir;
  const page = Number(query.get('page'));
  const size = Number(query.get('pageSize'));
  return {
    search: (query.get('search') ?? '').trim().slice(0, 200),
    kinds: kinds.length > 0 ? [...new Set(kinds)] : [...DEFAULT_KINDS],
    stages: unique(list('stage')),
    statuses: unique(query.getAll('status')),
    companies: unique(query.getAll('company')),
    runs: unique(list('run')),
    sources: unique(list('source')).filter((source) => ANSWER_SOURCES.includes(source)),
    match: query.has('match') ? cleanScoreFilter(query.get('match'), { unscored: false }) : leastScoreFilter(query.get('matchMin')),
    ai: cleanScoreFilter(query.get('ai')),
    questions: yesNoOf(query.get('questions')),
    starred: yesNoOf(query.get('starred')),
    followUp: query.get('followUp') === 'due' ? 'due' : null,
    sort,
    dir,
    page: Number.isInteger(page) && page >= 1 ? page : 1,
    pageSize: PAGE_SIZES.includes(size) ? size : habits.pageSize,
  };
}

/** The keys of the address for a view: only what differs from the table as it opens. The sort and its direction go together. */
function writeAddress(view) {
  const sorted = view.sort !== 'appliedAt' || view.dir !== 'desc';
  return {
    search: view.search || undefined,
    kind: sameKinds(view.kinds) ? undefined : view.kinds,
    stage: view.stages,
    status: view.statuses,
    company: view.companies,
    run: view.runs,
    source: view.sources,
    match: view.match ?? undefined,
    ai: view.ai ?? undefined,
    questions: view.questions ?? undefined,
    starred: view.starred ?? undefined,
    followUp: view.followUp ?? undefined,
    sort: sorted ? view.sort : undefined,
    dir: sorted ? view.dir : undefined,
    page: view.page > 1 ? view.page : undefined,
    pageSize: view.pageSize === 50 ? undefined : view.pageSize,
  };
}

/** The view the table has now, from what the person chose. */
function viewOfState() {
  const filters = state.get('applications');
  const { kinds, stages, statuses, companies, runs, sources, match, ai, questions, starred, followUp, sort, dir, pageSize } = filters;
  return { search: state.get('search'), kinds, stages, statuses, companies, runs, sources, match, ai, questions, starred, followUp, sort, dir, page: state.get('page'), pageSize };
}

// ---------------------------------------------------------------------------------------------------------------- the page

const DEFAULT_DIR = { appliedAt: 'desc', statusAt: 'desc', match: 'desc', aiScore: 'desc', questions: 'desc', title: 'asc', company: 'asc', location: 'asc', stage: 'asc', followUp: 'asc' };

/** Facet values (with counts) as options, plus any value that is selected but not in the facets, so it can be unticked. */
function facetOptions(list, selected, labelOf = (value) => value) {
  const seen = new Set(list.map((facet) => facet.value));
  const options = list.map((facet) => ({ value: facet.value, label: labelOf(facet.value), count: facet.count }));
  for (const value of selected) if (!seen.has(value)) options.push({ value, label: labelOf(value), count: 0 });
  return options;
}

export function mount(root, ctx) {
  const { signal, router } = ctx;
  const loader = createLoader(signal);
  let data = { rows: [], total: 0, page: 1, pageSize: 50, facets: { stages: [], statuses: [], companies: [] } };
  let loaded = false;
  // AI_MATCH_MIN_SCORE, from the list's answer: each AI score is toned against it, and the AI score filter's Your score pick fills
  // it in.
  let minScore = null;
  let runs = null;
  let panel = null;
  let closingFromRoute = false;
  let applying = false;
  let addressQueued = false;
  // Set by a score box for the address it changes next: a score typed again in the same visit replaces the entry.
  let replaceAddress = false;

  // The table's view is in the address: what the person chooses is written to it, and Back, Forward, and a link read from it.
  const address = bindAddress(ctx, {
    range: true,
    site: true,
    active: () => !ctx.route.params.id,
    read: (query, initial) => readAddress(query, viewOfState(), initial),
    write: writeAddress,
    onView: (view, source) => {
      if (source === 'address') applyView(view);
    },
  });

  /** Sets what the person chose from a view the address named. */
  function applyView(view) {
    applying = true;
    try {
      const { kinds, stages, statuses, companies, runs: runIds, sources, match, ai, questions, starred, followUp, sort, dir, pageSize } = view;
      state.patch('applications', { kinds, stages, statuses, companies, runs: runIds, sources, match, ai, questions, starred, followUp, sort, dir, pageSize });
      state.set('search', view.search);
      state.set('page', view.page);
    } finally {
      applying = false;
    }
  }

  /**
   * Writes the address once for a run of changes (a filter and the page that goes back to 1 are two). A change of the search
   * alone replaces the entry, as does a score typed again in one visit to a score box.
   */
  function syncAddress() {
    if (addressQueued) return;
    addressQueued = true;
    queueMicrotask(() => {
      addressQueued = false;
      const replace = replaceAddress;
      replaceAddress = false;
      if (applying || signal.aborted || ctx.route.params.id) return;
      const next = viewOfState();
      const onlySearch = JSON.stringify({ ...next, search: '' }) === JSON.stringify({ ...address.view, search: '' });
      address.set(next, { replace: onlySearch || replace });
    });
  }

  const setFilters = (patch) => {
    state.patch('applications', patch);
    state.set('page', 1);
  };

  // Row actions: each saves one annotation field, says so, and brings that row up to date.
  async function refreshRow(id) {
    try {
      const detail = await api.get(`/api/applications/${encodeURIComponent(id)}`);
      table.updateRow(id, detail.row);
    } catch {
      // The next load brings the row up to date.
    }
  }

  async function changeStage(row, value, select) {
    const stage = value === AUTO ? null : value;
    try {
      await saveAnnotation(row.id, { stage });
      toast.ok(stage === null ? `${row.title}: the stage is automatic again.` : `${row.title}: stage set to ${stageLabel(stage)}.`);
    } catch (error) {
      toast.error(error.message);
      select.value = row.stage;
      return;
    }
    await refreshRow(row.id);
  }

  async function toggleStar(row) {
    const next = row.annotation?.starred !== true;
    try {
      await saveAnnotation(row.id, { starred: next });
      toast.ok(next ? `Starred ${row.title}.` : `Removed the star from ${row.title}.`);
    } catch (error) {
      toast.error(error.message);
    }
    await refreshRow(row.id);
  }

  const starCell = (row) => {
    const on = row.annotation?.starred === true;
    return iconButton({ iconName: 'star', label: on ? `Remove the star from ${row.title}` : `Star ${row.title}`, pressed: on, className: 'icon-btn--star', onClick: () => toggleStar(row) });
  };

  function stageCell(row) {
    const manual = row.annotation?.stage != null;
    const options = [
      ...(STAGES.includes(row.stage) ? [] : [{ value: row.stage, label: stageLabel(row.stage), disabled: true }]),
      ...STAGES.map((value) => ({ value, label: stageLabel(value) })),
      ...(manual ? [{ value: AUTO, label: 'Reset to automatic' }] : []),
    ];
    const title = manual ? `${stageLabel(row.stage)} (set manually)` : `${stageLabel(row.stage)}, worked out from Naukri. Pick a stage to set it yourself.`;
    const select = el('select', { 'aria-label': `Stage of ${row.title}`, title }, options.map((option) => el('option', { value: option.value, disabled: option.disabled === true }, option.label)));
    select.value = row.stage;
    select.addEventListener('change', () => changeStage(row, select.value, select));
    return el('span', { class: 'stage-select', dataset: { tone: stageTone(row.stage), manual: String(manual) } }, [select, icon('chevron')]);
  }

  const columns = [
    { key: 'star', label: '', srLabel: 'Starred', width: 36, className: 'col-center', csv: (row) => (row.annotation?.starred === true ? 'yes' : 'no'), render: starCell, skeleton: () => skeleton({ width: 16, height: 16 }) },
    { key: 'site', label: 'Site', width: 52, csv: (row) => siteName(row.portal), render: (row) => siteChip(row.portal), skeleton: () => skeleton({ width: 28, height: 20, shape: 'pill' }) },
    { key: 'job', label: 'Job', sorts: [{ key: 'title', label: 'Job' }, { key: 'company', label: 'Company' }], min: 200, csv: (row) => row.title, render: jobCell, skeleton: jobSkeleton },
    { key: 'location', label: 'Location', width: 100, optional: true, priority: 40, sort: 'location', render: locationCell },
    { key: 'applied', label: 'Applied', width: 76, optional: true, priority: 90, sort: 'appliedAt', csv: (row) => row.appliedAt, render: appliedCell },
    { key: 'status', label: 'Site status', width: 176, optional: true, priority: 70, sort: 'statusAt', csv: (row) => row.status?.text ?? '', render: statusCell },
    { key: 'match', label: 'Match', width: 80, optional: true, priority: 50, sort: 'match', render: matchCell },
    { key: 'ai', label: 'AI score', width: 84, optional: true, priority: 55, sort: 'aiScore', csv: (row) => (row.match ? Math.round(row.match.score) : null), render: (row) => aiScoreCell(row, minScore), skeleton: () => skeleton({ width: 32, height: 20, shape: 'pill' }) },
    { key: 'questions', label: 'Questions', width: 80, optional: true, priority: 30, sort: 'questions', csv: (row) => row.questionsAsked, render: questionsCell },
    { key: 'stage', label: 'Stage', width: 116, optional: true, priority: 80, sort: 'stage', csv: (row) => stageLabel(row.stage), render: stageCell, skeleton: () => skeleton({ width: 84, height: 22, shape: 'pill' }) },
    { key: 'followUp', label: 'Follow-up', width: 84, optional: true, priority: 20, sort: 'followUp', csv: (row) => row.annotation?.followUpAt ?? '', render: followUpCell },
    { key: 'reason', label: 'Reason', width: 160, optional: true, priority: 95, render: reasonCell },
  ];

  const table = new DataTable({
    caption: 'Applications',
    columns,
    getKey: (row) => row.id,
    density: state.get('density'),
    selectable: { label: (row) => row.title || 'untitled job' },
    exportExtra: [
      { label: 'Company', value: (row) => row.company },
      { label: 'Tags', value: (row) => (row.annotation?.tags ?? []).join('; ') },
      { label: 'Link', value: (row) => row.url },
    ],
    onOpen: (row) => router.navigate(['applications', row.id]),
    onSort: (key) => {
      const filters = state.get('applications');
      const dir = filters.sort === key ? (filters.dir === 'asc' ? 'desc' : 'asc') : DEFAULT_DIR[key];
      setFilters({ sort: key, dir });
    },
  });

  // The batch bar: one request changes the annotation of every selected application, each in its own right (a tag is added to or
  // taken off each one's own list), and the answer says which were passed over and why.
  const batch = (patch) => (rows) => saveAnnotations(rows.map((row) => row.id), patch, { signal });
  tableBatchBar({
    table,
    ctx,
    noun: 'application',
    nouns: 'applications',
    onDone: () => load({ quiet: true }),
    matching: {
      total: () => data.total,
      readAll: () => {
        const { page, pageSize, ...filters } = tableParams();
        return readEveryRow('/api/applications', filters, { signal });
      },
    },
    actions: [
      {
        key: 'stage',
        label: 'Set stage',
        kind: 'menu',
        menuLabel: 'Set the stage to',
        choices: () => [...STAGES.map((value) => ({ value, label: stageLabel(value) })), { value: AUTO, label: 'Reset to automatic' }],
        run: (rows, value) => batch({ stage: value === AUTO ? null : value })(rows),
      },
      { key: 'star', label: 'Star', iconName: 'star', run: batch({ starred: true }) },
      { key: 'unstar', label: 'Unstar', run: batch({ starred: false }) },
      {
        key: 'addTag',
        label: 'Add tag',
        kind: 'input',
        input: { type: 'text', label: 'Tag to add to each', maxLength: MAX_TAG_CHARS, placeholder: 'A tag', submit: 'Add' },
        title: `Add a tag to each selected application (up to ${MAX_TAGS} tags of ${MAX_TAG_CHARS} characters each)`,
        run: (rows, value) => batch({ addTags: [value.slice(0, MAX_TAG_CHARS)] })(rows),
      },
      {
        key: 'removeTag',
        label: 'Remove tag',
        kind: 'menu',
        menuLabel: 'Take this tag off',
        emptyText: 'The selected applications have no tags.',
        choices: (rows) => {
          const counts = new Map();
          for (const row of rows) for (const tag of row.annotation?.tags ?? []) counts.set(tag, (counts.get(tag) ?? 0) + 1);
          return [...counts].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0])).map(([tag, count]) => ({ value: tag, label: tag, note: String(count) }));
        },
        run: (rows, value) => batch({ removeTags: [value] })(rows),
      },
      {
        key: 'followUp',
        label: 'Set follow-up',
        kind: 'input',
        input: { type: 'date', label: 'Follow up on', submit: 'Set' },
        run: (rows, value) => batch({ followUpAt: value })(rows),
      },
      { key: 'clearFollowUp', label: 'Clear follow-up', run: batch({ followUpAt: null }) },
      copyAction({ value: (row) => row.url, label: 'Copy links', what: 'link' }),
      exportAction({ table, filename: 'applications-selected.csv', noun: 'application', nouns: 'applications' }),
    ],
  });

  // Toolbar: search, and the filter chips. Each chip opens a popover and shows how many values it applies.
  // The page's own search box: / goes to it (palette.js).
  const searchInput = el('input', { type: 'search', class: 'input', placeholder: 'Search title, company, location, or question', 'aria-label': 'Search applications', autocomplete: 'off', spellcheck: 'false', value: state.get('search'), dataset: { pageSearch: '' } });
  let searchTimer = 0;
  const commitSearch = () => {
    window.clearTimeout(searchTimer);
    state.set('search', searchInput.value.trim());
    state.set('page', 1);
  };
  searchInput.addEventListener('input', () => {
    window.clearTimeout(searchTimer);
    searchTimer = window.setTimeout(commitSearch, SEARCH_DEBOUNCE_MS);
  });
  searchInput.addEventListener('keydown', (event) => {
    if (event.key === 'Escape' && searchInput.value !== '') {
      searchInput.value = '';
      commitSearch();
    }
  });
  state.subscribe('search', (value) => {
    if (document.activeElement !== searchInput && searchInput.value.trim() !== value) searchInput.value = value;
  }, { signal });

  const yesNo = (field, label, yes, no) => ({
    key: field,
    label,
    count: (filters) => (filters[field] === null ? 0 : 1),
    build: () =>
      singleSelectContent({
        label,
        selected: state.get('applications')[field] ?? '',
        options: [{ value: '', label: 'Any' }, { value: 'yes', label: yes }, ...(no ? [{ value: 'no', label: no }] : [])],
        onChange: (value) => setFilters({ [field]: value === '' ? null : value }),
      }),
  });

  // A score filter's chip draws itself (it shows the score applied, not a count).
  const scoreSpec = (field, label, options) => ({
    key: field,
    chip: scoreFilterChip({
      label,
      value: () => state.get('applications')[field],
      onChange: (text, { replace }) => {
        replaceAddress = replace;
        setFilters({ [field]: text });
      },
      signal,
      ...options,
    }),
  });

  const chipSpecs = [
    {
      key: 'kinds',
      label: 'Kind',
      count: (filters) => (sameKinds(filters.kinds) ? 0 : filters.kinds.length),
      build: () => multiSelectContent({ label: 'Kind', minSelected: 1, selected: state.get('applications').kinds, options: KINDS.map((kind) => ({ value: kind, label: KIND_LABELS[kind] })), onChange: (kinds) => setFilters({ kinds }) }),
    },
    {
      key: 'stages',
      label: 'Stage',
      count: (filters) => filters.stages.length,
      build: () => {
        const selected = state.get('applications').stages;
        const extra = data.facets.stages.map((facet) => facet.value).filter((value) => !STAGES.includes(value));
        const options = facetOptions([...STAGES.map((value) => ({ value, count: data.facets.stages.find((facet) => facet.value === value)?.count ?? 0 })), ...data.facets.stages.filter((facet) => extra.includes(facet.value))], selected, stageLabel);
        return multiSelectContent({ label: 'Stage', selected, options, onChange: (stages) => setFilters({ stages }) });
      },
    },
    {
      key: 'statuses',
      label: 'Site status',
      count: (filters) => filters.statuses.length,
      build: () => {
        const selected = state.get('applications').statuses;
        return multiSelectContent({ label: 'Site status', selected, options: facetOptions(data.facets.statuses, selected), onChange: (statuses) => setFilters({ statuses }) });
      },
    },
    {
      key: 'companies',
      label: 'Company',
      count: (filters) => filters.companies.length,
      build: () => {
        const selected = state.get('applications').companies;
        return multiSelectContent({ label: 'Company', selected, searchable: true, searchLabel: 'Search companies', options: facetOptions(data.facets.companies, selected), onChange: (companies) => setFilters({ companies }) });
      },
    },
    {
      key: 'runs',
      label: 'Run',
      count: (filters) => filters.runs.length,
      build: () => {
        const selected = state.get('applications').runs;
        const options = (runs ?? []).map((run) => ({ value: run.runId, label: `${run.runId}${run.dryRun ? ' (dry run)' : ''}`, count: run.counts.applied }));
        for (const value of selected) if (!options.some((option) => option.value === value)) options.push({ value, label: value });
        return multiSelectContent({ label: 'Run', selected, options, onChange: (next) => setFilters({ runs: next }) });
      },
    },
    {
      key: 'sources',
      label: 'Answer source',
      count: (filters) => filters.sources.length,
      build: () => multiSelectContent({ label: 'Answer source', selected: state.get('applications').sources, options: SOURCES, onChange: (sources) => setFilters({ sources }) }),
    },
    scoreSpec('match', 'Match score', { picks: () => MATCH_PICKS }),
    scoreSpec('ai', 'AI score', { picks: () => aiScorePicks(minScore, YOUR_SCORE_TITLE), unscored: true }),
    yesNo('questions', 'Has questions', 'With questions', 'Without questions'),
    yesNo('starred', 'Starred', 'Starred only', 'Not starred'),
    {
      key: 'followUp',
      label: 'Follow-up',
      count: (filters) => (filters.followUp === null ? 0 : 1),
      build: () =>
        singleSelectContent({
          label: 'Follow-up',
          selected: state.get('applications').followUp ?? '',
          options: [{ value: '', label: 'Any' }, { value: 'due', label: 'Due or overdue' }],
          onChange: (value) => setFilters({ followUp: value === '' ? null : value }),
        }),
    },
  ];
  const chips = chipSpecs.map((spec) => ({ spec, chip: spec.chip ?? filterChip({ label: spec.label, build: spec.build }) }));
  const filtersRow = el('div', { class: 'filters', role: 'group', 'aria-label': 'Filters' }, chips.map(({ chip: item }) => item.root));

  // Quick views: the common sets of filters, one click each. A view sets every filter (the search, the date range, and the site
  // stay), and it shows pressed while the filters are exactly its own, so a filter changed by hand leaves none pressed.
  const quickButtons = QUICK_VIEWS.map((view) => {
    const control = el('button', { type: 'button', class: 'segmented__btn', 'aria-pressed': 'false', title: view.title, dataset: { view: view.key } }, [
      el('span', { class: 'quick-view__dot', dataset: { hue: view.hue }, 'aria-hidden': 'true' }),
      el('span', { text: view.label }),
    ]);
    control.addEventListener('click', () => setFilters(viewFilters(view)));
    return control;
  });
  const quickViews = el('div', { class: 'segmented segmented--wrap quick-views', role: 'group', 'aria-label': 'Quick views' }, quickButtons);
  /** The filters a view sets: every filter as when nothing is applied, then the view's own. */
  const viewFilters = (view) => ({ ...clearedFilters(), ...(typeof view.patch === 'function' ? view.patch(minScore) : view.patch) });
  /** Filters as one text, the lists in order, so two sets that are the same read the same. */
  const filterKey = (filters) =>
    JSON.stringify(Object.keys(clearedFilters()).map((key) => (Array.isArray(filters[key]) ? [...filters[key]].sort() : filters[key])));
  function renderQuickViews() {
    const now = filterKey(state.get('applications'));
    QUICK_VIEWS.forEach((view, index) => quickButtons[index].setAttribute('aria-pressed', String(filterKey(viewFilters(view)) === now)));
  }

  // Density, columns, and export.
  const menuButton = (text, iconName, build, label) => {
    const control = button({ text, iconName });
    control.setAttribute('aria-haspopup', 'dialog');
    control.setAttribute('aria-expanded', 'false');
    control.addEventListener('click', () => togglePopover(control, build, { label, align: 'end' }));
    return control;
  };
  const densityButton = menuButton(
    'Density',
    'rows',
    () =>
      singleSelectContent({
        label: 'Row density',
        selected: state.get('density'),
        options: [{ value: 'comfortable', label: 'Comfortable (52px rows)' }, { value: 'compact', label: 'Compact (40px rows)' }],
        onChange: (value) => state.set('density', value),
      }),
    'Row density',
  );
  const columnsButton = menuButton(
    'Columns',
    'columns',
    () => {
      const shown = state.get('applications').columns;
      const body = el('div', { class: 'popover__body', role: 'group', 'aria-label': 'Columns' }, OPTIONAL_COLUMNS.map((key) =>
        optionRow({ type: 'checkbox', value: key, label: COLUMN_LABELS[key], checked: shown[key], onChange: (checked) => state.patch('applications', { columns: { ...state.get('applications').columns, [key]: checked } }) }),
      ));
      const squeezed = table.hiddenForFit();
      return [body, squeezed.length > 0 ? el('div', { class: 'popover__footer' }, el('span', { class: 'muted', text: `Hidden to fit this window: ${squeezed.join(', ')}` })) : null];
    },
    'Columns',
  );
  const exportButton = button({
    text: 'Export',
    iconName: 'download',
    title: 'Download the applications that match the filters as a CSV file',
    onClick: () => {
      const { page, pageSize, ...filters } = tableParams();
      const link = el('a', { href: `/api/export.csv${queryOf(filters)}`, download: 'applications.csv' });
      document.body.append(link);
      link.click();
      link.remove();
      toast.info(`Exporting ${plural(data.total, 'application')} as a CSV file.`);
    },
  });

  // The bar of applied filters.
  const appliedHost = el('div');
  function tokens() {
    const filters = state.get('applications');
    const range = state.get('range');
    const search = state.get('search');
    const list = [];
    const add = (label, remove) => list.push({ label, remove });
    const site = state.get('site');
    if (site !== 'all') add(`Site: ${siteName(site)}`, () => state.set('site', 'all'));
    if (range.preset !== 'all') add(`Applied: ${rangeLabel(range)}`, () => state.set('range', { preset: 'all', from: null, to: null }));
    if (search !== '') add(`Search: \u201c${search}\u201d`, () => state.set('search', ''));
    if (!sameKinds(filters.kinds)) add(`Kind: ${filters.kinds.map((kind) => KIND_LABELS[kind]).join(', ')}`, () => setFilters({ kinds: [...DEFAULT_KINDS] }));
    const each = (field, values, labelOf, prefix) => values.forEach((value) => add(`${prefix}: ${labelOf(value)}`, () => setFilters({ [field]: values.filter((other) => other !== value) })));
    each('stages', filters.stages, stageLabel, 'Stage');
    each('statuses', filters.statuses, (value) => value, 'Site status');
    each('companies', filters.companies, (value) => value, 'Company');
    each('runs', filters.runs, (value) => value, 'Run');
    each('sources', filters.sources, (value) => SOURCES.find((source) => source.value === value)?.label ?? value, 'Answer source');
    if (filters.match !== null) add(`Match score: ${scoreFilterWords(filters.match)}`, () => setFilters({ match: null }));
    if (filters.ai !== null) add(`AI score: ${scoreFilterWords(filters.ai)}`, () => setFilters({ ai: null }));
    if (filters.questions !== null) add(filters.questions === 'yes' ? 'With questions' : 'Without questions', () => setFilters({ questions: null }));
    if (filters.starred !== null) add(filters.starred === 'yes' ? 'Starred only' : 'Not starred', () => setFilters({ starred: null }));
    if (filters.followUp !== null) add('Follow-up due', () => setFilters({ followUp: null }));
    return list;
  }

  // Every token the bar shows goes, the site's too: the site and the range are shared with the other pages, and Clear all puts
  // both back to what shows everything.
  function clearAll() {
    window.clearTimeout(searchTimer);
    state.patch('applications', clearedFilters());
    state.set('search', '');
    state.set('range', { preset: 'all', from: null, to: null });
    state.set('site', 'all');
    state.set('page', 1);
  }

  function renderApplied() {
    // Removing a token with the keyboard rebuilds the bar; focus stays in it, or goes to the first filter when no token is left.
    keepFocus(
      appliedHost,
      () => {
        clear(appliedHost);
        const bar = appliedBar({ tokens: tokens(), onClearAll: clearAll });
        if (bar) appliedHost.append(bar);
      },
      { fallback: () => chips[0]?.chip.root.focus({ preventScroll: true }) },
    );
  }

  function refreshChips() {
    const filters = state.get('applications');
    for (const { spec, chip: item } of chips) {
      if (spec.count) item.setCount(spec.count(filters));
      else item.render();
    }
    renderQuickViews();
  }

  // The footer: the range shown, the page size, and previous and next.
  const footerHost = el('div', { class: 'table-footer', hidden: true });
  function renderFooter() {
    const { total, page, pageSize } = data;
    const first = total === 0 ? 0 : (page - 1) * pageSize + 1;
    const last = Math.min(total, page * pageSize);
    const size = selectControl({
      label: 'Rows per page',
      small: true,
      value: String(pageSize),
      options: [25, 50, 100].map((value) => ({ value: String(value), label: `${value} per page` })),
      onChange: (value) => setFilters({ pageSize: Number(value) }),
    });
    const move = (to) => {
      state.set('page', to);
      ctx.shell.main.scrollTop = 0;
    };
    const previous = button({ text: 'Previous', iconName: 'chevron', small: true, onClick: () => move(page - 1), disabled: page <= 1 });
    previous.querySelector('.icon').classList.add('icon--prev');
    const next = button({ text: 'Next', iconName: 'chevron', small: true, onClick: () => move(page + 1), disabled: last >= total });
    next.append(next.querySelector('.icon'));
    footerHost.hidden = false;
    // Paging with the keyboard rebuilds the footer; focus stays on the same control (or the one before it when Next is disabled).
    keepFocus(footerHost, () =>
      footerHost.replaceChildren(
        el('span', { class: 'num', 'aria-live': 'polite', text: total === 0 ? '0 applications' : `${number(first)}\u2013${number(last)} of ${number(total)}` }),
        el('div', { class: 'table-footer__group' }, [size, previous, next]),
      ),
    );
  }

  // Nothing to show: either there is nothing at all, or the filters leave nothing.
  let emptySerial = 0;
  async function emptyMessage() {
    emptySerial += 1;
    const mine = emptySerial;
    const summary = ctx.shell.sync.summary();
    const known = summary && summary.site === state.get('site') ? summary.applications : undefined;
    const everything = known ?? (await api.get('/api/applications', { pageSize: 1, ...siteParams() }).then((result) => result.total).catch(() => 1));
    if (mine !== emptySerial) return null;
    if (everything === 0) return noApplicationsYet();
    const range = state.get('range');
    return emptyState({
      icon: 'filter',
      title: 'No applications match these filters',
      text: range.preset === 'all' ? 'Try removing a filter, or clear them all.' : `Nothing matches in ${rangeLabel(range).toLowerCase()}. Clear the filters, or look further back.`,
      actions: [button({ text: 'Clear all', variant: 'primary', onClick: clearAll })],
    });
  }

  let lastQuery = '';
  async function load({ quiet = false } = {}) {
    const params = tableParams();
    lastQuery = JSON.stringify(params);
    const size = state.get('applications').pageSize;
    if (!quiet || !loaded) table.setLoading(Math.min(size, SKELETON_ROWS));
    try {
      const result = await loader.run((s) => api.get('/api/applications', params, { signal: s }));
      if (result === null) return;
      data = result.value;
      loaded = true;
      // The selection is of this query: a filter, the sort, the search, the range, or the site clears it; paging keeps it.
      table.setQueryKey(JSON.stringify({ ...params, page: undefined, pageSize: undefined }));
      if (Number.isInteger(data.aiMinScore)) minScore = data.aiMinScore;
      const lastPage = Math.max(1, Math.ceil(data.total / data.pageSize));
      if (data.page > lastPage) {
        state.set('page', lastPage);
        return;
      }
      if (data.rows.length === 0) {
        const message = await emptyMessage();
        if (message === null) return;
        table.setMessage(message);
      } else {
        table.setRows(data.rows);
      }
      table.setSelected(panel?.id ?? null);
      renderFooter();
      renderApplied();
      refreshChips();
    } catch (error) {
      if (quiet && loaded) return;
      table.setMessage(errorCard({ title: 'Could not load the applications', message: error.message, onRetry: () => load() }));
      footerHost.replaceChildren();
      footerHost.hidden = true;
    }
  }

  let scheduled = false;
  function scheduleLoad() {
    if (scheduled) return;
    scheduled = true;
    queueMicrotask(() => {
      scheduled = false;
      // A change that is not in the query (a column shown or hidden) needs no new request.
      if (loaded && JSON.stringify(tableParams()) === lastQuery) return;
      void load();
    });
  }

  function applyTableState() {
    const filters = state.get('applications');
    table.setSort({ key: filters.sort, dir: filters.dir });
    table.setHiddenColumns(OPTIONAL_COLUMNS.filter((key) => !filters.columns[key]));
    table.setColumnEnabled('reason', filters.kinds.includes('skipped') || filters.kinds.includes('failed'));
    refreshChips();
    renderApplied();
  }

  state.subscribe('applications', () => {
    applyTableState();
    scheduleLoad();
  }, { signal });
  state.subscribe('search', () => {
    renderApplied();
    scheduleLoad();
  }, { signal });
  state.subscribe('range', () => {
    renderApplied();
    scheduleLoad();
  }, { signal });
  state.subscribe('site', () => {
    renderApplied();
    scheduleLoad();
  }, { signal });
  state.subscribe('page', scheduleLoad, { signal });
  state.subscribe('density', (value) => table.setDensity(value), { signal });
  // A refresh waits while a field in the table is being used, and runs when it is left, so it never pulls a menu away.
  let refreshWaiting = false;
  const usingField = () => isTypingTarget(document.activeElement) && table.element.contains(document.activeElement);
  ctx.onDataChanged(() => {
    if (usingField()) refreshWaiting = true;
    else void load({ quiet: true });
  });
  table.element.addEventListener('focusout', () => {
    if (!refreshWaiting) return;
    window.setTimeout(() => {
      if (usingField()) return;
      refreshWaiting = false;
      void load({ quiet: true });
    }, 0);
  });

  // The detail panel opens over the table at #/applications/<id> and closes back to the list.
  function handlePanelClosed(id) {
    const key = panel?.id ?? id;
    panel = null;
    table.setSelected(null);
    ctx.setCrumb(null);
    if (!closingFromRoute) {
      const previous = router.previous;
      if (previous?.name === 'applications' && !previous.params.id) window.history.back();
      else router.navigate('/applications', { replace: true });
    }
    table.focusRow(key);
  }

  function openPanelFor(id) {
    panel = openApplicationPanel({
      id,
      onChanged: (row) => table.updateRow(row.id, row),
      onLoaded: (detail) => {
        if (panel?.id === detail.row.id) ctx.setCrumb([detail.row.title || 'Untitled job', detail.row.company].filter(Boolean).join(' \u00b7 '));
      },
      onClose: () => handlePanelClosed(id),
    });
    table.setSelected(id);
  }

  function syncRoute(route) {
    const id = route.params.id ?? null;
    if (id === null) {
      if (panel?.isOpen) {
        closingFromRoute = true;
        panel.close();
        closingFromRoute = false;
      }
      return;
    }
    if (panel?.isOpen) {
      if (panel.id !== id) {
        ctx.setCrumb(null);
        void panel.show(id);
        table.setSelected(id);
      }
    } else {
      openPanelFor(id);
    }
  }

  // j and k move between rows from anywhere on the page that is not a field.
  document.addEventListener(
    'keydown',
    (event) => {
      if (event.defaultPrevented || event.ctrlKey || event.metaKey || event.altKey) return;
      if (panel?.isOpen || isTypingTarget(event.target) || table.element.contains(event.target)) return;
      if (event.key === 'j' || event.key === 'k') {
        event.preventDefault();
        table.moveFocus(event.key === 'j' ? 1 : -1, null);
      }
    },
    { signal },
  );

  root.replaceChildren(
    el('div', { class: 'apps' }, [
      quickViews,
      el('div', { class: 'toolbar' }, [
        el('div', { class: 'toolbar__search', role: 'search' }, [icon('search'), searchInput]),
        el('div', { class: 'toolbar__actions' }, [densityButton, columnsButton, exportButton]),
      ]),
      filtersRow,
      appliedHost,
      el('div', { class: 'table-card' }, [table.element, footerHost]),
    ]),
  );

  state.subscribe('applications', syncAddress, { signal });
  state.subscribe('search', syncAddress, { signal });
  state.subscribe('page', syncAddress, { signal });
  applyView(address.view);
  applyTableState();
  api.get('/api/runs', undefined, { signal }).then((list) => { runs = list; }).catch(() => {});
  void load();
  if (ctx.route.params.id) openPanelFor(ctx.route.params.id);

  return {
    update(route) {
      // Syncing also puts the address of the list as it should read, which is what a panel that has closed to the bare one needs.
      address.sync(route);
      syncRoute(route);
    },
    unmount() {
      closingFromRoute = true;
      panel?.close();
      table.destroy();
    },
  };
}
