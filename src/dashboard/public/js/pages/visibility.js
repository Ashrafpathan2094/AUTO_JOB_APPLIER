// The visibility page: how the profile performs on Naukri, from the newest sync. The figures are Naukri's own: how often recruiters
// found the profile (7 days and 90 days), what recruiters did with it, how the applications match their jobs, and the words
// recruiters searched for, each marked by whether the profile has it. Below them, Naukri's profile refreshes (`npm run refresh`)
// with the daily search appearances before the first refresh and since, and the skills the jobs the tool met ask for most, marked
// the same way. The date range and the site switch do not apply: Naukri's windows are fixed.

import { api, createLoader } from '../api.js';
import { bindAddress } from '../address.js';
import { createBarChart } from '../charts/bars.js';
import { createDonut } from '../charts/donut.js';
import { barList } from '../components/bar-list.js';
import { card as baseCard } from '../components/card.js';
import { chip } from '../components/chip.js';
import { emptyState, errorCard } from '../components/empty.js';
import { kpiCard, kpiSkeleton } from '../components/kpi.js';
import { headlineChange, refreshResultChip, sentence, weekText, whenNode } from '../components/refresh.js';
import { simpleTable } from '../components/simple-table.js';
import { skeletonCard } from '../components/skeleton.js';
import { syncButton } from '../components/sync-button.js';
import { el, keepFocus } from '../dom.js';
import { deltaOf, exactTime, formatDateTime, formatDay, NO_VALUE, number, plural, relativeTime } from '../format.js';

const TOP_KEYWORDS = 25;
const CHART_HEIGHT = 220;
/** The fewest days on each side of the first refresh that the comparison needs, as the API counts them. */
const MIN_COMPARED_DAYS = 3;

const FIELD_LABELS = [
  ['industry', 'Industry'],
  ['experience', 'Experience'],
  ['functionalArea', 'Functional area'],
  ['keySkills', 'Key skills'],
  ['earlyApplicant', 'Early applicant'],
  ['location', 'Location'],
];

const muted = (text, attrs = {}) => el('span', { class: 'muted', ...attrs, text });
const fact = (label, value) => el('div', { class: 'fact' }, [el('dt', { text: label }), el('dd', {}, value)]);
const code = (text) => el('code', { text });

/**
 * The change since the previous reading (a sync, or the first profile refresh of a day), for every figure that has an earlier one. The percentage kept in the snapshot is not used
 * here: it is one figure whatever the window, so it says nothing about a period.
 */
function syncDelta(value, previous, previousAt) {
  const delta = deltaOf(value, previous);
  if (delta === null) return null;
  const sign = delta.direction === 'up' ? '+' : delta.direction === 'down' ? '-' : '';
  return {
    direction: delta.direction,
    text: sign + number(Math.abs(delta.change)) + ' vs the previous reading',
    title: 'It was ' + number(previous) + ' at the previous reading (' + exactTime(previousAt) + ')',
    sr: (delta.direction === 'flat' ? 'no change' : (delta.direction === 'up' ? 'up ' : 'down ') + number(Math.abs(delta.change))) + ' on the previous reading',
  };
}

/** How many applications each of Naukri's ratings holds: the counts Naukri sent, or the percentages worked out over the total. */
export function matchCounts(score) {
  const count = (key) => (score.counts ? score.counts[key] : Math.round((score[key] * score.total) / 100));
  return { complete: count('complete'), high: count('high'), medium: count('medium'), low: count('low') };
}

