// The posts page: every LinkedIn post `npm run posts` read for the search lines (LINKEDIN_POST_SEARCHES), newest first, with the AI's
// verdict on it (a job post or not), the score of its best opening, where that opening is, the addresses and links the post
// gave, and where each address stands in the emailing. The Job posts view is the default; the others keep every post, so a post
// the AI called not a job, or could not score, can still be read. A post opens in the detail panel (`#/posts/<id>`) with its text,
// its author, each opening, its addresses with a Copy button, and its links. The date range limits the posts by when they were read.
//
// A post's text, author, addresses, and links are third parties' words: every one goes in as text, and an address from the
// server becomes a link only when it is https, so a `javascript:` value is shown and never run.

import { api, createLoader, isAbort, queryOf } from '../api.js';
import { bindAddress, rangePhrase, rangeQuery } from '../address.js';
import { copyAction, exportAction, readEveryRow, tableBatchBar } from '../components/batch-actions.js';
import { chip, scoreChip, siteChip } from '../components/chip.js';
import { button, iconButton, selectControl } from '../components/controls.js';
import { emptyState, errorCard } from '../components/empty.js';
import { aiScorePicks, appliedBar, scoreFilterChip } from '../components/filters.js';
import { openPanel } from '../components/panel.js';
import { skeleton, skeletonLines } from '../components/skeleton.js';
import { DataTable } from '../components/table.js';
import { toast } from '../components/toast.js';
import { el, externalLink, icon, isHttps, keepFocus } from '../dom.js';
import { exactTime, NO_VALUE, number, plural, relativeTime } from '../format.js';
import { hrefFor } from '../router.js';
import { cleanScoreFilter, scoreBounds, scoreFilterWords } from '../score-filter.js';
import { rangeLabel, rangeParams, state } from '../state.js';

const VIEWS = ['jobs', 'all', 'fit', 'address', 'comment', 'emailed', 'not_job'];
const DEFAULT_VIEW = 'jobs';
const SORT_KEYS = ['readAt', 'score'];
const DEFAULT_SORT = 'readAt';
const DEFAULT_DIR = { readAt: 'desc', score: 'desc' };
const PAGE_SIZES = [25, 50, 100];
const DEFAULT_PAGE_SIZE = 50;
const SEARCH_DEBOUNCE_MS = 250;
const SKELETON_ROWS = 10;
/** The addresses a row's Emails cell names before it says "and N more". */
const SHOWN_STATES = 2;

/** LINKEDIN_POST_MIN_SCORE as the last list said it, for the detail panel's score chips. */
let postsMinScore = null;
/** LINKEDIN_POST_COMMENTS as the last list said it, for the Not commented chip's title. */
let postsCommentsOn = null;

const muted = (text, attrs = {}) => el('span', { class: 'muted', ...attrs, text });
const plainClick = (event) => event.button === 0 && !event.ctrlKey && !event.metaKey && !event.shiftKey && !event.altKey;

/** The address of a post's own page on this dashboard. */
const postHref = (id) => hrefFor(['posts', id]);

/** Where an address stands in the emailing: the word, the chip's tone, and what it means. */
const EMAIL_STATES = {
  waiting: { label: 'Waiting', tone: 'neutral', title: 'The opening fits, but its address was not handed to the Emails page, as after a dry run.' },
  queued: { label: 'Ready', tone: 'info', title: 'On the Emails page, no email written yet.' },
  not_listed: { label: 'Not emailed', tone: 'neutral', title: 'The run handed this address over, but the Emails page leaves it out: it is a no-reply or support address.' },
  draft: { label: 'Ready', tone: 'info', title: 'An email is written and waits on the Emails page.' },
  skipped: { label: 'Skipped', tone: 'neutral', title: 'The Emails page skipped this address.' },
  sending: { label: 'Sending', tone: 'info', title: 'The email is being sent now.' },
  sent: { label: 'Sent', tone: 'ok', title: 'Emailed: each address gets one email, ever.' },
  failed: { label: 'Failed', tone: 'danger', title: 'The email could not be sent; the Emails page tries it again.' },
  rejected: { label: 'Address refused', tone: 'danger', title: 'Gmail refused this address for good, so it is never emailed.' },
  unknown: { label: 'Unknown', tone: 'warn', title: 'Its email may have gone out, so it is never sent again.' },
  removed: { label: 'Removed', tone: 'neutral', title: 'Removed on the Emails page: no email is written or sent to it.' },
};
const emailStateChip = (value) => (value !== null && Object.hasOwn(EMAIL_STATES, value) ? chip(EMAIL_STATES[value].label, { tone: EMAIL_STATES[value].tone, title: EMAIL_STATES[value].title }) : null);

const WORK_MODES = { remote: 'Remote', hybrid: 'Hybrid', onsite: 'On-site', unknown: null };
const APPLY_WORDS = { email: 'By email', link: 'By a link', comment: 'In a comment on the post', message: 'By a message to the author', unknown: 'Not said' };

