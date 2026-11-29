// The answers page: every question the tool has met, grouped by its wording, with the answers given, who gave them, how sure the AI
// was, and a rule the owner can paste into the profile so the tool answers it by itself next time. A question that stopped an
// application, or whose every answer was flagged as wrong, needs a rule and is shown first.

import { api, createLoader } from '../api.js';
import { bindAddress } from '../address.js';
import { barList } from '../components/bar-list.js';
import { chip, siteChip, sourceChip } from '../components/chip.js';
import { button, selectControl } from '../components/controls.js';
import { emptyState, errorCard, runCommands } from '../components/empty.js';
import { createPanelLink } from '../components/panel-link.js';
import { skeletonCard } from '../components/skeleton.js';
import { toast } from '../components/toast.js';
import { el, icon, keepFocus } from '../dom.js';
import { exactTime, humanize, parseTime, percent, plural, relativeTime } from '../format.js';

const SOURCES = ['ai', 'note', 'rule', 'cache', 'human', 'guess'];
const TYPE_LABELS = { single: 'Single choice', multi: 'Multiple choice', select: 'Dropdown', text: 'Text', number: 'Number', date: 'Date' };
const SHOWN_ANSWERS = 6;
const SHOWN_APPLICATIONS = 6;
const SHOWN_OPTIONS = 6;
const COPIED_MS = 2000;
const MIDDLE_DOT = ' \xb7 ';

export const FILTERS = [
  { key: 'all', label: 'All', test: () => true },
  { key: 'needs', label: 'Needs a rule', test: (group) => group.needsRule },
  { key: 'ai', label: 'Answered by AI', test: (group) => group.sources.ai > 0 },
  { key: 'rules', label: 'Answered by rules', test: (group) => group.sources.rule > 0 },
  { key: 'you', label: 'Answered by you', test: (group) => group.sources.human > 0 },
  { key: 'guessed', label: 'Guessed', test: (group) => (group.sources.guess ?? 0) > 0 },
  { key: 'flagged', label: 'Flagged', test: (group) => group.flaggedWrong > 0 },
];

const asked = (group) => {
  const time = parseTime(group.lastAskedAt);
  return Number.isNaN(time) ? Number.NEGATIVE_INFINITY : time;
};

export const SORTS = {
  newest: { label: 'Newest asked', compare: (a, b) => asked(b) - asked(a) || b.timesAsked - a.timesAsked || a.text.localeCompare(b.text) },
  times: { label: 'Most asked', compare: (a, b) => b.timesAsked - a.timesAsked || asked(b) - asked(a) || a.text.localeCompare(b.text) },
  flagged: { label: 'Flagged first', compare: (a, b) => b.flaggedWrong - a.flaggedWrong || asked(b) - asked(a) || a.text.localeCompare(b.text) },
};

/**
 * The rule to show for a group, as the text that is copied: the API's own two lines, or, when it gave none because the answer
 * cannot be pasted as it is, the match line with the answer line left empty for the owner. Null when there is no wording to match.
 */
export function ruleOf(group) {
  if (group.suggestedRule) return { text: group.suggestedRule, complete: true };
  if (group.suggestedMatch) return { text: "- match: '" + group.suggestedMatch + "'\n  answer: ", complete: false };
  return null;
}

function selectText(node) {
  const range = document.createRange();
  range.selectNodeContents(node);
  const selection = window.getSelection();
  selection.removeAllRanges();
  selection.addRange(range);
}

/** Copies text to the clipboard, or, when the browser will not allow it, selects it where it is shown. Resolves whether it was copied. */
async function copyText(text, shownIn) {
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch {
    selectText(shownIn);
    return false;
  }
}

const muted = (text, attrs = {}) => el('span', { class: 'muted', ...attrs, text });

// ---------------------------------------------------------------------------------------------------------------- one group

function whyItNeedsARule(group) {
  const reasons = [];
  if (group.blocked > 0) reasons.push('The tool stopped at this question in ' + plural(group.blocked, 'application') + ' and nothing has answered it since.');
  if ((group.sources.guess ?? 0) > 0) reasons.push('Nothing could answer this question, so the tool guessed ' + plural(group.sources.guess, 'time') + '.');
  if (group.flaggedWrong > 0 && group.answers.length > 0 && group.answers.every((answer) => answer.flagged > 0)) reasons.push('Every answer given was flagged as wrong, so none can be reused.');
  return reasons.join(' ') || 'No answer can be reused for this question yet.';
}

