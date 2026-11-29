// The overview, in the order the owner reads it: the hero (a greeting, the day in one sentence, each site's run going now, a
// meter per site for today's applications against its daily limit, and the hunt calendar with its streaks); the six figures beside what needs the owner; the applications
// per day stacked by site with the recruiter actions over them, beside how far the applications got (the funnel and where they
// stand now); then what gets replies beside the recent activity.

import { api, createLoader, saveAnnotation } from '../api.js';
import { bindAddress } from '../address.js';
import { legend } from '../charts/common.js';
import { createCalendar, streaks } from '../charts/calendar.js';
import { createStackedChart } from '../charts/stacked.js';
import { card } from '../components/card.js';
import { stageLabel } from '../components/chip.js';
import { button } from '../components/controls.js';
import { errorCard, noApplicationsYet } from '../components/empty.js';
import { kpiCard, kpiSkeleton } from '../components/kpi.js';
import { skeleton, skeletonCard } from '../components/skeleton.js';
import { el, externalLink, icon, keepFocus } from '../dom.js';
import { toast } from '../components/toast.js';
import { addDays, dayKey, daysBetween, deltaOf, exactTime, formatDay, NO_VALUE, number, percent, plural, relativeTime } from '../format.js';
import { detailHref, hrefFor } from '../router.js';
import { siteName, sites } from '../sites.js';
import { rangeLabel, rangeParams, siteParams, state } from '../state.js';
import { rateText, repliesSentence } from '../replies.js';

export { repliesSentence };

const CHART_HEIGHT = 260;
const BUCKET_WEEK_FROM = 100;
const BUCKET_MONTH_FROM = 400;
/** The colour of the recruiter-action line over the columns, the blue of the Recruiter actions tile. */
const LINE_COLOUR = 'var(--c-blue)';
/** How long the figures count up and the meters fill, on the page's first load. */
const COUNT_MS = 700;

const calm = () => window.matchMedia('(prefers-reduced-motion: reduce)').matches;

/**
 * One point per day, or per week or month when the range is long, so the chart stays readable: each with the day's
 * applications by site (applied and unknown) and its recruiter actions.
 */
export function chartPoints(series) {
  const actions = new Map(series.recruiterActionsByDay.map((entry) => [entry.day, entry.count]));
  const daily = series.applicationsByDay.map((entry) => ({
    day: entry.day,
    // A server from before the split by site gives the day's total, under no site.
    parts: entry.bySite ?? { all: entry.applied + entry.unknown },
    line: actions.get(entry.day) ?? 0,
  }));
  const size = daily.length <= BUCKET_WEEK_FROM ? 1 : daily.length <= BUCKET_MONTH_FROM ? 7 : 30;
  const points = [];
  for (let start = 0; start < daily.length; start += size) {
    const group = daily.slice(start, start + size);
    const first = group[0].day;
    const last = group[group.length - 1].day;
    const parts = {};
    for (const entry of group) for (const [key, value] of Object.entries(entry.parts)) parts[key] = (parts[key] ?? 0) + value;
    points.push({
      label: formatDay(first),
      title: size === 1 ? formatDay(first, { weekday: true }) : `${formatDay(first)} – ${formatDay(last)}`,
      parts,
      line: group.reduce((sum, entry) => sum + entry.line, 0),
    });
  }
  return { points, grain: size === 1 ? 'day' : size === 7 ? 'week' : 'month' };
}