/**
 * The Unscored chip's tone: a post too short to be a job post is not a fault, so it is not in the warning tone; one the AI could
 * not score is. The short reason is the words the run writes (`fewer than N words`).
 */
const unscoredTone = (why) => (/^fewer than \d+ words$/.test(why || '') ? 'neutral' : 'warn');

/** Why an opening that does not fit does not, in words. */
const whyWords = (best) => {
  switch (best.why) {
    case 'score':
      return 'The score is under LINKEDIN_POST_MIN_SCORE' + (Number.isInteger(postsMinScore) ? ' (' + postsMinScore + ')' : '');
    case 'elsewhere':
      return 'Its place is not one you search';
    case 'limit':
      return best.limit ? 'A limit: ' + best.limit : 'The post limits who may apply';
    default:
      return 'Does not fit';
  }
};

/** The opening's place and work mode as one line; a work mode the place already says ("Remote") is not said twice. */
function placeText(opening) {
  const mode = WORK_MODES[opening.workMode] ?? null;
  const said = mode !== null && typeof opening.location === 'string' && opening.location.toLowerCase().includes(mode.toLowerCase());
  return [opening.location, said ? null : mode].filter(Boolean).join(' · ');
}

async function copyValue(value) {
  try {
    await navigator.clipboard.writeText(value);
    toast.ok('Copied to the clipboard.');
  } catch {
    toast({ tone: 'danger', title: 'Could not copy', message: 'Select the text and copy it yourself.' });
  }
}

/** A link that opens an https address in a new tab; any other value is shown as plain text, never as a link. */
const safeLink = (value, text, attrs = {}) => (isHttps(value) ? externalLink(value, text, attrs) : el('span', { class: attrs.class, title: value }, text));

// ---------------------------------------------------------------------------------------------------------------- cells

function timeCell(row) {
  const when = relativeTime(row.readAt);
  // LinkedIn's own age ("2h") is what the post says; the time is when the run read it.
  const posted = row.postedAt ? exactTime(row.postedAt) : '';
  const title = (posted ? 'Posted about ' + posted + '. ' : '') + 'Read ' + exactTime(row.readAt) + (row.age ? '. LinkedIn said: ' + row.age : '');
  // The time worked out from LinkedIn's age when the post was read; the age itself when that could not be worked out.
  return el('span', { class: 'cell__text', title, text: row.postedAt ? relativeTime(row.postedAt) : row.age || when });
}

function authorCell(row) {
  const name = row.author.name || 'Unknown author';
  const title = [name, row.author.headline].filter(Boolean).join(' · ');
  return el('div', { class: 'job__text' }, [
    el('span', { class: 'cell__text', title, text: name }),
    row.author.headline ? el('span', { class: 'job__company', title: row.author.headline, text: row.author.headline }) : null,
  ]);
}

/** What a posts run did about a comment a post asks for: the result in words, the chip's tone, and what it means. */
const COMMENT_RESULTS = {
  commented: { label: 'Commented', tone: 'ok', words: 'Commented: the comment was seen under the post' },
  unverified: { label: 'Not verified', tone: 'warn', words: 'Sent, but not seen under the post' },
  not_found: { label: 'Not found', tone: 'danger', words: 'Not made: the post was not found on the page' },
  no_box: { label: 'No box', tone: 'danger', words: 'Not made: no comment box or submit button showed' },
  failed: { label: 'Failed', tone: 'danger', words: 'Failed: the comment did not go' },
};

/** The chip that says how the comment a post asks for stands; a post with no comment line reads Not commented. */
function commentChip(row) {
  const made = row.comment !== null && Object.hasOwn(COMMENT_RESULTS, row.comment.result) ? COMMENT_RESULTS[row.comment.result] : null;
  if (made !== null) return chip(made.label, { tone: made.tone, title: row.comment.detail || made.words });
  const why = row.dryRun
    ? 'A dry run read this post, so nothing was commented.'
    : postsCommentsOn === false
      ? 'Comments are off (LINKEDIN_POST_COMMENTS), so nothing was commented.'
      : 'No comment has been made on this post yet.';
  return chip('Not commented', { title: why });
}

/** Under the Job post chip: the words the post asks people to write in a comment, and where that stands. */
const asksLines = (row) =>
  row.asks === null ? [] : [el('span', { class: 'job__company', title: 'The post asks for the comment: ' + row.asks, text: 'asks "' + row.asks + '"' }), el('span', {}, commentChip(row))];