function heading(group) {
  const parts = ['asked ' + plural(group.timesAsked, 'time') + ' across ' + plural(group.applicationCount, 'application')];
  if (group.blocked > 0) parts.push('stopped ' + plural(group.blocked, 'application'));
  if ((group.sources.guess ?? 0) > 0) parts.push('guessed ' + plural(group.sources.guess, 'time'));
  if (group.lastAskedAt) parts.push('last asked ' + relativeTime(group.lastAskedAt));
  const options = group.options ?? [];
  const optionText = options.length === 0 ? null : 'Options: ' + options.slice(0, SHOWN_OPTIONS).join(', ') + (options.length > SHOWN_OPTIONS ? ' and ' + (options.length - SHOWN_OPTIONS) + ' more' : '');
  return el('div', { class: 'answer__heading' }, [
    el('h3', { class: 'card__title', text: group.text }),
    el('p', { class: 'answer__caption', title: group.lastAskedAt ? 'Last asked ' + exactTime(group.lastAskedAt) : undefined, text: parts.join(MIDDLE_DOT) }),
    optionText ? el('p', { class: 'answer__caption', title: options.join(', '), text: optionText }) : null,
  ]);
}

function distribution(group, { expandedAnswers, rerender }) {
  if (group.answers.length === 0) return muted('No answer has been given yet.');
  const open = expandedAnswers.has(group.key);
  const total = group.answers.reduce((sum, answer) => sum + answer.count, 0);
  const most = Math.max(...group.answers.map((answer) => answer.count));
  const shown = open ? group.answers : group.answers.slice(0, SHOWN_ANSWERS);
  const items = shown.map((answer) => ({
    label: answer.label === '' ? muted('(empty answer)') : answer.label,
    title: (answer.label === '' ? 'An empty answer' : answer.label) + ': ' + answer.count + ' of ' + total,
    fraction: answer.count / most,
    display: String(answer.count),
    note: answer.flagged > 0 ? el('span', { class: 'text-danger', text: answer.flagged + ' flagged' }) : undefined,
  }));
  const more = group.answers.length - SHOWN_ANSWERS;
  const toggle =
    more > 0
      ? el(
          'button',
          {
            type: 'button',
            class: 'link-btn answer__more',
            'aria-expanded': String(open),
            on: {
              click: () => {
                if (open) expandedAnswers.delete(group.key);
                else expandedAnswers.add(group.key);
                rerender();
              },
            },
          },
          open ? 'Show fewer answers' : 'Show ' + more + ' more ' + (more === 1 ? 'answer' : 'answers'),
        )
      : null;
  return [barList({ items, label: 'Answers given to: ' + group.text }), toggle];
}

function sourcesBlock(group) {
  const present = SOURCES.filter((source) => group.sources[source] > 0);
  const chips = present.length > 0 ? el('div', { class: 'chips' }, present.map((source) => sourceChip(source, { count: group.sources[source] }))) : muted('Not answered yet.');
  const confidence =
    group.avgConfidence === null
      ? el('span', { class: 'muted', title: 'Rule, cache and human answers carry no confidence score.', text: 'Confidence: not scored' })
      : el('span', { title: 'How sure the AI was, on average', text: 'Average confidence ' + percent(group.avgConfidence) });
  const flagged =
    group.flaggedWrong > 0
      ? chip(group.flaggedWrong + ' flagged', { tone: 'danger', iconName: 'warning', title: plural(group.flaggedWrong, 'answer') + ' flagged as wrong. The tool will not reuse them.' })
      : null;
  return [chips, el('p', { class: 'answer__facts' }, [confidence, flagged])];
}

function ruleBlock(group) {
  const rule = ruleOf(group);
  if (rule === null) return muted('No rule can be suggested: the question has no wording to match on.');
  const code = el('pre', { class: 'rule__code', text: rule.text });
  const copy = el('button', { type: 'button', class: 'btn btn--sm rule__copy', 'aria-label': 'Copy the suggested rule for: ' + group.text, title: 'Copy the rule' }, [icon('copy'), el('span', { text: 'Copy' })]);
  const label = copy.querySelector('span');
  let timer = 0;
  copy.addEventListener('click', async () => {
    const copied = await copyText(rule.text, code);
    window.clearTimeout(timer);
    if (copied) {
      label.textContent = 'Copied';
      timer = window.setTimeout(() => {
        label.textContent = 'Copy';
      }, COPIED_MS);
      toast.ok('Copied. Paste it under defaultAnswers in profile/profile.yaml.');
    } else {
      toast.info('Could not copy automatically. The rule is selected: press Ctrl+C to copy it.');
    }
  });
  return [
    el('div', { class: 'rule' }, [code, copy]),
    rule.complete ? null : el('p', { class: 'hint', text: 'Write the answer yourself, then paste.' }),
    el('p', { class: 'hint' }, ['Paste under ', el('code', { text: 'defaultAnswers' }), ' in ', el('code', { text: 'profile/profile.yaml' })]),
  ];
}

