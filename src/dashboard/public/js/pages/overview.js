// The overview: six KPI tiles, each with its hue and icon, today's quota as a meter per site, the applications chart, the
// funnel in its stage colours, the stage donut, the recent activity, and what needs the owner.

import { api, createLoader } from '../api.js';
import { bindAddress } from '../address.js';
import { createAreaChart } from '../charts/area.js';
import { legend } from '../charts/common.js';
import { createDonut } from '../charts/donut.js';
import { createFunnel } from '../charts/funnel.js';
import { card } from '../components/card.js';
import { stageLabel } from '../components/chip.js';
import { button } from '../components/controls.js';
import { errorCard, noApplicationsYet } from '../components/empty.js';
import { kpiCard, kpiSkeleton } from '../components/kpi.js';
import { skeletonCard } from '../components/skeleton.js';
import { el, icon, keepFocus } from '../dom.js';
import { daysBetween, deltaOf, exactTime, formatDay, NO_VALUE, number, percent, plural, relativeTime } from '../format.js';
import { detailHref, hrefFor } from '../router.js';
import { siteName, sites } from '../sites.js';
import { rangeLabel, rangeParams, siteParams, state } from '../state.js';

const AREA_HEIGHT = 260;
const BUCKET_WEEK_FROM = 100;
const BUCKET_MONTH_FROM = 400;
/** The colour of the recruiter-action bars behind the applications area, the blue of the Recruiter actions tile. */
const BARS_COLOUR = 'var(--c-blue)';

/** One point per day, or per week or month when the range is long, so the chart stays readable. */
export function chartPoints(series) {
  const actions = new Map(series.recruiterActionsByDay.map((entry) => [entry.day, entry.count]));
  const daily = series.applicationsByDay.map((entry) => ({ day: entry.day, area: entry.applied + entry.unknown, bars: actions.get(entry.day) ?? 0 }));
  const size = daily.length <= BUCKET_WEEK_FROM ? 1 : daily.length <= BUCKET_MONTH_FROM ? 7 : 30;
  const points = [];
  for (let start = 0; start < daily.length; start += size) {
    const group = daily.slice(start, start + size);
    const first = group[0].day;
    const last = group[group.length - 1].day;
    points.push({
      label: formatDay(first),
      title: size === 1 ? formatDay(first, { weekday: true }) : `${formatDay(first)} – ${formatDay(last)}`,
      area: group.reduce((sum, entry) => sum + entry.area, 0),
      bars: group.reduce((sum, entry) => sum + entry.bars, 0),
    });
  }
  return { points, grain: size === 1 ? 'day' : size === 7 ? 'week' : 'month' };
}

function deltaFor(kpi, days) {
  const delta = deltaOf(kpi.value, kpi.previous);
  if (delta === null) return null;
  const words = delta.direction === 'up' ? 'up' : delta.direction === 'down' ? 'down' : 'no change';
  return {
    ...delta,
    title: `${number(kpi.value)} now, ${number(kpi.previous)} in the previous ${plural(days, 'day')}`,
    sr: delta.direction === 'flat' ? 'no change on the previous period' : `${words} ${number(Math.abs(delta.change))} on the previous period`,
  };
}

function buildKpis(overview, { onAttention }) {
  const { kpis, range } = overview;
  const days = daysBetween(range.from, range.to) + 1;
  const allTime = state.get('range').preset === 'all';
  const period = (kpi) => (deltaFor(kpi, days) === null ? { caption: { text: allTime ? 'all time' : 'no earlier period', title: 'There is no earlier period to compare with.' } } : { delta: deltaFor(kpi, days) });
  const rate = kpis.responseRate;
  return [
    kpiCard({ label: 'Applications', icon: 'applications', hue: 'violet', value: number(kpis.applications.value), spark: kpis.applications.spark, sparkLabel: 'Applications per day', ...period(kpis.applications) }),
    kpiCard({ label: 'Recruiter actions', icon: 'users', hue: 'blue', value: number(kpis.recruiterActions.value), spark: kpis.recruiterActions.spark, sparkLabel: 'Applications with a recruiter action, per day', ...period(kpis.recruiterActions) }),
    kpiCard({
      label: 'Response rate',
      icon: 'reply',
      hue: 'cyan',
      value: percent(rate.value),
      help: rate.definition,
      caption: { text: `${number(rate.numerator)} of ${number(rate.denominator)} applications`, title: rate.definition },
    }),
    kpiCard({ label: 'Shortlisted or further', icon: 'star', hue: 'green', value: number(kpis.shortlisted.value), spark: kpis.shortlisted.spark, sparkLabel: 'Shortlisted or further, per day', ...period(kpis.shortlisted) }),
    kpiCard({
      label: 'Needs attention',
      icon: 'bell',
      hue: 'amber',
      value: number(kpis.attention.value),
      spark: kpis.attention.spark,
      sparkLabel: 'Items needing attention, by date',
      caption: { text: 'right now', title: 'Counted as of now, whatever the date range is.' },
      onClick: onAttention,
      title: 'Jump to the list of what needs you',
    }),
    kpiCard({
      label: 'Follow-ups due',
      icon: 'calendar',
      hue: 'rose',
      value: number(kpis.followUpsDue.value),
      spark: kpis.followUpsDue.spark,
      sparkLabel: 'Follow-ups, by date',
      caption: { text: 'due now', title: 'Follow-up dates that are today or earlier.' },
      href: hrefFor('/applications', { followUp: 'due', range: 'all' }),
      title: 'Open the applications that are due for a follow-up',
    }),
  ];
}