function kpis(latest, previous) {
  const week = latest.searchAppearances7d;
  const quarter = latest.searchAppearances90d;
  const weekDelta = syncDelta(week.total, previous?.searchAppearances7d.total, previous?.syncedAt);
  const quarterDelta = syncDelta(quarter.total, previous?.searchAppearances90d.total, previous?.syncedAt);
  const actions = latest.recruiterActions90d;
  const actionsDelta = typeof actions === 'number' ? syncDelta(actions, previous?.recruiterActions90d, previous?.syncedAt) : null;
  const score = latest.matchScore90d;
  const counts = score ? matchCounts(score) : null;
  const none = { text: 'not in this sync', title: 'This figure arrives with the next sync.' };
  return [
    kpiCard({ label: 'Search appearances, 7 days', icon: 'search', hue: 'pink', value: number(week.total), delta: weekDelta, caption: weekDelta ? null : { text: 'no earlier figure' }, spark: week.byDay.map((entry) => entry.count), sparkLabel: 'Search appearances per day, last 7 days' }),
    kpiCard({ label: 'Search appearances, 90 days', icon: 'calendar', hue: 'violet', value: number(quarter.total), delta: quarterDelta, caption: quarterDelta ? null : { text: 'no earlier figure' } }),
    kpiCard({
      label: 'Recruiter actions on your profile, 90 days',
      icon: 'users',
      hue: 'blue',
      value: typeof actions === 'number' ? number(actions) : NO_VALUE,
      delta: actionsDelta,
      caption: actionsDelta ? null : typeof actions === 'number' ? { text: 'no earlier figure' } : none,
      help: 'What recruiters did with your profile over the last 90 days: views, downloads, and the like. This is not the count of applications with a recruiter action.',
    }),
    kpiCard({
      label: 'Match of your applications',
      icon: 'target',
      hue: 'green',
      value: score ? number(score.high) + '%' : NO_VALUE,
      caption: score ? { text: number(counts.high) + ' of ' + plural(score.total, 'application') } : none,
      help: 'The share of your applications in the last 90 days that Naukri rates a high or complete match for the job.',
    }),
  ];
}

// ---------------------------------------------------------------------------------------------------------------- cards

// Each card's icon and hue, by its id.
const MARKS = {
  'vis-header': ['visibility', 'pink'],
  'vis-days': ['trending', 'pink'],
  'vis-months': ['calendar', 'violet'],
  'vis-match': ['pie', 'green'],
  'vis-fields': ['target', 'teal'],
  'vis-keywords': ['search', 'blue'],
  'vis-refresh': ['sync', 'cyan'],
  'vis-before-after': ['layers', 'indigo'],
  'vis-refreshes': ['clock', 'slate'],
  'vis-job-skills': ['briefcase', 'amber'],
};

function card(title, { aside, caption, body, id, flush = false }) {
  const [iconName, hue] = MARKS[id] ?? [];
  return baseCard(title, { id, icon: iconName, hue, aside, flush, body: [body, caption ? el('p', { class: 'hint chart-note', text: caption }) : null] });
}

function headerCard(latest, ctx) {
  return card('Naukri profile performance', {
    id: 'vis-header',
    aside: [el('span', { title: 'Synced ' + exactTime(latest.syncedAt), text: 'Synced ' + relativeTime(latest.syncedAt) }), syncButton(ctx, { site: 'naukri' })],
    body: el('p', { class: 'page-note', text: "Naukri's own figures from the last sync, over its own 7 and 90 day windows. The date range does not apply here. Indeed and Wellfound have no profile performance data." }),
  });
}

/** A bar chart in its own card, or a plain sentence when Naukri sent no figures for it. */
function barsCard({ title, id, points, name, summary, caption, charts }) {
  const host = el('div');
  const body = points.length > 0 ? host : muted('Naukri sent no figures for this window.');
  const node = card(title, { id, caption, body });
  return {
    node,
    draw: () => {
      if (points.length === 0) return;
      const chart = createBarChart(host, { height: CHART_HEIGHT });
      // The bars are in the card's own hue.
      const hue = MARKS[id]?.[1];
      chart.update({ points: points.map((point) => ({ label: point.label, title: point.label, value: point.count })), name, summary, color: hue ? `var(--c-${hue})` : undefined });
      charts.push(chart);
    },
  };
}