function applicationsBlock(group, { expandedApps, rerender, openApplication }) {
  const list = group.applications;
  if (list.length === 0) return null;
  const open = expandedApps.has(group.key);
  const shown = open ? list : list.slice(0, SHOWN_APPLICATIONS);
  const chips = shown.map((entry) => {
    const text = entry.company ? entry.title + MIDDLE_DOT + entry.company : entry.title;
    return el('button', { type: 'button', class: 'chip chip--action', title: text + '. Open the application.', on: { click: () => openApplication(entry.id) } }, el('span', { text }));
  });
  const more = list.length - SHOWN_APPLICATIONS;
  const toggle =
    more > 0
      ? el(
          'button',
          {
            type: 'button',
            class: 'link-btn',
            'aria-expanded': String(open),
            on: {
              click: () => {
                if (open) expandedApps.delete(group.key);
                else expandedApps.add(group.key);
                rerender();
              },
            },
          },
          open ? 'Show fewer' : '+' + more + ' more',
        )
      : null;
  const unlisted = group.applicationCount - list.length;
  return el('div', { class: 'answer__apps' }, [
    el('h4', { class: 'section__title', text: 'Applications' }),
    el('div', { class: 'chips' }, [chips, toggle]),
    unlisted > 0 ? el('p', { class: 'hint', text: 'and ' + unlisted + ' more are not listed here.' }) : null,
  ]);
}

function groupCard(group, deps) {
  const needs = group.needsRule;
  const aside = [
    ...(group.sites ?? []).map((site) => siteChip(site)),
    chip(TYPE_LABELS[group.type] ?? humanize(group.type), { className: 'chip--plain', title: 'Question type' }),
    needs ? chip('Needs a rule', { tone: 'warn', iconName: 'warning', title: whyItNeedsARule(group) }) : null,
  ];
  // The Answers page's own hue, so the bars of the answers given are in it.
  return el('article', { class: ['card', 'answer', needs && 'answer--needs'], 'aria-label': group.text, dataset: { key: group.key, hue: 'lime' } }, [
    el('header', { class: 'card__header' }, [heading(group), el('div', { class: 'card__aside' }, aside)]),
    el('div', { class: 'card__body answer__body' }, [
      el('section', { class: 'answer__col' }, [el('h4', { class: 'section__title', text: 'Answers given' }), distribution(group, deps)]),
      el('section', { class: 'answer__col' }, [
        el('h4', { class: 'section__title', text: 'Answered by' }),
        sourcesBlock(group),
        el('h4', { class: 'section__title answer__rule-title', text: 'Suggested rule' }),
        ruleBlock(group),
      ]),
      applicationsBlock(group, deps),
    ]),
  ]);
}

// ---------------------------------------------------------------------------------------------------------------- the page

