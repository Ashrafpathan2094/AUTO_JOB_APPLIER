// The visibility page: how the profile performs on Naukri, from the newest sync. The figures are Naukri's own: how often recruiters
// found the profile (7 days and 90 days), what recruiters did with it, how the applications match their jobs, and the words
// recruiters searched for, each marked by whether the profile has it. The date range does not apply: Naukri's windows are fixed.

import { api, createLoader } from '../api.js';
import { bindAddress } from '../address.js';
import { createBarChart } from '../charts/bars.js';
import { createDonut } from '../charts/donut.js';
import { barList } from '../components/bar-list.js';
import { chip } from '../components/chip.js';
import { emptyState, errorCard } from '../components/empty.js';
import { kpiCard, kpiSkeleton } from '../components/kpi.js';
import { skeletonCard } from '../components/skeleton.js';
import { syncButton } from '../components/sync-button.js';
import { el, keepFocus } from '../dom.js';
import { deltaOf, exactTime, NO_VALUE, number, percent, plural, relativeTime } from '../format.js';

const TOP_KEYWORDS = 25;
const CHART_HEIGHT = 220;

const FIELD_LABELS = [
  ['industry', 'Industry'],
  ['experience', 'Experience'],
  ['functionalArea', 'Functional area'],
  ['keySkills', 'Key skills'],
  ['earlyApplicant', 'Early applicant'],
  ['location', 'Location'],
];

const muted = (text, attrs = {}) => el('span', { class: 'muted', ...attrs, text });

/** The change as Naukri states it, in percent against the period before. */
function percentDelta(change, window) {
  const direction = change > 0 ? 'up' : change < 0 ? 'down' : 'flat';
  const text = (change > 0 ? '+' : '') + change + '% vs the previous ' + window;
  const words = direction === 'up' ? 'up' : direction === 'down' ? 'down' : 'no change';
  return { direction, text, title: "Naukri's own comparison with the " + window + ' before', sr: words + ' ' + Math.abs(change) + '% on the previous ' + window };
}