function jobChip(row) {
  if (row.job === 'job') {
    const several = row.openings > 1;
    const title = row.best?.summary || 'The AI called this a job post.';
    return el('div', { class: 'job__text' }, [
      chip('Job post', { tone: 'accent', title }),
      several ? el('span', { class: 'job__company', text: row.openings + ' openings', title: 'The post lists ' + row.openings + ' openings; the score is the best one\'s.' }) : null,
      ...asksLines(row),
    ]);
  }
  if (row.job === 'not_job') return chip('Not a job', { title: 'The AI read the post and it is not a job post.' });
  return chip('Unscored', { tone: unscoredTone(row.unscoredWhy), title: row.unscoredWhy ? 'Not scored: ' + row.unscoredWhy : 'The AI did not score this post.' });
}

/** The best opening's place, or why it does not fit when that is the place or a limit. */
function whereCell(row) {
  const best = row.best;
  if (best === null) return muted(NO_VALUE);
  const place = placeText(best);
  const why = !best.fits && (best.why === 'elsewhere' || best.why === 'limit') ? (best.why === 'elsewhere' ? 'elsewhere' : best.limit || 'limit') : null;
  if (!place && !why) return muted(NO_VALUE);
  return el('div', { class: 'job__text' }, [
    place ? el('span', { class: 'cell__text', title: place, text: place }) : null,
    why ? el('span', { class: 'job__company', title: whyWords(best), text: why }) : null,
  ]);
}

function emailsCell(row) {
  if (row.emails.length === 0) return muted('0');
  // One chip for each word: Ready covers an address with an email written and one with none yet.
  const kinds = [];
  const said = new Set();
  for (const { state: value } of row.emails) {
    if (value === null) continue;
    const label = Object.hasOwn(EMAIL_STATES, value) ? EMAIL_STATES[value].label : value;
    if (!said.has(label)) {
      said.add(label);
      kinds.push(value);
    }
  }
  const stateWords = (value) => (value === null ? 'not handed over' : Object.hasOwn(EMAIL_STATES, value) ? EMAIL_STATES[value].label : 'in a state this page does not know');
  const title = row.emails.map((email) => email.address + ': ' + stateWords(email.state)).join('\n');
  return el('span', { class: 'cell', title }, [
    el('span', { class: 'num', text: number(row.emails.length) }),
    ...kinds.slice(0, SHOWN_STATES).map(emailStateChip),
    kinds.length > SHOWN_STATES ? muted('+' + (kinds.length - SHOWN_STATES)) : null,
  ]);
}

function openCell(row) {
  if (!isHttps(row.url)) return muted(NO_VALUE, { title: 'No address of the post was kept.' });
  return externalLink(row.url, [icon('external'), el('span', { text: 'Find' })], { class: 'btn btn--sm', title: 'Search LinkedIn for the post in a new tab (LinkedIn gives no link to the post itself)', 'aria-label': 'Find the post by ' + (row.author.name || 'this author') + ' on LinkedIn (searches LinkedIn in a new tab)' });
}

// ---------------------------------------------------------------------------------------------------------------- the detail panel

/** One piece of the detail: a small heading and its content. */
const section = (title, ...content) => el('section', { class: 'section' }, [el('h3', { class: 'section__title', text: title }), ...content]);

const list = (items) => el('ul', { class: 'post-list' }, items.map((item) => el('li', { text: item })));

function openingBlock(detail, opening, index) {
  const heading = [opening.role || 'Opening ' + (index + 1), opening.company ? 'at ' + opening.company : null].filter(Boolean).join(' ');
  const place = placeText(opening);
  const fitChip = opening.fits ? chip('Fits', { tone: 'ok' }) : chip('Does not fit', { tone: 'neutral', title: whyWords(opening) });
  return el('div', { class: 'post-opening' }, [
    el('div', { class: 'post-opening__head' }, [
      el('strong', { class: 'post-opening__title', title: heading, text: heading }),
      scoreChip({ score: opening.score, summary: opening.summary, at: detail.readAt, stale: detail.best?.stale === true }, postsMinScore),
      fitChip,
    ]),
    // A fitting opening that names no address is a fact, not a fault: the run keeps it, and nothing is emailed.
    opening.fits
      ? opening.email
        ? null
        : el('p', { class: 'post-opening__why', text: 'Fits; the post gives no address, so nothing is emailed: apply by its link, a comment, or a message.' })
      : el('p', { class: 'post-opening__why', text: whyWords(opening) }),
    el('dl', { class: 'facts' }, [
      place ? fact('Where', place) : null,
      opening.limit ? fact('Limit', opening.limit) : null,
      fact('Apply', APPLY_WORDS[opening.applyHow] ?? APPLY_WORDS.unknown),
      opening.email ? fact('Address', addressLine(detail, opening.email)) : null,
      opening.link ? fact('Link', safeLink(opening.link, opening.link, { class: 'post-link', title: opening.link })) : null,
    ].filter(Boolean)),
    opening.summary ? el('p', { class: 'post-opening__summary', text: opening.summary }) : null,
    opening.met.length > 0 ? el('div', {}, [el('span', { class: 'muted', text: 'Met' }), list(opening.met)]) : null,
    opening.gaps.length > 0 ? el('div', {}, [el('span', { class: 'muted', text: 'Gaps' }), list(opening.gaps)]) : null,
  ]);
}