export function mount(root, ctx) {
  const { signal } = ctx;
  const loader = createLoader(signal);
  let groups = [];
  let loaded = false;
  let renderedKey = null;
  const expandedAnswers = new Set();
  const expandedApps = new Set();

  const address = bindAddress(ctx, {
    read: (query) => ({
      filter: FILTERS.some((spec) => spec.key === query.get('filter')) ? query.get('filter') : 'all',
      sort: Object.hasOwn(SORTS, query.get('sort') ?? '') ? query.get('sort') : 'newest',
      open: query.get('open') || null,
    }),
    write: (view) => ({ filter: view.filter === 'all' ? undefined : view.filter, sort: view.sort === 'newest' ? undefined : view.sort, open: view.open ?? undefined }),
    onView: (view, source) => {
      if (loaded && renderedKey !== view.filter + '|' + view.sort) render();
      panel.sync(view.open, source);
    },
  });
  // A flag set in the panel changes what needs a rule, so the page is read again when the panel closes.
  const panel = createPanelLink(ctx, address, { onClosed: () => load({ quiet: true }) });

  const filterButtons = new Map();
  const filterRow = el(
    'div',
    { class: 'segmented segmented--wrap', role: 'group', 'aria-label': 'Show questions' },
    FILTERS.map((spec) => {
      const count = el('span', { class: 'segmented__count', text: '0' });
      const control = el('button', { type: 'button', class: 'segmented__btn', 'aria-pressed': 'false', on: { click: () => address.set({ filter: spec.key }) } }, [el('span', { text: spec.label }), count]);
      filterButtons.set(spec.key, { control, count });
      return control;
    }),
  );
  const sortControl = selectControl({
    options: Object.entries(SORTS).map(([value, spec]) => ({ value, label: spec.label })),
    value: address.view.sort,
    label: 'Sort the questions',
    small: true,
    onChange: (value) => address.set({ sort: value }),
  });
  const summary = el('span', { class: 'page-note', 'aria-live': 'polite' });
  const listHost = el('div', { class: 'answers' });
  root.replaceChildren(
    el('div', { class: 'page-head' }, [el('p', { class: 'page-note', text: 'Every question the tool has met, grouped by its wording. Answers are shared by all sites. The date range does not apply here.' }), summary]),
    el('div', { class: 'toolbar' }, [filterRow, el('div', { class: 'toolbar__actions' }, [el('span', { class: 'page-note', text: 'Sort' }), sortControl])]),
    listHost,
  );

  const deps = { expandedAnswers, expandedApps, rerender: () => render(), openApplication: (id) => panel.open(id) };
  const sectionHeading = (title, count) => el('h2', { class: 'section-heading' }, [el('span', { text: title }), el('span', { class: 'badge', text: String(count) })]);

  function sections(visible) {
    if (groups.length === 0) {
      return [el('div', { class: 'card' }, emptyState({ icon: 'answers', title: 'No questions yet', text: ['Questions that come up while applying are collected here. Run ', ...runCommands({ site: 'all' }), ' from the project folder.'] }))];
    }
    if (visible.length === 0) {
      const showAll = button({ text: 'Show all questions', variant: 'primary', onClick: () => address.set({ filter: 'all' }) });
      return [el('div', { class: 'card' }, emptyState({ icon: 'filter', title: 'No questions match this filter', text: 'Try another filter, or show every question.', actions: [showAll] }))];
    }
    const needs = visible.filter((group) => group.needsRule);
    const rest = visible.filter((group) => !group.needsRule);
    const out = [];
    if (needs.length > 0) out.push(sectionHeading('Needs a rule', needs.length), ...needs.map((group) => groupCard(group, deps)));
    if (rest.length > 0) out.push(sectionHeading(needs.length > 0 ? 'Other questions' : 'Questions', rest.length), ...rest.map((group) => groupCard(group, deps)));
    return out;
  }

  function render() {
    const { filter, sort } = address.view;
    renderedKey = filter + '|' + sort;
    for (const spec of FILTERS) {
      const entry = filterButtons.get(spec.key);
      entry.control.setAttribute('aria-pressed', String(spec.key === filter));
      entry.count.textContent = String(groups.filter(spec.test).length);
    }
    sortControl.querySelector('select').value = sort;
    const visible = groups.filter(FILTERS.find((spec) => spec.key === filter).test).sort(SORTS[sort].compare);
    summary.textContent = visible.length === groups.length ? plural(groups.length, 'question') : visible.length + ' of ' + plural(groups.length, 'question');
    keepFocus(listHost, () => listHost.replaceChildren(...sections(visible)));
  }

  const skeletonView = () => el('div', { class: 'answers', 'aria-busy': 'true' }, [skeletonCard({ height: 150, titleWidth: 320 }), skeletonCard({ height: 150, titleWidth: 260 }), skeletonCard({ height: 150, titleWidth: 300 })]);

  async function load({ quiet = false } = {}) {
    // The panel closing as the page is left asks for a reading too; there is nobody to show it to.
    if (signal.aborted) return;
    if (!quiet || !loaded) listHost.replaceChildren(skeletonView());
    try {
      const result = await loader.run((s) => api.get('/api/answers', undefined, { signal: s }));
      if (result === null) return;
      groups = result.value;
      loaded = true;
      render();
      panel.sync(address.view.open, 'initial');
    } catch (error) {
      if (quiet && loaded) return;
      loaded = false;
      summary.textContent = '';
      listHost.replaceChildren(errorCard({ title: 'Could not load the answers', message: error.message, onRetry: () => load() }));
    }
  }

  ctx.onDataChanged(() => load({ quiet: true }));
  void load();

  return {
    update(route) {
      address.sync(route);
    },
    unmount() {
      panel.close();
    },
  };
}