function matchCards(score, charts) {
  const counts = matchCounts(score);
  const donutHost = el('div');
  const slices = [
    { key: 'high', label: 'High', value: counts.high, color: 'var(--ok)' },
    { key: 'medium', label: 'Medium', value: counts.medium, color: 'var(--warn)' },
    { key: 'low', label: 'Low', value: counts.low, color: 'var(--danger)' },
  ];
  const ratings = card('Match of your applications', {
    id: 'vis-match',
    aside: plural(score.total, 'application') + ' in 90 days',
    body: donutHost,
    caption: number(counts.complete) + ' of the ' + number(counts.high) + ' high matches ' + (counts.complete === 1 ? 'is a complete match' : 'are complete matches') + ". Naukri's rating of how well each job fits your profile.",
  });
  const fields = FIELD_LABELS.filter(([key]) => typeof score.fields[key] === 'number').map(([key, label]) => {
    const share = score.fields[key];
    const of = score.fieldCounts && typeof score.fieldCounts[key] === 'number' ? number(score.fieldCounts[key]) + ' of ' + number(score.total) + ' applications' : share + '% of the applications';
    return { label, title: label + ': ' + of, fraction: share / 100, display: share + '%' };
  });
  const parts = card('Which parts of your profile matched', {
    id: 'vis-fields',
    body: fields.length > 0 ? barList({ items: fields, label: 'Share of applications where each part of the profile matched' }) : muted('Naukri sent no figures for this.'),
    caption: 'The share of those applications where that part of your profile matched the job.',
  });
  return {
    nodes: [ratings, parts],
    draw: () => {
      const donut = createDonut(donutHost);
      donut.update({ slices, centerLabel: 'applications', summary: 'Match of your applications, high, medium and low' });
      charts.push(donut);
    },
  };
}

function keywordsCard({ latest, missingKeywords, profileSkills }, { showAll, toggle }) {
  // The same order the API ranks them in, so the first 25 are the ones it checked against the profile.
  const ranked = [...latest.searchedKeywords].sort((a, b) => b.count - a.count);
  const missing = new Set(missingKeywords.map((entry) => entry.keyword));
  const most = ranked[0]?.count || 1;
  const items = (showAll ? ranked : ranked.slice(0, TOP_KEYWORDS)).map((entry, index) => {
    let word;
    if (index >= TOP_KEYWORDS) word = chip(entry.keyword, { title: 'Only the ' + TOP_KEYWORDS + ' most searched words are checked against your profile' });
    else if (missing.has(entry.keyword)) word = chip(entry.keyword, { tone: 'warn', iconName: 'warning', title: 'not in your profile' });
    else word = chip(entry.keyword, { tone: 'ok', iconName: 'check', title: 'in your profile' });
    return { label: word, fraction: entry.count / most, display: number(entry.count) };
  });
  const body =
    ranked.length === 0
      ? muted('Naukri sent no search words with this sync.')
      : [
          el('div', { class: 'chips keyword-legend' }, [chip('In your profile', { tone: 'ok', iconName: 'check' }), chip('Not in your profile', { tone: 'warn', iconName: 'warning' })]),
          barList({ items, label: 'Words recruiters searched for, with how often', className: 'keyword-list' }),
          ranked.length > TOP_KEYWORDS
            ? el('button', { type: 'button', class: 'link-btn answer__more', 'aria-expanded': String(showAll), on: { click: toggle } }, showAll ? 'Show the top ' + TOP_KEYWORDS : 'Show all ' + ranked.length + ' words')
            : null,
          profileSkills.length === 0 ? el('p', { class: 'hint', text: 'Your profile lists no skills to compare with, or it could not be read, so every word shows as not in your profile.' }) : null,
        ];
  return card('What recruiters searched for', {
    id: 'vis-keywords',
    aside: showAll || ranked.length <= TOP_KEYWORDS ? plural(ranked.length, 'word') : 'Top ' + TOP_KEYWORDS + ' of ' + ranked.length,
    body,
    caption: 'The words recruiters searched when they found your profile, most searched first. Add a missing word to your profile only if it is true of you.',
  });
}

// ---------------------------------------------------------------------------------------------------------------- profile refresh

/**
 * Naukri's profile refresh: the newest, when Naukri last recorded a change to the profile, and how many the last 7 days had. With
 * NAUKRI_REFRESH_HEADLINE=false a refresh only opens the profile, and the caption says so instead of what a refresh saves.
 */