/** The change since the previous sync, when Naukri gave no percentage. */
function syncDelta(value, previous, previousAt) {
  const delta = deltaOf(value, previous);
  if (delta === null) return null;
  const sign = delta.direction === 'up' ? '+' : delta.direction === 'down' ? '-' : '';
  return {
    direction: delta.direction,
    text: sign + number(Math.abs(delta.change)) + ' vs the previous sync',
    title: 'It was ' + number(previous) + ' at the previous sync (' + exactTime(previousAt) + ')',
    sr: (delta.direction === 'flat' ? 'no change' : (delta.direction === 'up' ? 'up ' : 'down ') + number(Math.abs(delta.change))) + ' on the previous sync',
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
  const weekDelta = typeof week.changePercent === 'number' ? percentDelta(week.changePercent, '7 days') : syncDelta(week.total, previous?.searchAppearances7d.total, previous?.syncedAt);
  const quarterDelta = typeof quarter.changePercent === 'number' ? percentDelta(quarter.changePercent, '90 days') : syncDelta(quarter.total, previous?.searchAppearances90d.total, previous?.syncedAt);
  const actions = latest.recruiterActions90d;
  const actionsDelta = typeof actions === 'number' ? syncDelta(actions, previous?.recruiterActions90d, previous?.syncedAt) : null;
  const score = latest.matchScore90d;
  const counts = score ? matchCounts(score) : null;
  const none = { text: 'not in this sync', title: 'This figure arrives with the next sync.' };
  return [
    kpiCard({ label: 'Search appearances, 7 days', value: number(week.total), delta: weekDelta, caption: weekDelta ? null : { text: 'no earlier figure' }, spark: week.byDay.map((entry) => entry.count), sparkLabel: 'Search appearances per day, last 7 days' }),
    kpiCard({ label: 'Search appearances, 90 days', value: number(quarter.total), delta: quarterDelta, caption: quarterDelta ? null : { text: 'no earlier figure' } }),
    kpiCard({
      label: 'Recruiter actions on your profile, 90 days',
      value: typeof actions === 'number' ? number(actions) : NO_VALUE,
      delta: actionsDelta,
      caption: actionsDelta ? null : typeof actions === 'number' ? { text: 'no earlier figure' } : none,
      help: 'What recruiters did with your profile over the last 90 days: views, downloads, and the like. This is not the count of applications with a recruiter action.',
    }),
    kpiCard({
      label: 'Match of your applications',
      value: score ? number(score.high) + '%' : NO_VALUE,
      caption: score ? { text: number(counts.high) + ' of ' + plural(score.total, 'application') } : none,
      help: 'The share of your applications in the last 90 days that Naukri rates a high or complete match for the job.',
    }),
  ];
}

// ---------------------------------------------------------------------------------------------------------------- cards

function card(title, { aside, caption, body, id }) {
  return el('section', { class: 'card', 'aria-labelledby': id }, [
    el('div', { class: 'card__header' }, [el('h2', { class: 'card__title', id, text: title }), aside ? el('div', { class: 'card__aside' }, aside) : null]),
    el('div', { class: 'card__body' }, [body, caption ? el('p', { class: 'hint chart-note', text: caption }) : null]),
  ]);
}

function headerCard(latest, ctx) {
  return el('section', { class: 'card', 'aria-labelledby': 'vis-header' }, [
    el('div', { class: 'card__header' }, [
      el('h2', { class: 'card__title', id: 'vis-header', text: 'Naukri profile performance' }),
      el('div', { class: 'card__aside' }, [el('span', { title: 'Synced ' + exactTime(latest.syncedAt), text: 'Synced ' + relativeTime(latest.syncedAt) }), syncButton(ctx)]),
    ]),
    el('div', { class: 'card__body' }, el('p', { class: 'page-note', text: "Naukri's own figures from the last sync, over its own 7 and 90 day windows. The date range does not apply here." })),
  ]);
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
      chart.update({ points: points.map((point) => ({ label: point.label, title: point.label, value: point.count })), name, summary });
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

// ---------------------------------------------------------------------------------------------------------------- the page

const skeletonView = () =>
  el('div', { class: 'stack', 'aria-busy': 'true' }, [
    skeletonCard({ height: 24, titleWidth: 220 }),
    el('div', { class: 'kpi-strip kpi-strip--4' }, Array.from({ length: 4 }, () => kpiSkeleton())),
    el('div', { class: 'card-grid' }, [skeletonCard({ height: CHART_HEIGHT }), skeletonCard({ height: CHART_HEIGHT })]),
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
      const text = "Naukri's own figures: how often recruiters find your profile, what they search for, and how your applications match their jobs. A browser window opens for a few seconds.";
      const actions = [syncButton(ctx, { variant: 'primary' })];
      root.replaceChildren(el('div', { class: 'card' }, emptyState({ icon: 'visibility', title: 'Run a sync to see how your profile performs on Naukri', text, actions })));
      return;
    }
    const week = barsCard({ title: 'Search appearances per day', id: 'vis-days', points: latest.searchAppearances7d.byDay.map((e) => ({ label: e.day, count: e.count })), name: 'Search appearances', summary: 'Search appearances per day, last 7 days', caption: "How often your profile came up in recruiters' searches on each of the last 7 days.", charts });
    const months = barsCard({ title: 'Search appearances per month', id: 'vis-months', points: latest.searchAppearances90d.byMonth.map((e) => ({ label: e.month, count: e.count })), name: 'Search appearances', summary: 'Search appearances per month, last 90 days', caption: 'The same count by month, over the last 90 days.', charts });
    const match = latest.matchScore90d ? matchCards(latest.matchScore90d, charts) : null;
    const nodes = [
      headerCard(latest, ctx),
      el('section', {}, [el('h2', { class: 'sr-only', text: 'Key figures' }), el('div', { class: 'kpi-strip kpi-strip--4' }, kpis(latest, previous))]),
      el('div', { class: 'card-grid' }, [week.node, months.node]),
      match ? el('div', { class: 'card-grid' }, match.nodes) : card('Match of your applications', { id: 'vis-match', body: muted('Naukri has not sent match scores yet. They arrive with the next sync.') }),
      keywordsCard(data, { showAll: address.view.all, toggle: () => address.set({ all: !address.view.all }, { replace: true }) }),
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