/** The Comment section: what the post asks, what the run did about it and when, the words written, and why when it did not go. */
function commentSection(detail) {
  const made = detail.comment !== null && Object.hasOwn(COMMENT_RESULTS, detail.comment.result) ? COMMENT_RESULTS[detail.comment.result] : null;
  const facts = [fact('The post asks', el('span', { class: 'mono', text: detail.asks }))];
  if (detail.comment === null || made === null) {
    facts.push(
      fact(
        'Result',
        detail.commentsOn
          ? 'Not commented yet: a later live run with LINKEDIN_POST_COMMENTS=true may comment on it, within the limits and while the post still shows in a search'
          : 'No comment was made: comments are off (LINKEDIN_POST_COMMENTS)',
      ),
    );
  } else {
    facts.push(fact('Result', el('span', { class: 'cell' }, [chip(made.label, { tone: made.tone }), el('span', { title: exactTime(detail.comment.at), text: made.words + ', ' + relativeTime(detail.comment.at) })])));
    facts.push(fact('Words written', el('span', { class: 'mono', text: detail.comment.text })));
    if (detail.comment.detail) facts.push(fact('Reason', detail.comment.detail));
  }
  return section('Comment', el('dl', { class: 'facts' }, facts));
}

/** An address with its state in the emailing and a Copy button; the one the run handed to the Emails page is marked. */
function addressLine(detail, address) {
  const entry = detail.emails.find((email) => email.address === address);
  return el('span', { class: 'post-line' }, [
    el('span', { class: 'mono post-address', title: address, text: address }),
    entry ? emailStateChip(entry.state) : null,
    entry?.queued ? chip('Handed to Emails', { tone: 'accent', title: 'The run put this address on the Emails page.' }) : null,
    button({ text: 'Copy', iconName: 'copy', small: true, label: 'Copy ' + address, onClick: () => copyValue(address) }),
  ]);
}

/** The fact line of a `dl.facts`. */
function fact(label, value) {
  return el('div', { class: 'fact' }, [el('dt', { text: label }), el('dd', {}, value)]);
}

/** Fills the panel with a post's detail. */
function renderDetail(panel, detail, closeButton) {
  const title = detail.best?.role ? detail.best.role + (detail.best.company ? ' at ' + detail.best.company : '') : 'Post by ' + (detail.author.name || 'an unknown author');
  panel.setLabel(title);
  panel.header.replaceChildren(
    el('div', { class: 'panel__heading' }, [
      el('div', { class: 'panel__titles' }, [
        el('div', { class: 'panel__site' }, siteChip('linkedin')),
        el('h2', { class: 'panel__title', title, text: title }),
        el('p', { class: 'panel__subtitle', title: 'Post by ' + detail.author.name, text: ['Post by ' + (detail.author.name || 'an unknown author'), detail.age].filter(Boolean).join(' · ') }),
      ]),
      el('div', { class: 'panel__actions' }, [
        isHttps(detail.url)
          ? externalLink(detail.url, icon('external'), { class: 'icon-btn', 'aria-label': 'Find the post on LinkedIn (searches LinkedIn in a new tab)', title: 'Find the post on LinkedIn: searches LinkedIn for its opening words' })
          : null,
        closeButton,
      ]),
    ]),
    el('div', { style: { height: '12px' } }),
  );

  const verdict =
    detail.job === 'job'
      ? chip('Job post', { tone: 'accent' })
      : detail.job === 'not_job'
        ? chip('Not a job')
        : chip('Unscored', { tone: unscoredTone(detail.unscoredWhy) });
  const author = el('div', {}, [
    el('div', {}, safeLink(detail.author.url, detail.author.name || 'Unknown author', { class: 'post-link', title: 'Open the author\'s LinkedIn profile in a new tab' })),
    detail.author.headline ? el('div', { class: 'muted', text: detail.author.headline }) : null,
  ]);
  const sections = [
    section('Verdict', el('div', { class: 'cell' }, [
      verdict,
      detail.unscoredWhy ? muted(detail.unscoredWhy) : null,
      detail.provider ? muted('Scored by ' + detail.provider + (detail.model ? ' (' + detail.model + ')' : '')) : null,
      detail.dryRun ? chip('Dry run', { title: 'A dry run read this post: it queued nothing, and a live run reads it again.' }) : null,
    ])),
    section('Author', author),
    section('Post', el('div', { class: 'excerpt post-text', text: detail.text })),
  ];
  if (detail.openings.length > 0) {
    sections.push(section('Openings (' + detail.openings.length + ')', ...detail.openings.map((opening, index) => openingBlock(detail, opening, index))));
  }
  if (detail.asks !== null) sections.push(commentSection(detail));
  if (detail.emails.length > 0) {
    sections.push(
      section(
        'Addresses (' + detail.emails.length + ')',
        el('ul', { class: 'post-list post-list--plain' }, detail.emails.map((email) => el('li', {}, addressLine(detail, email.address)))),
      ),
    );
  }
  if (detail.links.length > 0) {
    sections.push(
      section(
        'Links (' + detail.links.length + ')',
        el(
          'ul',
          { class: 'post-list post-list--plain' },
          detail.links.map((link) =>
            el('li', { class: 'cell' }, [
              safeLink(link.value, link.value, { class: 'post-link', title: link.value }),
              link.text && link.text !== link.value ? muted(link.text) : null,
              isHttps(link.value) ? null : muted('not opened: not an https address'),
            ]),
          ),
        ),
      ),
    );
  }
  sections.push(
    section(
      'Found',
      el('dl', { class: 'facts' }, [
        fact('Read', el('span', { title: exactTime(detail.readAt), text: relativeTime(detail.readAt) })),
        fact('Posted', detail.postedAt ? exactTime(detail.postedAt) : detail.age || NO_VALUE),
        fact('By the search', detail.search || NO_VALUE),
      ]),
    ),
  );
  panel.body.replaceChildren(...sections);
}