function refreshCard(refresh) {
  const { last, visibility } = refresh;
  const changed = visibility?.profileChangedAt?.value ?? null;
  const stale = refresh.warnings.includes('profile_stale');
  const caption = refresh.headlineOff
    ? "Your refreshes only open your profile (NAUKRI_REFRESH_HEADLINE=false), so Naukri's last-change time does not move. Recruiters can sort their search by how recently a profile changed. To change that, set NAUKRI_REFRESH_HEADLINE=true in .env."
    : 'A refresh saves your resume headline with a full stop added or taken away, so Naukri records your profile as changed. Recruiters can sort their search by how recently a profile changed.';
  const body =
    last === null
      ? el('p', { class: 'page-note' }, ['No Naukri refresh has been recorded yet. Run ', code('npm run refresh'), ', or schedule it with ', code('npm run refresh:schedule'), '.'])
      : [
          el('dl', { class: 'facts' }, [
            fact('Last refresh', whenNode(last.at)),
            fact('Result', refreshResultChip(last.result, last.detail)),
            fact('Profile last changed', changed ? whenNode(changed, { className: stale ? 'text-warn' : undefined }) : muted('Not read yet')),
            fact('Refreshes in the last 7 days', weekText(refresh.lastWeek)),
          ]),
          last.detail ? el('p', { class: 'hint', text: sentence(last.detail) }) : null,
        ];
  return card('Profile refresh', { id: 'vis-refresh', body, caption });
}

/** "8 Nov to 14 Nov", or the one day. */
const spanText = (span) => (span.from === span.to ? formatDay(span.from) : formatDay(span.from) + ' to ' + formatDay(span.to));

/** One side of the comparison: the average a day, and over how many days. */
const sideFact = (label, span) => fact(label, [number(span.average) + ' a day', ' ', muted('over ' + plural(span.days, 'day'))]);

/** The change from before to after, a day, in words. */
function changeText(before, after) {
  const change = Math.round((after - before) * 10) / 10;
  if (change === 0) return 'No change';
  return number(Math.abs(change)) + (change > 0 ? ' more a day' : ' fewer a day');
}

/**
 * Naukri's daily search appearances before the day of the first refresh that worked and after it, once each side has enough
 * days. The day of the refresh is on neither side.
 */
function beforeAfterCard(beforeAfter) {
  let body;
  if (beforeAfter === null) {
    body = muted('No Naukri refresh has worked yet, so there is nothing to compare.');
  } else if (!beforeAfter.enough) {
    const { before, after } = beforeAfter;
    body = el('p', {
      class: 'page-note',
      text: 'Not enough days yet. Each side needs at least ' + MIN_COMPARED_DAYS + ' days with a figure: so far there ' + (before.days === 1 ? 'is ' : 'are ') + plural(before.days, 'day') + ' before the day of the first refresh and ' + plural(after.days, 'day') + ' after it.',
    });
  } else {
    const { before, after } = beforeAfter;
    body = [
      el('dl', { class: 'facts' }, [
        sideFact('Search appearances before', before),
        sideFact('Search appearances after', after),
        fact('Change', changeText(before.average, after.average)),
      ]),
      el('p', { class: 'hint', text: 'Before: ' + spanText(before) + '. After: ' + spanText(after) + '.' }),
    ];
  }
  return card('Before and after the first refresh', {
    id: 'vis-before-after',
    aside: beforeAfter ? el('span', { title: 'The first Naukri refresh that worked: ' + exactTime(beforeAfter.firstAt), text: 'First refresh ' + formatDay(beforeAfter.firstDay) }) : null,
    body,
    caption:
      "Naukri's own count of your search appearances per day, from the syncs and refreshes: up to 7 days before the day of your first Naukri refresh that worked, and every day after it. That day counts on neither side, since Naukri's figures are whole days and the refresh came partway through it. Other things move the count too, such as the jobs you apply to and the day of the week.",
  });
}