/** The parts the columns stack, bottom first: each site that has an application in the range, in the site list's order, in its colour. */
function stackKeys(points) {
  const present = new Set(points.flatMap((point) => Object.entries(point.parts).filter(([, value]) => value > 0).map(([key]) => key)));
  const keys = sites().filter((site) => present.has(site.id)).map((site) => ({ key: site.id, label: site.name, color: `var(--site-${site.id})` }));
  if (present.has('all')) keys.push({ key: 'all', label: 'Applications', color: 'var(--accent)' });
  return keys;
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
  // The figures share one card, so each is a grouped cell.
  const cell = (options) => kpiCard({ ...options, grouped: true });
  return [
    cell({ label: 'Applications', icon: 'applications', hue: 'violet', value: number(kpis.applications.value), spark: kpis.applications.spark, sparkLabel: 'Applications per day', ...period(kpis.applications) }),
    cell({ label: 'Recruiter actions', icon: 'users', hue: 'blue', value: number(kpis.recruiterActions.value), spark: kpis.recruiterActions.spark, sparkLabel: 'Applications with a recruiter action, per day', ...period(kpis.recruiterActions) }),
    cell({
      label: 'Response rate',
      icon: 'reply',
      hue: 'cyan',
      value: percent(rate.value),
      help: rate.definition,
      caption: { text: `${number(rate.numerator)} of ${number(rate.denominator)} applications`, title: rate.definition },
    }),
    cell({ label: 'Shortlisted or further', icon: 'star', hue: 'green', value: number(kpis.shortlisted.value), spark: kpis.shortlisted.spark, sparkLabel: 'Shortlisted or further, per day', ...period(kpis.shortlisted) }),
    cell({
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
    cell({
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

// ---------------------------------------------------------------------------------------------------------------- Hero

/** "Good morning", "Good afternoon", or "Good evening", by the hour on this computer. */
function greeting(now = new Date()) {
  const hour = now.getHours();
  if (hour < 12) return 'Good morning';
  if (hour < 17) return 'Good afternoon';
  return 'Good evening';
}

/** The day in one sentence, its figures in bold: today's applications, what needs the owner, and the recruiter actions in the range. */
function daySentence(overview) {
  const made = (overview.today ?? []).reduce((sum, entry) => sum + entry.made, 0);
  const attention = overview.attention.length;
  const actions = overview.kpis.recruiterActions.value;
  const range = state.get('range');
  const when = range.preset === 'all' ? 'so far' : range.preset === 'custom' ? `from ${rangeLabel(range)}` : `in the ${rangeLabel(range).toLowerCase()}`;
  const strong = (text) => el('strong', { text });
  return [
    made === 0 ? 'No applications sent yet today. ' : ['You sent ', strong(plural(made, 'application')), ' today. '],
    attention === 0 ? 'Nothing needs you right now. ' : [strong(attention === 1 ? '1 thing' : `${number(attention)} things`), attention === 1 ? ' needs you. ' : ' need you. '],
    [strong(plural(actions, 'recruiter action')), ` ${when}.`],
  ];
}

/** A meter for one site: today's applications against its daily limit, a bar in the site's colour, the count over it. */
function quotaMeter(entry, { animate }) {
  const share = entry.cap > 0 ? Math.max(0, Math.min(1, entry.made / entry.cap)) : 0;
  const final = `${(share * 100).toFixed(2)}%`;
  const fill = el('span', { class: 'meter__fill', style: { width: animate ? '0%' : final, background: `var(--site-${entry.site})` } });
  if (animate) requestAnimationFrame(() => requestAnimationFrame(() => { fill.style.width = final; }));
  return el('li', { class: 'meter', dataset: { site: entry.site } }, [
    el('span', { class: 'meter__head' }, [
      el('span', { class: 'meter__name', text: siteName(entry.site) }),
      el('span', { class: 'meter__count num' }, [el('strong', { text: number(entry.made) }), ` / ${number(entry.cap)}`]),
    ]),
    el('span', { class: 'meter__track', 'aria-hidden': 'true' }, fill),
  ]);
}

/** The three tiles under the calendar: the current streak, the longest, and the best day, over the weeks shown. */
function streakTiles(calendar) {
  const { current, longest, best } = streaks(calendar.days, calendar.days.length > 0 ? calendar.days[calendar.days.length - 1].day : '');
  const tile = (label, value, note, title) =>
    el('li', { class: 'streak', title }, [el('span', { class: 'streak__label', text: label }), el('span', { class: 'streak__value num' }, value), el('span', { class: 'streak__note', text: note })]);
  const run = (count) => [el('strong', { text: number(count) }), ` ${count === 1 ? 'day' : 'days'}`];
  return el('ul', { class: 'streaks', 'aria-label': 'Streaks of days with at least one application' }, [
    tile('Current streak', run(current), current > 0 ? 'in a row' : 'none right now', 'Days in a row with at least one application, up to today; it stays alive until today ends.'),
    tile('Longest streak', run(longest), 'in these 26 weeks', 'The longest run of days in a row with at least one application, over the weeks shown.'),
    tile('Best day', best === null ? NO_VALUE : [el('strong', { text: number(best.count) }), best.count === 1 ? ' application' : ' applications'], best === null ? 'none yet' : formatDay(best.day, { weekday: true }), 'The day with the most applications, over the weeks shown.'),
  ]);
}

/**
 * The hero: at the left a greeting, the day in one sentence, a line for each site's run going now, and a meter per site for
 * today's live applications against its daily limit, India time, counted as a run counts them, whatever the range or site shown
 * (a company-site job the site took as an application when the tool pressed its button counts too); at the right the hunt
 * calendar with its streaks. The meters' tooltip and words are the ones the rings and the sentence before them gave. Returns the
 * section and the host the calendar draws into.
 */
function hero(overview, { animate }) {
  const today = Array.isArray(overview.today) ? overview.today : [];
  const words = today.map((entry) => `${siteName(entry.site)} ${number(entry.made)} of ${number(entry.cap)}`).join(', ');
  const marked = today.filter((entry) => entry.marked > 0).map((entry) => `${siteName(entry.site)} ${number(entry.marked)}`);
  const pressed = marked.length > 0 ? ` Of these, company-site jobs the site took as applications when the tool pressed its button: ${marked.join(', ')}.` : '';
  const title = `Live applications made today against each site's daily limit, India time, counted as a run counts them: a company-site job the site lists as applied once the tool pressed its button counts too.${pressed} Not limited by the date range or the site switch.`;
  const runs = (overview.runsInProgress ?? []).map((run) =>
    el('li', { class: `hero__run hero__run--${run.site}`, title: `Run ${run.runId}, last seen ${relativeTime(run.lastHeartbeat)}` }, [
      el('span', { class: 'pulse-dot' }),
      el('span', {}, [el('strong', { text: siteName(run.site) }), ` run going: ${plural(run.applied, 'application')} so far`]),
    ]),
  );
  const calendar = overview.calendar;
  const calendarHost = el('div', { class: 'hunt-host' });
  const section = el('section', { class: ['hero', calendar ? null : 'hero--single'], 'aria-labelledby': 'today-title' }, [
    el('div', { class: 'hero__main' }, [
      el('h2', { class: 'hero__greeting', id: 'today-title', text: greeting() }),
      el('p', { class: 'hero__summary' }, daySentence(overview)),
      runs.length > 0 ? el('ul', { class: 'hero__runs' }, runs) : null,
      today.length > 0
        ? el('ul', { class: 'meters', title, 'aria-label': `Today's applications against each site's daily limit: ${words}` }, today.map((entry) => quotaMeter(entry, { animate })))
        : null,
    ]),
    calendar ? el('div', { class: 'hero__side' }, [calendarHost, streakTiles(calendar)]) : null,
  ]);
  return { section, calendarHost };
}

/** Counts a figure up from 0 to what it says ("204", "2,288", "6.7%"), once, in COUNT_MS; a figure that is no number stays. */
function countUp(node) {
  const target = node.textContent ?? '';
  const match = /^([\d,]*\.?\d+)(.*)$/.exec(target);
  if (match === null) return;
  const value = Number(match[1].replace(/,/g, ''));
  const decimals = (match[1].split('.')[1] ?? '').length;
  const format = new Intl.NumberFormat(undefined, { minimumFractionDigits: decimals, maximumFractionDigits: decimals });
  const start = performance.now();
  const step = (time) => {
    if (!node.isConnected) return;
    const progress = Math.min(1, (time - start) / COUNT_MS);
    const eased = 1 - (1 - progress) ** 3;
    node.textContent = progress >= 1 ? target : format.format(value * eased) + match[2];
    if (progress < 1) requestAnimationFrame(step);
  };
  requestAnimationFrame(step);
}

// ---------------------------------------------------------------------------------------------------------------- Since you were last here

const SINCE_KEY = 'jobApplier.since';
/** The moment the dashboard was last open or left, in localStorage on its own (not among the saved choices, so leaving a tab rewrites nothing else). */
const SEEN_KEY = 'jobApplier.lastSeenAt';
/** The session's moment when sessionStorage cannot hold it: undefined until the first call. */
let sessionSince;
let watching = false;

/** The "Heard back" quick view's stages (the Applications page's QUICK_VIEWS), the keys its address reads. */
const HEARD_STAGES = ['viewed', 'shortlisted', 'interview', 'offer', 'rejected'];

function readSession() {
  try {
    return sessionStorage.getItem(SINCE_KEY);
  } catch {
    return sessionSince ?? null;
  }
}

function writeSession(value) {
  sessionSince = value;
  try {
    sessionStorage.setItem(SINCE_KEY, value);
  } catch {
    // Storage that is blocked: the module keeps the moment until the page is closed.
  }
}

/** The saved lastSeenAt read afresh (another tab may have moved it), or null when there is none or it is not an ISO time. */
function readSeen() {
  try {
    const value = localStorage.getItem(SEEN_KEY);
    return typeof value === 'string' && value.length <= 64 && !Number.isNaN(Date.parse(value)) ? value : null;
  } catch {
    return null;
  }
}

/** Saves the present time as lastSeenAt at once (a closing tab has no time for a timer). */
function writeSeen() {
  try {
    localStorage.setItem(SEEN_KEY, new Date().toISOString());
  } catch {
    // Storage that is blocked: nothing is remembered between visits.
  }
}

/**
 * The moment this browser tab counts "since you were last here" from, as an ISO time, or null when the owner had not been here
 * before. A tab keeps the moment it started with (in sessionStorage, 'none' when there was no earlier visit); its first call
 * takes the saved lastSeenAt as that moment and saves the present time as lastSeenAt, and the tab's leaving (it turns hidden,
 * or the page is hidden for good) saves the time again.
 */
export function sinceMoment() {
  let held = readSession() ?? sessionSince ?? null;
  if (held === null) {
    held = readSeen() ?? 'none';
    writeSession(held);
    writeSeen();
  }
  if (!watching) {
    watching = true;
    document.addEventListener('visibilitychange', () => {
      if (document.visibilityState === 'hidden') writeSeen();
    });
    window.addEventListener('pagehide', writeSeen);
  }
  return held === 'none' || Number.isNaN(Date.parse(held)) ? null : held;
}

const WEEKDAY = new Intl.DateTimeFormat(undefined, { weekday: 'long' });
const CLOCK = new Intl.DateTimeFormat(undefined, { hour: '2-digit', minute: '2-digit', hourCycle: 'h23' });

/** "Since Saturday 22:10", or "Since 22 Nov 22:10" when it is more than six days back. */
function sinceLabel(at) {
  const date = new Date(at);
  const far = daysBetween(dayKey(date), dayKey()) > 6;
  return `Since ${far ? formatDay(dayKey(date)) : WEEKDAY.format(date)} ${CLOCK.format(date)}`;
}

/** The strip: when, what changed (each count above zero, linking where it can), and Mark as seen. Null when nothing changed. */
function sinceStrip(since, { onSeen }) {
  const counts = [
    { count: since.recruiterActions, iconName: 'users', text: `${plural(since.recruiterActions, 'recruiter action')}`, href: hrefFor('/applications', { stage: HEARD_STAGES, range: 'all' }), title: 'Open the applications a site has said something about' },
    { count: since.applications, iconName: 'applications', text: `${plural(since.applications, 'application')} sent`, href: hrefFor('/applications', { range: 'custom', from: dayKey(new Date(since.at)), to: dayKey() }), title: 'Open the applications made since then' },
    { count: since.runs, iconName: 'runs', text: `${plural(since.runs, 'run')} finished`, href: hrefFor('/runs'), title: 'Open the runs' },
  ].filter((entry) => entry.count > 0);
  if (counts.length === 0) return null;
  return el('section', { class: 'since', 'aria-label': 'Since you were last here' }, [
    el('span', { class: 'since__when', text: sinceLabel(since.at) }),
    el(
      'ul',
      { class: 'since__list' },
      counts.map((entry) => el('li', {}, el('a', { class: 'since__link', href: entry.href, title: entry.title }, [icon(entry.iconName), el('span', { text: entry.text })]))),
    ),
    button({ text: 'Mark as seen', small: true, variant: 'ghost', className: 'since__seen', onClick: onSeen }),
  ]);
}

// ---------------------------------------------------------------------------------------------------------------- Needs attention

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

/**
 * Runs one button's save: every button of the item is disabled while it goes, the pressed one shows a turning icon, and a toast
 * says what was done before the page reloads quietly; a failed save leaves the item as it was, with its buttons usable again.
 * `saving` holds the ids of the applications whose save is running, so a reload that redraws the item meanwhile draws its buttons disabled.
 */
async function press(event, { save, done, onChanged, saving, id }) {
  const pressed = event.currentTarget;
  const group = pressed.closest('.attention__actions');
  if (pressed.disabled) return;
  const buttons = [...(group?.querySelectorAll('button') ?? [pressed])];
  const spinner = icon('sync', { className: 'icon--spin' });
  for (const node of buttons) node.disabled = true;
  pressed.setAttribute('aria-busy', 'true');
  pressed.prepend(spinner);
  if (id) saving.add(id);
  // Where the item sat among the open ones, to place the keyboard when the reload takes it away.
  const place = [...document.querySelectorAll('#attention .attention__item')].indexOf(pressed.closest('.attention__item'));
  try {
    await save();
  } catch (error) {
    if (id) saving.delete(id);
    toast.error(error.message);
    spinner.remove();
    pressed.removeAttribute('aria-busy');
    for (const node of buttons) node.disabled = false;
    // A disabled button loses focus: it goes back to the one pressed.
    pressed.focus();
    return;
  }
  if (id) saving.delete(id);
  toast.ok(done);
  try {
    await onChanged();
  } finally {
    // The reload normally replaces the item; if it did not (it failed quietly), the buttons are usable again.
    spinner.remove();
    pressed.removeAttribute('aria-busy');
    for (const node of buttons) node.disabled = false;
    // The pressed button went with the item and focus fell to the page: it goes to the next item's first button, else to the card's title.
    if (!pressed.isConnected && (document.activeElement === document.body || document.activeElement === null)) {
      const next = place < 0 ? null : document.querySelectorAll('#attention .attention__item')[place]?.querySelector('button:not(:disabled)');
      (next ?? document.querySelector('#attention-title'))?.focus({ preventScroll: true });
    }
  }
}

/** The buttons an item needs (spec 4.5), each named for what it does to which job. */
function attentionButtons(item, { onChanged, navigate, saving }) {
  const job = item.title;
  const busy = saving.has(item.applicationId);
  const saves = (text, label, patch, done) => {
    const node = button({
      text,
      small: true,
      label,
      disabled: busy,
      onClick: (event) => press(event, { save: () => saveAnnotation(item.applicationId, patch), done, onChanged, saving, id: item.applicationId }),
    });
    if (busy) node.setAttribute('aria-busy', 'true');
    return node;
  };
  switch (item.kind) {
    case 'unknown_outcome': {
      const site = item.site ? siteName(item.site) : 'the site';
      return [
        item.applicationId ? saves('Mark applied', `Mark applied: ${job}`, { stage: 'applied' }, `Marked ${job} as applied.`) : null,
        item.url ? externalLink(item.url, `Check on ${site}`, { class: 'btn btn--sm', 'aria-label': `Check on ${site}: ${job}, opens in a new tab` }) : null,
      ];
    }
    case 'follow_up': {
      if (!item.applicationId) return [];
      const later = addDays(dayKey(), 3);
      return [
        saves('Done', `Done: ${job}, clears the follow-up`, { followUpAt: null }, `Cleared the follow-up for ${job}.`),
        saves('In 3 days', `In 3 days: ${job}, moves the follow-up to ${formatDay(later)}`, { followUpAt: later }, `Moved the follow-up for ${job} to ${formatDay(later)}.`),
      ];
    }
    case 'question':
      return [button({ text: 'Add a rule', small: true, label: `Add a rule: ${job}`, onClick: () => navigate('/answers') })];
    case 'provider_cooling':
    case 'profile_refresh':
      return [button({ text: 'Open Health', small: true, label: `Open Health: ${job}`, onClick: () => navigate('/health') })];
    default:
      return [];
  }
}

function attentionLine(item, { onSync, onChanged, navigate, saving }) {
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
  const buttons = item.kind === 'sync_overdue' ? [button({ text: 'Sync now', small: true, onClick: onSync })] : attentionButtons(item, { onChanged, navigate, saving });
  const shown = buttons.filter((node) => node !== null);
  // The title (and its time at the right), the detail under it, then the buttons in a row under the detail: all in the one column.
  return el('li', { class: 'attention__item' }, [
    el('div', { class: 'attention__main' }, [
      el('div', { class: 'attention__head' }, [main, time]),
      el('span', { class: 'attention__detail', title: detail, text: detail }),
      shown.length > 0 ? el('div', { class: 'attention__actions' }, shown) : null,
    ]),
  ]);
}

function attentionBody(items, actions) {
  if (items.length === 0) {
    return el('div', { class: 'attention__none' }, [el('span', { class: 'attention__icon', dataset: { hue: 'green' } }, icon('check')), el('span', { text: 'Nothing needs your attention right now.' })]);
  }
  return el(
    'div',
    { class: 'attention' },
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

// ---------------------------------------------------------------------------------------------------------------- How far they got, and what gets replies

/** A labelled bar: the name (with an optional dot) at the left, its words at the right, and a track with the fill under them. The width is a share from 0 to 1. */
function barRow({ name, dot, value, share, color, title }) {
  const width = `${(Math.max(0, Math.min(1, share)) * 100).toFixed(2)}%`;
  return el('li', { class: 'bar-row', title }, [
    el('span', { class: 'bar-row__head' }, [
      el('span', { class: 'bar-row__name' }, [dot ? el('span', { class: 'bar-row__dot', 'aria-hidden': 'true', style: { background: dot } }) : null, el('span', { text: name })]),
      el('span', { class: 'bar-row__value num' }, value),
    ]),
    el('span', { class: 'bar-row__track', 'aria-hidden': 'true' }, el('span', { class: 'bar-row__fill', style: { width, background: color } })),
  ]);
}

/** The funnel as labelled bars: each step's name, its share of the step before, its count, and a bar against the first step. */
function funnelRows(funnel) {
  const first = funnel.length > 0 ? funnel[0].count : 0;
  return el(
    'ul',
    { class: 'bar-rows', 'aria-label': 'How far applications got, each step with its share of the step before' },
    funnel.map((step, index) => {
      const color = `var(--stage-${step.stage})`;
      const share = index === 0 ? null : step.rate === null ? NO_VALUE : `${percent(step.rate)} of the step before`;
      return barRow({
        name: stageLabel(step.stage),
        dot: color,
        color,
        share: first > 0 ? step.count / first : 0,
        title: index === 0 ? undefined : 'The share of the step before that went on to this one.',
        value: [share === null ? null : el('span', { class: 'bar-row__note', text: share }), el('strong', { text: number(step.count) })],
      });
    }),
  );
}

/** Where the applications stand now: one stacked bar of the stages with a legend of each name and count. */
function stagesBar(stages) {
  const shown = stages.filter((entry) => entry.count > 0);
  const total = shown.reduce((sum, entry) => sum + entry.count, 0);
  if (total === 0) return el('p', { class: 'bar-empty', text: 'No applications in this range.' });
  const words = shown.map((entry) => `${stageLabel(entry.stage)} ${number(entry.count)}`).join(', ');
  return el('div', { class: 'stand' }, [
    el(
      'div',
      { class: 'stand__bar', role: 'img', 'aria-label': `Where applications stand now: ${words}` },
      shown.map((entry) => el('span', { class: 'stand__part', style: { flexGrow: String(entry.count), background: `var(--stage-${entry.stage})` }, title: `${stageLabel(entry.stage)}: ${number(entry.count)}` })),
    ),
    el(
      'ul',
      { class: 'legend' },
      shown.map((entry) =>
        el('li', { class: 'legend__item' }, [el('span', { class: 'legend__swatch', style: { background: `var(--stage-${entry.stage})` } }), `${stageLabel(entry.stage)} `, el('strong', { class: 'num', text: number(entry.count) })]),
      ),
    ),
  ]);
}

function howFarBody(overview) {
  return el('div', { class: 'howfar' }, [
    funnelRows(overview.funnel),
    el('h3', { class: 'howfar__rule', text: 'Where they stand now' }),
    stagesBar(overview.stages),
  ]);
}

const BAND_NAMES = { '85-100': '85 and up', '70-84': '70 to 84', '50-69': '50 to 69', '0-49': 'Under 50' };

/** One bar per entry, its length the rate against the highest rate of the list, its words "{rate} of {applications}" or "none yet". */
function rateRows(entries, label) {
  const rate = (entry) => (entry.applications > 0 ? entry.replied / entry.applications : 0);
  const most = Math.max(0, ...entries.map(rate));
  return el(
    'ul',
    { class: 'bar-rows', 'aria-label': label },
    entries.map((entry) =>
      barRow({
        name: entry.name,
        color: entry.color,
        share: most > 0 ? rate(entry) / most : 0,
        title: entry.applications > 0 ? `${number(entry.replied)} replies to ${number(entry.applications)} applications` : undefined,
        value: entry.applications > 0 ? [el('strong', { text: rateText(rate(entry)) }), ` of ${number(entry.applications)}`] : el('span', { class: 'bar-row__note', text: 'none yet' }),
      }),
    ),
  );
}

function repliesBody(replies) {
  if (!replies) return el('div', { class: 'attention__none' }, el('span', { text: 'Reply rates are not available yet.' }));
  const sitesList = replies.bySite.map((entry) => ({ ...entry, name: siteName(entry.site), color: `var(--site-${entry.site})` }));
  const scores = replies.byScore.map((entry) => ({ ...entry, name: BAND_NAMES[entry.band] ?? entry.band, color: 'var(--accent)' }));
  if (replies.unscored && replies.unscored.applications > 0) scores.push({ ...replies.unscored, name: 'Not scored', color: 'var(--text-3)' });
  return el('div', { class: 'replies' }, [
    el('p', { class: 'replies__sentence', text: repliesSentence(replies) }),
    el('div', { class: 'replies__group' }, [el('h3', { class: 'replies__heading', text: 'By site' }), rateRows(sitesList, 'Reply rate by site')]),
    el('div', { class: 'replies__group' }, [el('h3', { class: 'replies__heading', text: 'By AI score' }), rateRows(scores, 'Reply rate by AI score')]),
  ]);
}

function skeletonView() {
  return el('div', { class: 'stack', 'aria-busy': 'true' }, [
    el('div', { class: 'hero hero--skeleton', 'aria-hidden': 'true' }, [
      el('div', { class: 'hero__main' }, [
        skeleton({ width: 280, height: 40 }),
        el('div', { style: { height: '12px' } }),
        skeleton({ width: '70%', height: 14 }),
        el('div', { class: 'meters' }, Array.from({ length: 3 }, () => skeleton({ height: 62 }))),
      ]),
      el('div', { class: 'hero__side' }, [skeleton({ height: 120 }), el('div', { class: 'streaks' }, Array.from({ length: 3 }, () => skeleton({ height: 64 })))]),
    ]),
    el('div', { class: 'overview-top' }, [el('div', { class: 'card card--flush' }, el('div', { class: 'kpi-grid' }, Array.from({ length: 6 }, () => kpiSkeleton({ grouped: true })))), skeletonCard({ height: 240, flush: true })]),
    el('div', { class: 'dash-grid' }, [skeletonCard({ height: CHART_HEIGHT }), skeletonCard({ height: 248 })]),
  ]);
}

export function mount(root, ctx) {
  // The overview's whole view is the date range and the site: an address that names them sets them, and the address always names the ones in use.
  const address = bindAddress(ctx, { range: true, site: true, read: () => ({}), write: () => ({}) });
  const loader = createLoader(ctx.signal);
  const charts = [];
  let loaded = false;
  // The figures count up, the meters fill, and the calendar's cells sweep in once, on the page's first load, and never with reduced motion.
  let animateNext = !calm();
  /** The ids of the applications whose attention save is running (a reload that lands meanwhile draws their buttons disabled). */
  const saving = new Set();

  function destroyCharts() {
    while (charts.length > 0) charts.pop().destroy();
  }

  /** Mark as seen: the tab's moment becomes now, and the strip goes (the keyboard's place moves to the greeting, which the strip leaves behind it). */
  function markSeen(strip) {
    writeSession(new Date().toISOString());
    const greeting = root.querySelector('#today-title');
    if (greeting) {
      greeting.setAttribute('tabindex', '-1');
      greeting.focus({ preventScroll: true });
    }
    strip.remove();
  }

  function render({ overview, total }) {
    destroyCharts();
    loaded = true;
    const animate = animateNext;
    animateNext = false;
    if (total === 0) {
      root.replaceChildren(el('div', { class: 'card' }, noApplicationsYet()));
      return;
    }
    const { points, grain } = chartPoints(overview.series);
    const keys = stackKeys(points);
    const range = rangeLabel(state.get('range'));
    const chartHost = el('div');
    const attention = card('Needs attention', {
      id: 'attention',
      icon: 'bell',
      hue: 'amber',
      className: 'attention-card',
      aside: overview.attention.length > 0 ? `${overview.attention.length} open` : null,
      body: attentionBody(overview.attention, { onSync: () => ctx.shell.sync.start(), onChanged: () => load({ quiet: true }), navigate: (path) => ctx.router.navigate(path), saving }),
      flush: true,
    });
    const toAttention = () => {
      attention.scrollIntoView({ behavior: calm() ? 'auto' : 'smooth', block: 'start' });
      attention.querySelector('#attention-title')?.focus({ preventScroll: true });
    };
    const kpis = buildKpis(overview, { onAttention: toAttention });
    const top = hero(overview, { animate });
    // An answer fetched before Mark as seen carries the old moment: it shows no strip.
    const strip = overview.since && Date.parse(overview.since.at) === Date.parse(sinceMoment() ?? '') ? sinceStrip(overview.since, { onSeen: () => markSeen(strip) }) : null;

    root.replaceChildren(
      el('div', { class: 'stack' }, [
        top.section,
        strip,
        el('section', { class: 'overview-top', 'aria-label': 'Key figures and what needs you' }, [
          card(range, { id: 'figures', icon: 'applications', hue: 'violet', className: 'figures-card', flush: true, body: el('div', { class: 'kpi-grid' }, kpis) }),
          attention,
        ]),
        el('div', { class: 'dash-grid' }, [
          card('Applications per day', {
            icon: 'trending',
            hue: 'violet',
            aside: [el('span', { text: `Per ${grain} · ${range}` }), legend([...keys.map((key) => ({ label: key.label, color: key.color })), { label: 'Recruiter actions', color: LINE_COLOUR }])],
            body: chartHost,
          }),
          card('How far they got', { icon: 'funnel', hue: 'cyan', aside: range, body: howFarBody(overview) }),
        ]),
        el('div', { class: 'dash-grid dash-grid--even' }, [
          card('What gets replies', { icon: 'reply', hue: 'cyan', aside: 'All time', body: repliesBody(overview.replies) }),
          card('Recent activity', { icon: 'clock', hue: 'blue', aside: `Latest ${overview.activity.length}`, flush: true, body: activityBody(overview.activity) }),
        ]),
      ]),
    );
    if (animate) for (const node of root.querySelectorAll('.kpi__value')) countUp(node);

    const chart = createStackedChart(chartHost, { height: CHART_HEIGHT });
    chart.update({ points, keys, lineName: 'Recruiter actions', lineColor: LINE_COLOUR, summary: `Applications per ${grain} by site, with recruiter actions, ${range}` });
    charts.push(chart);
    if (overview.calendar) {
      const calendar = createCalendar(top.calendarHost, { onDay: (day) => ctx.router.navigate('/applications', { query: { range: 'custom', from: day, to: day } }) });
      const days = overview.calendar.days;
      calendar.update({ from: overview.calendar.from, days, today: days.length > 0 ? days[days.length - 1].day : '', animate });
      charts.push(calendar);
    }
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
        const since = sinceMoment();
        const overview = await api.get('/api/overview', { ...rangeParams(), ...siteParams(), ...(since === null ? {} : { since }) }, { signal });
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