/** Opens the detail panel over the page. `show(id)` shows another post in it. */
function openPostPanel({ id, onLoaded, onClose }) {
  const loader = createLoader();
  const panel = openPanel({
    label: 'Post details',
    onClose: () => {
      loader.cancel();
      onClose?.();
    },
  });
  let currentId = id;
  const closeButton = () => iconButton({ iconName: 'close', label: 'Close panel', onClick: () => panel.close() });

  function renderLoading() {
    panel.header.replaceChildren(
      el('div', { class: 'panel__heading' }, [
        el('div', { class: 'panel__titles' }, [skeleton({ width: '70%', height: 22 }), el('div', { style: { marginTop: '8px' } }, skeleton({ width: '45%', height: 14 }))]),
        el('div', { class: 'panel__actions' }, closeButton()),
      ]),
      el('div', { style: { height: '12px' } }),
    );
    panel.body.replaceChildren(skeletonLines(8, { height: 16, gap: 12 }));
    panel.setLabel('Post details, loading');
  }

  async function show(next) {
    currentId = next;
    renderLoading();
    try {
      const result = await loader.run((signal) => api.get('/api/posts/' + encodeURIComponent(next), undefined, { signal }));
      if (result === null || currentId !== next) return;
      onLoaded?.(result.value);
      renderDetail(panel, result.value, closeButton());
    } catch (error) {
      if (isAbort(error) || currentId !== next) return;
      panel.header.replaceChildren(
        el('div', { class: 'panel__heading' }, [el('div', { class: 'panel__titles' }, el('h2', { class: 'panel__title', text: 'Post' })), el('div', { class: 'panel__actions' }, closeButton())]),
        el('div', { style: { height: '12px' } }),
      );
      panel.body.replaceChildren(
        error.status === 404
          ? emptyState({ icon: 'search', title: 'This post is not in the data any more', text: 'Close the panel to go back to the list.' })
          : errorCard({ title: 'Could not load this post', message: error.message, onRetry: () => void show(next) }),
      );
    }
  }

  void show(id);
  return {
    show,
    close: () => panel.close(),
    get id() {
      return currentId;
    },
    get isOpen() {
      return panel.isOpen;
    },
  };
}

// ---------------------------------------------------------------------------------------------------------------- the page

const viewWords = (minScore) => ({
  jobs: 'Job posts',
  all: 'All',
  fit: Number.isInteger(minScore) ? 'Fit (score ≥ ' + minScore + ', place, no limit)' : 'Fit',
  address: 'Fit, with an address',
  comment: 'Asks for a comment',
  emailed: 'Emailed',
  not_job: 'Not a job',
});
const COUNT_KEYS = { jobs: 'jobs', all: 'all', fit: 'fit', address: 'address', comment: 'comment', emailed: 'emailed', not_job: 'notJob' };

const read = (query) => {
  const sort = SORT_KEYS.includes(query.get('sort')) ? query.get('sort') : DEFAULT_SORT;
  const page = Number(query.get('page'));
  const size = Number(query.get('pageSize'));
  return {
    view: VIEWS.includes(query.get('view')) ? query.get('view') : DEFAULT_VIEW,
    q: (query.get('q') ?? '').trim().slice(0, 200),
    ai: cleanScoreFilter(query.get('ai')),
    sort,
    dir: ['asc', 'desc'].includes(query.get('dir')) ? query.get('dir') : DEFAULT_DIR[sort],
    page: Number.isInteger(page) && page >= 1 ? page : 1,
    pageSize: PAGE_SIZES.includes(size) ? size : DEFAULT_PAGE_SIZE,
  };
};