/** The newest Naukri refreshes, newest first: when, what came of each, what was done to the headline, and the count the profile page showed. */
function recentRefreshesCard(recent) {
  const columns = [
    { label: 'When', width: 180, render: (row) => el('span', { class: 'cell__text', title: exactTime(row.at), text: formatDateTime(row.at) }) },
    { label: 'Result', width: 180, render: (row) => refreshResultChip(row.result, row.detail) },
    { label: 'Headline', render: (row) => (row.headline ? el('span', { class: 'cell__text', text: headlineChange(row.headline) }) : muted(NO_VALUE)) },
    { label: 'Search appearances shown', width: 210, render: (row) => (row.searchAppearances === null ? muted(NO_VALUE) : el('span', { class: 'num', text: number(row.searchAppearances) })) },
  ];
  return card('Latest Naukri refreshes', {
    id: 'vis-refreshes',
    flush: true,
    aside: 'Newest first, with the search appearances the profile page showed',
    body: simpleTable({ caption: 'The latest Naukri refreshes, newest first', columns, rows: recent }),
  });
}

/** Naukri's profile refresh with the comparison beside it, and the table of the latest; the first card alone before any refresh. */
function refreshParts(data) {
  const refresh = data.refresh;
  if (!refresh) return [];
  if (refresh.last === null) return [refreshCard(refresh)];
  return [
    el('div', { class: 'card-grid' }, [refreshCard(refresh), beforeAfterCard(data.beforeAfter)]),
    refresh.recent.length > 0 ? recentRefreshesCard(refresh.recent) : null,
  ];
}

// ---------------------------------------------------------------------------------------------------------------- job skills

/**
 * The skills the job openings the tool met list most, each counted once per opening with its spellings taken together, and
 * marked by whether your profile has it, as the searched words are.
 */
function jobSkillsCard({ jobSkills, profileSkills }) {
  const { top, openings, openingsWithSkills } = jobSkills;
  const most = top[0]?.openings || 1;
  const items = top.map((entry) => ({
    label: entry.inProfile
      ? chip(entry.skill, { tone: 'ok', iconName: 'check', title: 'in your profile' })
      : chip(entry.skill, { tone: 'warn', iconName: 'warning', title: 'not in your profile' }),
    title: entry.skill + ': listed by ' + plural(entry.openings, 'opening'),
    fraction: entry.openings / most,
    display: number(entry.openings),
  }));
  const body =
    top.length === 0
      ? muted('None of the job openings the tool met lists any skills yet.')
      : [
          el('div', { class: 'chips keyword-legend' }, [chip('In your profile', { tone: 'ok', iconName: 'check' }), chip('Not in your profile', { tone: 'warn', iconName: 'warning' })]),
          barList({ items, label: 'Skills the job openings ask for, with how many openings list each', className: 'keyword-list' }),
          profileSkills.length === 0 ? el('p', { class: 'hint', text: 'Your profile lists no skills to compare with, or it could not be read, so every skill shows as not in your profile.' }) : null,
        ];
  return card('Skills the jobs ask for', {
    id: 'vis-job-skills',
    aside: 'Top ' + top.length + ' \u00b7 ' + plural(openings, 'opening'),
    body,
    caption:
      'The skills listed by the most job openings the tool met, from the skills each job lists, and on Naukri from its search tags too. ' +
      'A skill counts once per opening, however it is spelled and however many times the site listed the opening. ' +
      plural(openingsWithSkills, 'opening') + ' of ' + number(openings) + (openingsWithSkills === 1 ? ' lists' : ' list') + ' skills. Add a skill to your profile only if it is true of you.',
  });
}

// ---------------------------------------------------------------------------------------------------------------- the page

const skeletonView = () =>
  el('div', { class: 'stack', 'aria-busy': 'true' }, [
    skeletonCard({ height: 24, titleWidth: 220 }),
    el('div', { class: 'kpi-strip kpi-strip--4' }, Array.from({ length: 4 }, () => kpiSkeleton())),
    el('div', { class: 'card-grid' }, [skeletonCard({ height: CHART_HEIGHT }), skeletonCard({ height: CHART_HEIGHT })]),
    el('div', { class: 'card-grid' }, [skeletonCard({ height: 150 }), skeletonCard({ height: 150 })]),
    el('div', { class: 'card-grid' }, [skeletonCard({ height: 190 }), skeletonCard({ height: 190 })]),
    skeletonCard({ height: 320 }),
  ]);