/** The sites of a group's items in words, in the site list's order: "Naukri", "Naukri or Wellfound". An item from an older server names no site. */
function sitesOf(items) {
  const order = sites().map((site) => site.id);
  const ids = [...new Set(items.map((item) => item.site).filter(Boolean))].sort((a, b) => order.indexOf(a) - order.indexOf(b));
  const names = ids.map(siteName);
  if (names.length === 0) return 'its site';
  return names.length === 1 ? names[0] : `${names.slice(0, -1).join(', ')} or ${names[names.length - 1]}`;
}

// A hint is the heading's tooltip: a sentence, or one made from the group's items. A hue marks the group's kind.
const ATTENTION_GROUPS = [
  { kind: 'unknown_outcome', title: 'Unknown outcome', icon: 'warning', hue: 'amber', hint: (items) => `Apply was clicked but no confirmation was seen. Check each on ${sitesOf(items)}.` },
  { kind: 'question', title: 'Question needs you', icon: 'answers', hue: 'violet', hint: 'The tool stopped at a question it could not answer.' },
  { kind: 'follow_up', title: 'Follow-up due', icon: 'calendar', hue: 'rose', hint: 'Follow-up dates that are today or earlier.' },
  { kind: 'provider_cooling', title: 'Provider cooling down', icon: 'bolt', hue: 'orange', hint: 'An AI provider is waiting out a rate limit.' },
  { kind: 'sync_overdue', title: 'Sync overdue', icon: 'sync', hue: 'blue', hint: 'Naukri has not been read for a while.' },
  { kind: 'profile_refresh', title: 'Profile refresh', icon: 'visibility', hue: 'pink', hint: (items) => `The profile refresh on ${sitesOf(items)} needs you: a saved login has expired, a refresh failed, stopped at a check, or did not count, or a setting hides you from recruiters.` },
];

function attentionLine(item, { onSync }) {
  const name = item.company ? `${item.title} · ${item.company}` : item.title;
  let main;
  if (item.applicationId) main = el('a', { class: 'attention__link', href: detailHref(item.applicationId), title: name, text: name });
  else if (item.kind === 'provider_cooling' || item.kind === 'profile_refresh') main = el('a', { class: 'attention__link', href: hrefFor('/health'), text: name });
  else main = el('span', { class: 'attention__link', text: name });
  // The API words a cooling provider's end as a raw timestamp; here it reads as how long is left.
  const cooling = item.kind === 'provider_cooling' && item.at;
  const detail = cooling ? `Cooling down, ready ${relativeTime(item.at)}` : item.detail;
  const showTime = item.at && item.kind !== 'follow_up' && !cooling;
  const time = showTime ? el('span', { class: 'attention__time', title: exactTime(item.at), text: relativeTime(item.at) }) : null;
  const action = item.kind === 'sync_overdue' ? button({ text: 'Sync now', small: true, onClick: onSync }) : time;
  return el('li', { class: 'attention__item' }, [el('div', { class: 'attention__main' }, [main, el('span', { class: 'attention__detail', text: ` – ${detail}` })]), action]);
}

function attentionBody(items, actions) {
  if (items.length === 0) {
    return el('div', { class: 'attention__none' }, [icon('check', { size: 20 }), el('span', { text: 'Nothing needs your attention right now.' })]);
  }
  return el(
    'div',
    {},
    ATTENTION_GROUPS.flatMap((group) => {
      const mine = items.filter((item) => item.kind === group.kind);
      if (mine.length === 0) return [];
      return el('div', { class: 'attention__group' }, [
        el('h3', { class: 'attention__heading', title: typeof group.hint === 'function' ? group.hint(mine) : group.hint }, [
          el('span', { class: 'attention__icon', 'aria-hidden': 'true', dataset: { hue: group.hue } }, icon(group.icon)),
          el('span', { text: group.title }),
          el('span', { class: 'badge', text: String(mine.length) }),
        ]),
        el('ul', {}, mine.map((item) => attentionLine(item, actions))),
      ]);
    }),
  );
}