const write = (view) => ({
  view: view.view === DEFAULT_VIEW ? undefined : view.view,
  q: view.q || undefined,
  ai: view.ai ?? undefined,
  sort: view.sort === DEFAULT_SORT ? undefined : view.sort,
  dir: view.dir === DEFAULT_DIR[view.sort] ? undefined : view.dir,
  page: view.page > 1 ? view.page : undefined,
  pageSize: view.pageSize === DEFAULT_PAGE_SIZE ? undefined : view.pageSize,
});

export function mount(root, ctx) {
  const { signal, router } = ctx;
  const loader = createLoader(signal);
  let data = { rows: [], total: 0, page: 1, pageSize: DEFAULT_PAGE_SIZE, counts: { jobs: 0, all: 0, fit: 0, address: 0, emailed: 0, notJob: 0, comment: 0 } };
  let loaded = false;
  let searchTimer = 0;
  let queryKey = null;
  // LINKEDIN_POST_MIN_SCORE, from the list's answer: each score is toned against it, and the filter's Your score pick fills it in.
  let minScore = null;
  let panel = null;
  let closingFromRoute = false;

  const keyOf = (view) => [view.view, view.q, view.ai, view.sort, view.dir, view.page, view.pageSize].join('|');
  const address = bindAddress(ctx, {
    range: true,
    site: false,
    read,
    write,
    // While a post's panel is open the address is the post's (`#/posts/<id>`), which the list's view must not be written over.
    active: () => !ctx.route.params.id,
    onView: (view, source) => {
      table.setSort({ key: view.sort, dir: view.dir });
      if (source === 'address' && search.value.trim() !== view.q) search.value = view.q;
      renderScoreFilter();
      if (keyOf(view) !== queryKey) void load();
    },
  });

  const columns = [
    { key: 'posted', label: 'Posted', width: 88, sort: 'readAt', csv: (row) => row.readAt, render: timeCell },
    { key: 'author', label: 'Author', min: 150, csv: (row) => row.author.name, render: authorCell, skeleton: () => skeleton({ width: 110, height: 14 }) },
    { key: 'post', label: 'Post', min: 240, csv: (row) => row.excerpt, render: postCell, skeleton: () => skeleton({ width: '80%', height: 14 }) },
    { key: 'search', label: 'Search', width: 140, optional: true, priority: 10, render: (row) => (row.search ? el('span', { class: 'cell__text', title: row.search, text: row.search }) : muted(NO_VALUE)) },
    { key: 'job', label: 'Job?', width: 190, render: jobChip, skeleton: () => skeleton({ width: 64, height: 20, shape: 'pill' }) },
    { key: 'where', label: 'Where', width: 150, optional: true, priority: 30, render: whereCell },
    { key: 'score', label: 'AI score', width: 84, sort: 'score', csv: (row) => (row.best ? Math.round(row.best.score) : null), render: (row) => (row.best ? scoreChip({ score: row.best.score, summary: row.best.summary, at: row.readAt, stale: row.best.stale }, minScore) : muted(NO_VALUE, { title: 'Not scored by the AI' })), skeleton: () => skeleton({ width: 32, height: 20, shape: 'pill' }) },
    { key: 'emails', label: 'Emails', width: 150, csv: (row) => row.emails.length, render: emailsCell },
    { key: 'links', label: 'Links', width: 64, optional: true, priority: 20, render: (row) => (row.links > 0 ? el('span', { class: 'num', text: number(row.links) }) : muted('0')) },
    { key: 'open', label: 'Find', width: 92, csv: (row) => row.url, render: openCell },
  ];

  function postCell(row) {
    const text = row.excerpt || 'Empty post';
    return el('a', {
      class: 'job__title post-excerpt',
      href: postHref(row.id),
      title: text,
      text,
      on: {
        click: (event) => {
          if (!plainClick(event)) return;
          event.preventDefault();
          openPanelFor(row.id, true);
        },
      },
    });
  }

  const table = new DataTable({
    caption: 'LinkedIn posts',
    columns,
    getKey: (row) => row.id,
    density: state.get('density'),
    selectable: { label: (row) => (row.excerpt ? row.excerpt.slice(0, 60) : 'post by ' + (row.author.name || 'an unknown author')) },
    exportExtra: [{ label: 'Headline', value: (row) => row.author.headline }],
    onOpen: (row) => openPanelFor(row.id, true),
    onSort: (key) => {
      const { sort, dir } = address.view;
      address.set({ sort: key, dir: sort === key ? (dir === 'asc' ? 'desc' : 'asc') : DEFAULT_DIR[key], page: 1 });
    },
  });
  table.setSort({ key: address.view.sort, dir: address.view.dir });
  state.subscribe('density', (value) => table.setDensity(value), { signal });

  // The batch bar: Copy puts each post's LinkedIn search address, one per line, on the clipboard; Export selected saves the rows.
  tableBatchBar({
    table,
    ctx,
    noun: 'post',
    nouns: 'posts',
    matching: {
      total: () => data.total,
      readAll: () => {
        const { page, pageSize, ...filters } = listParams(address.view, scoreBounds(address.view.ai));
        return readEveryRow('/api/posts', filters, { signal });
      },
    },
    actions: [copyAction({ value: (row) => (isHttps(row.url) ? row.url : null), label: 'Copy links', what: 'link' }), exportAction({ table, filename: 'posts-selected.csv', noun: 'post', nouns: 'posts' })],
  });

  // ------------------------------------------------------------------------------------------ the detail panel

  function handlePanelClosed(id) {
    const key = panel?.id ?? id;
    panel = null;
    table.setSelected(null);
    ctx.setCrumb(null);
    if (!closingFromRoute) {
      const previous = router.previous;
      if (previous?.name === 'posts' && !previous.params.id) window.history.back();
      else router.navigate('/posts', { replace: true, query: { ...write(address.view), ...rangeQuery() } });
    }
    table.focusRow(key);
  }

  function openPanelFor(id, fromList = false) {
    if (fromList) {
      router.navigate(['posts', id]);
      return;
    }
    panel = openPostPanel({
      id,
      onLoaded: (detail) => {
        if (panel?.id === detail.id) ctx.setCrumb('Post by ' + (detail.author.name || 'an unknown author'));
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

  // ------------------------------------------------------------------------------------------ the toolbar

  const viewButtons = new Map();
  const viewRow = el(
    'div',
    { class: 'segmented segmented--wrap', role: 'group', 'aria-label': 'Show' },
    VIEWS.map((key) => {
      const label = el('span', { text: viewWords(null)[key] });
      const count = el('span', { class: 'segmented__count', text: '0' });
      const control = el('button', { type: 'button', class: 'segmented__btn', 'aria-pressed': 'false', on: { click: () => address.set({ view: key, page: 1 }) } }, [label, count]);
      viewButtons.set(key, { control, count, label });
      return control;
    }),
  );

  const search = el('input', {
    type: 'search',
    class: 'input',
    placeholder: 'Search posts',
    'aria-label': 'Search posts',
    autocomplete: 'off',
    spellcheck: 'false',
    value: address.view.q,
    dataset: { pageSearch: '' },
  });
  const commitSearch = () => {
    window.clearTimeout(searchTimer);
    address.set({ q: search.value.trim(), page: 1 }, { replace: true });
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

  const scoreFilter = scoreFilterChip({
    label: 'AI score',
    value: () => address.view.ai,
    onChange: (text, { replace }) => address.set({ ai: text, page: 1 }, { replace }),
    picks: () => aiScorePicks(minScore, 'LINKEDIN_POST_MIN_SCORE: an opening scored this or more fits'),
    unscored: true,
    signal,
  });
  const appliedHost = el('div');
  function renderScoreFilter() {
    const { ai } = address.view;
    scoreFilter.render();
    const clearScore = () => address.set({ ai: null, page: 1 });
    keepFocus(
      appliedHost,
      () => {
        const bar = ai === null ? null : appliedBar({ tokens: [{ label: `AI score: ${scoreFilterWords(ai)}`, remove: clearScore }], onClearAll: clearScore });
        appliedHost.replaceChildren(...(bar ? [bar] : []));
      },
      { fallback: () => scoreFilter.root.focus({ preventScroll: true }) },
    );
  }

  /** The posts that match the filters as a file: every page of the view, with the date range and the search. */
  const exportParams = () => {
    const view = address.view;
    return { ...listParams(view, scoreBounds(view.ai)), format: 'csv', page: undefined, pageSize: undefined };
  };
  const exportButton = button({
    text: 'Export',
    iconName: 'download',
    title: 'Download the posts of this view as a CSV file',
    onClick: () => {
      const link = el('a', { href: '/api/posts' + queryOf(exportParams()), download: 'posts.csv' });
      document.body.append(link);
      link.click();
      link.remove();
      toast.info('Exporting ' + plural(data.total, 'post') + ' as a CSV file.');
    },
  });

  function listParams(view, bounds) {
    return {
      ...rangeParams(),
      view: view.view,
      search: view.q || undefined,
      scoreMin: bounds.min,
      scoreMax: bounds.max,
      scored: bounds.scored === undefined ? undefined : bounds.scored ? 'yes' : 'no',
      sort: view.sort,
      dir: view.dir,
      page: view.page,
      pageSize: view.pageSize,
    };
  }

  const summary = el('span', { class: 'toolbar__note', 'aria-live': 'polite' });
  const note = el('p', { class: 'page-note' });
  const footerHost = el('div', { class: 'table-footer', hidden: true });
  root.replaceChildren(
    el('div', { class: 'apps' }, [
      el('p', { class: 'page-note' }, [
        'LinkedIn posts found by ',
        el('code', { text: 'npm run posts' }),
        ' for your search lines (',
        el('code', { text: 'LINKEDIN_POST_SEARCHES' }),
        '), newest first. Job posts are scored against your resume; the ones that fit and give an address are on the Emails page. Every post is kept here, so a post the AI called not a job can still be read.',
      ]),
      el('div', { class: 'toolbar' }, [el('div', { class: 'toolbar__search', role: 'search' }, [icon('search'), search]), scoreFilter.root, exportButton, summary]),
      viewRow,
      appliedHost,
      note,
      el('div', { class: 'table-card' }, [table.element, footerHost]),
    ]),
  );

  function renderViews() {
    const words = viewWords(minScore);
    for (const [key, { control, count, label }] of viewButtons) {
      control.setAttribute('aria-pressed', String(address.view.view === key));
      label.textContent = words[key];
      count.textContent = number(data.counts[COUNT_KEYS[key]] ?? 0);
    }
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

  function emptyMessage() {
    const { view, q, ai } = address.view;
    const range = state.get('range');
    if (q !== '' || ai !== null) {
      const clear = () => {
        search.value = '';
        address.set({ q: '', ai: null, page: 1 });
      };
      return emptyState({
        icon: 'search',
        title: q !== '' ? 'No post matches “' + q + '”' : 'No post has an AI score that fits this filter',
        text: 'Clear the search and the AI score to see every post of this view.',
        actions: [button({ text: 'Clear filters', variant: 'primary', onClick: clear })],
      });
    }
    if (data.counts.all > 0 && view !== 'all') {
      return emptyState({
        icon: 'posts',
        title: 'No post in this view',
        text: 'The other views hold ' + plural(data.counts.all, 'post') + ' ' + rangePhrase(range) + '.',
        actions: [button({ text: 'Show all posts', variant: 'primary', onClick: () => address.set({ view: 'all', page: 1 }) })],
      });
    }
    if (range.preset !== 'all') {
      return emptyState({
        icon: 'posts',
        title: 'No post read ' + rangePhrase(range),
        text: 'Look further back to see older posts.',
        actions: [button({ text: 'Show all time', variant: 'primary', onClick: () => state.set('range', { preset: 'all', from: null, to: null }) })],
      });
    }
    return emptyState({
      icon: 'posts',
      title: 'No post read yet',
      text: ['Set ', el('code', { text: 'LINKEDIN_POST_SEARCHES' }), ' in ', el('code', { text: '.env' }), ', then run ', el('code', { text: 'npm run posts' }), ' from the project folder.'],
    });
  }

  async function load({ quiet = false } = {}) {
    if (signal.aborted) return;
    const view = address.view;
    queryKey = keyOf(view);
    const limited = Object.keys(rangeParams()).length > 0;
    note.textContent = limited ? 'Date range: ' + rangeLabel(state.get('range')) + '. Posts read in that period.' : 'All time.';
    if (!quiet || !loaded) table.setLoading(SKELETON_ROWS);
    try {
      const result = await loader.run((s) => api.get('/api/posts', listParams(view, scoreBounds(view.ai)), { signal: s }));
      if (result === null) return;
      data = result.value;
      loaded = true;
      // The selection is of this query: the view, the search, the score filter, the sort, or the range clears it; paging keeps it.
      const { page: ignoredPage, pageSize: ignoredSize, ...scope } = listParams(view, scoreBounds(view.ai));
      table.setQueryKey(JSON.stringify(scope));
      if (typeof data.commentsOn === 'boolean') postsCommentsOn = data.commentsOn;
      if (Number.isInteger(data.aiMinScore)) {
        minScore = data.aiMinScore;
        postsMinScore = data.aiMinScore;
      }
      renderScoreFilter();
      const lastPage = Math.max(1, Math.ceil(data.total / data.pageSize));
      if (data.total > 0 && view.page > lastPage) {
        address.set({ page: lastPage }, { replace: true });
        return;
      }
      renderViews();
      summary.textContent = plural(data.counts.all, 'post') + ', ' + plural(data.counts.jobs, 'job post');
      if (data.rows.length > 0) table.setRows(data.rows);
      else table.setMessage(emptyMessage());
      renderFooter();
    } catch (error) {
      if (quiet && loaded) return;
      loaded = false;
      summary.textContent = '';
      footerHost.hidden = true;
      table.setMessage(errorCard({ title: 'Could not load the posts', message: error.message, onRetry: () => load() }));
    }
  }

  state.subscribe('range', () => (address.view.page > 1 ? address.set({ page: 1 }, { replace: true }) : load()), { signal });
  ctx.onDataChanged(() => load({ quiet: true }));
  renderViews();
  renderScoreFilter();
  void load();
  if (ctx.route.params.id) openPanelFor(ctx.route.params.id);

  return {
    update(route) {
      syncRoute(route);
      // A route with a post open is the post's address; the list's view is read again once the panel has closed to the list.
      if (!route.params.id) address.sync(route);
    },
    unmount() {
      table.destroy();
    },
  };
}