export function mount(root, ctx) {
  const { signal } = ctx;
  const loader = createLoader(signal);
  const charts = [];
  let data = null;
  let loaded = false;

  const address = bindAddress(ctx, {
    read: (query) => ({ all: query.get('keywords') === 'all' }),
    write: (view) => ({ keywords: view.all ? 'all' : undefined }),
    onView: () => {
      if (loaded && data?.latest) render();
    },
  });

  function destroyCharts() {
    while (charts.length > 0) charts.pop().destroy();
  }

  function render() {
    destroyCharts();
    const { latest, previous } = data;
    if (latest === null) {
      const text = "Naukri's own figures: how often recruiters find your profile, what they search for, and how your applications match their jobs. A browser window opens for a few seconds. Indeed and Wellfound have no profile performance data.";
      const actions = [syncButton(ctx, { variant: 'primary', site: 'naukri' })];
      const empty = el('div', { class: 'card' }, emptyState({ icon: 'visibility', title: 'Run a sync to see how your profile performs on Naukri', text, actions }));
      // The refreshes and the skills the jobs ask for need no sync, so they show once there are any.
      const more = [...(data.refresh?.last ? refreshParts(data) : []), data.jobSkills?.top.length > 0 ? jobSkillsCard(data) : null].filter(Boolean);
      root.replaceChildren(more.length === 0 ? empty : el('div', { class: 'stack' }, [empty, ...more]));
      return;
    }
    const week = barsCard({ title: 'Search appearances per day', id: 'vis-days', points: latest.searchAppearances7d.byDay.map((e) => ({ label: e.day, count: e.count })), name: 'Search appearances', summary: 'Search appearances per day, last 7 days', caption: "How often your profile came up in recruiters' searches on each of the last 7 days.", charts });
    const months = barsCard({ title: 'Search appearances per month', id: 'vis-months', points: latest.searchAppearances90d.byMonth.map((e) => ({ label: e.month, count: e.count })), name: 'Search appearances', summary: 'Search appearances per month, last 90 days', caption: 'The same count by month, over the last 90 days.', charts });
    const match = latest.matchScore90d ? matchCards(latest.matchScore90d, charts) : null;
    const nodes = [
      headerCard(latest, ctx),
      el('section', {}, [el('h2', { class: 'sr-only', text: 'Key figures' }), el('div', { class: 'kpi-strip kpi-strip--4' }, kpis(latest, previous))]),
      el('div', { class: 'card-grid' }, [week.node, months.node]),
      ...refreshParts(data),
      match ? el('div', { class: 'card-grid' }, match.nodes) : card('Match of your applications', { id: 'vis-match', body: muted('Naukri has not sent match scores yet. They arrive with the next sync.') }),
      keywordsCard(data, { showAll: address.view.all, toggle: () => address.set({ all: !address.view.all }, { replace: true }) }),
      data.jobSkills ? jobSkillsCard(data) : null,
    ];
    keepFocus(root, () => root.replaceChildren(el('div', { class: 'stack' }, nodes)));
    week.draw();
    months.draw();
    match?.draw();
  }

  async function load({ quiet = false } = {}) {
    if (signal.aborted) return;
    if (!quiet || !loaded) root.replaceChildren(skeletonView());
    try {
      const result = await loader.run((s) => api.get('/api/visibility', undefined, { signal: s }));
      if (result === null) return;
      data = result.value;
      loaded = true;
      render();
    } catch (error) {
      if (quiet && loaded) return;
      loaded = false;
      destroyCharts();
      root.replaceChildren(errorCard({ title: 'Could not load the visibility figures', message: error.message, onRetry: () => load() }));
    }
  }

  ctx.onDataChanged(() => load({ quiet: true }));
  void load();

  return {
    update(route) {
      address.sync(route);
    },
    unmount: destroyCharts,
  };
}