// What happened, as an icon and its hue: an application went in (green), a site said something of one (blue), a run ended (violet).
const ACTIVITY_ICONS = { application: ['check', 'green'], site_status: ['visibility', 'blue'], run: ['runs', 'violet'] };

function activityBody(items) {
  if (items.length === 0) return el('div', { class: 'attention__none' }, el('span', { text: 'Nothing has happened yet.' }));
  return el(
    'div',
    { class: 'activity', tabindex: '0', role: 'region', 'aria-label': 'Recent activity' },
    el(
      'ul',
      {},
      items.map((item) => {
        const [iconName, hue] = ACTIVITY_ICONS[item.kind] ?? ['info', 'slate'];
        const name = item.company ? `${item.title} · ${item.company}` : item.title;
        return el('li', { class: 'activity__item' }, [
          el('span', { class: 'activity__icon', 'aria-hidden': 'true', dataset: { hue } }, icon(iconName)),
          el('div', { style: { minWidth: 0 } }, [
            el('div', { class: 'activity__title', title: name }, item.applicationId ? el('a', { href: detailHref(item.applicationId), text: name }) : el('span', { text: name })),
            el('div', { class: 'activity__detail', title: item.detail, text: item.detail || NO_VALUE }),
          ]),
          el('span', { class: 'activity__time', title: exactTime(item.at), text: relativeTime(item.at) }),
        ]);
      }),
    ),
  );
}

function skeletonView() {
  return el('div', { class: 'stack', 'aria-busy': 'true' }, [
    el('div', { class: 'kpi-strip' }, Array.from({ length: 6 }, () => kpiSkeleton())),
    el('div', { class: 'dash-grid' }, [skeletonCard({ height: AREA_HEIGHT }), skeletonCard({ height: 248 })]),
    el('div', { class: 'dash-grid dash-grid--flip' }, [skeletonCard({ height: 300 }), skeletonCard({ height: 440, flush: true })]),
    skeletonCard({ height: 120 }),
  ]);
}

/**
 * Today's live applications against each site's daily limit, India time, as a run counts them, whatever the range or site
 * shown: one meter per site in the site's colour, with "13 of 50" beside it. A company-site job the site took as an
 * application when the tool pressed its button counts too. The figures and the tooltip are the ones the sentence before this
 * meter gave ("Naukri 50 of 50 today, Indeed 3 of 25").
 */
function quotaStrip(today) {
  if (!Array.isArray(today) || today.length === 0) return null;
  const words = today.map((entry) => `${siteName(entry.site)} ${number(entry.made)} of ${number(entry.cap)}`).join(', ') + ' today';
  const marked = today.filter((entry) => entry.marked > 0).map((entry) => `${siteName(entry.site)} ${number(entry.marked)}`);
  const pressed = marked.length > 0 ? ` Of these, company-site jobs the site took as applications when the tool pressed its button: ${marked.join(', ')}.` : '';
  const title = `Live applications made today against each site's daily limit, India time, counted as a run counts them: a company-site job the site lists as applied once the tool pressed its button counts too.${pressed} Not limited by the date range or the site switch.`;
  const items = today.map((entry) => {
    const share = entry.cap > 0 ? Math.max(0, Math.min(1, entry.made / entry.cap)) : 0;
    return el('li', { class: 'quota__item', dataset: { site: entry.site } }, [
      el('span', { class: 'quota__name', text: siteName(entry.site) }),
      el('span', { class: 'quota__track', 'aria-hidden': 'true' }, el('span', { class: 'quota__fill', style: { width: `${share * 100}%` } })),
      el('span', { class: 'quota__figure', text: `${number(entry.made)} of ${number(entry.cap)}` }),
    ]);
  });
  return el('div', { class: 'quota', title, role: 'group', 'aria-label': `Today's applications against each site's daily limit: ${words}` }, [
    el('span', { class: 'quota__title' }, [icon('clock'), el('span', { text: 'Today' })]),
    el('ul', { class: 'quota__items' }, items),
  ]);
}

export function mount(root, ctx) {
  // The overview's whole view is the date range and the site: an address that names them sets them, and the address always names the ones in use.
  const address = bindAddress(ctx, { range: true, site: true, read: () => ({}), write: () => ({}) });
  const loader = createLoader(ctx.signal);
  const charts = [];
  let loaded = false;

  function destroyCharts() {
    while (charts.length > 0) charts.pop().destroy();
  }

  function render({ overview, total }) {
    destroyCharts();
    loaded = true;
    if (total === 0) {
      root.replaceChildren(el('div', { class: 'card' }, noApplicationsYet()));
      return;
    }
    const { points, grain } = chartPoints(overview.series);
    const range = rangeLabel(state.get('range'));
    const areaHost = el('div');
    const funnelHost = el('div');
    const donutHost = el('div');
    const attention = card('Needs attention', {
      id: 'attention',
      icon: 'bell',
      hue: 'amber',
      aside: overview.attention.length > 0 ? `${overview.attention.length} open` : null,
      body: attentionBody(overview.attention, { onSync: () => ctx.shell.sync.start() }),
      flush: true,
    });
    const toAttention = () => {
      const calm = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
      attention.scrollIntoView({ behavior: calm ? 'auto' : 'smooth', block: 'start' });
      attention.querySelector('#attention-title')?.focus({ preventScroll: true });
    };
    const legendItems = [
      { label: 'Applications', color: 'var(--accent)' },
      { label: 'Recruiter actions', color: BARS_COLOUR },
    ];

    root.replaceChildren(
      el('div', { class: 'stack' }, [
        el('section', {}, [el('h2', { class: 'sr-only', text: 'Key figures' }), el('div', { class: 'kpi-strip' }, buildKpis(overview, { onAttention: toAttention })), quotaStrip(overview.today)]),
        el('div', { class: 'dash-grid' }, [
          card('Applications and recruiter actions', {
            icon: 'trending',
            hue: 'violet',
            aside: [el('span', { text: `Per ${grain} · ${range}` }), legend(legendItems)],
            body: areaHost,
          }),
          card('Funnel', { icon: 'funnel', hue: 'cyan', aside: range, body: funnelHost }),
        ]),
        el('div', { class: 'dash-grid dash-grid--flip' }, [
          card('Stages', { icon: 'pie', hue: 'green', aside: range, body: donutHost }),
          card('Recent activity', { icon: 'clock', hue: 'blue', aside: `Latest ${overview.activity.length}`, flush: true, body: activityBody(overview.activity) }),
        ]),
        attention,
      ]),
    );

    const area = createAreaChart(areaHost, { height: AREA_HEIGHT });
    area.update({ points, areaName: 'Applications', barsName: 'Recruiter actions', barsColor: BARS_COLOUR, summary: `Applications and recruiter actions per ${grain}, ${range}` });
    const funnel = createFunnel(funnelHost, { steps: overview.funnel.length });
    funnel.update({
      steps: overview.funnel.map((step) => ({ label: stageLabel(step.stage), count: step.count, rate: step.rate, color: `var(--stage-${step.stage})` })),
      summary: `Funnel, ${range}`,
    });
    const donut = createDonut(donutHost);
    const slices = overview.stages.map((entry) => ({ key: entry.stage, label: stageLabel(entry.stage), value: entry.count, color: `var(--stage-${entry.stage})` }));
    donut.update({ slices, centerLabel: 'applications', summary: `Applications by stage, ${range}` });
    charts.push(area, funnel, donut);
  }

  // Everything counts as "no applications at all" only when there is none in all time (on the site shown), not just none in this range.
  async function totalEver(overview, signal) {
    if (Object.keys(rangeParams()).length === 0) return overview.kpis.applications.value;
    const summary = ctx.shell.sync.summary();
    if (summary && summary.site === state.get('site')) return summary.applications;
    return (await api.get('/api/overview', siteParams(), { signal })).kpis.applications.value;
  }

  async function load({ quiet = false } = {}) {
    if (!quiet || !loaded) root.replaceChildren(skeletonView());
    try {
      const result = await loader.run(async (signal) => {
        const overview = await api.get('/api/overview', { ...rangeParams(), ...siteParams() }, { signal });
        return { overview, total: await totalEver(overview, signal) };
      });
      if (result !== null) keepFocus(root, () => render(result.value));
    } catch (error) {
      if (quiet && loaded) return;
      destroyCharts();
      loaded = false;
      root.replaceChildren(errorCard({ title: 'Could not load the overview', message: error.message, onRetry: () => load() }));
    }
  }

  state.subscribe('range', () => load(), { signal: ctx.signal });
  state.subscribe('site', () => load(), { signal: ctx.signal });
  ctx.onDataChanged(() => load({ quiet: true }));
  void load();
  return {
    update(route) {
      address.sync(route);
    },
    unmount: destroyCharts,
  };
}
