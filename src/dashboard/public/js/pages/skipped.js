// The skipped page: every job the tool skipped, with what it is, why it was skipped, and a link to its page on its site, so the
// owner can apply by hand. "Mark applied" moves a job from Pending to Applied, and the tool never applies to it after that. Only
// that mark counts, never what a site says, since the owner may apply elsewhere. The jobs a dry run would have applied to are not
// listed, since a live run applies to those itself; a dry run's other skips, its company-site scores among them, are. The date
// range limits which skips are shown.
//
// A site may list one job many times over, once per city or experience band, each under an id of its own. Such postings are one
// row, which stands for the newest of them and says how many there are; Mark applied and Undo mark or clear every one. A row
// also says when the tool opened the job's company site through the site's own button, and what came of it, and shows the AI's
// newest score among its postings, which the list can be sorted and filtered by.

import { api, createLoader, saveAnnotation, saveAnnotations } from '../api.js';
import { bindAddress, rangePhrase } from '../address.js';
import { copyAction, exportAction, readEveryRow, tableBatchBar } from '../components/batch-actions.js';
import { chip, monogram, scoreChip, siteChip } from '../components/chip.js';
import { button, selectControl } from '../components/controls.js';
import { emptyState, errorCard, runCommands } from '../components/empty.js';
import { aiScorePicks, appliedBar, scoreFilterChip } from '../components/filters.js';
import { createPanelLink } from '../components/panel-link.js';
import { skeleton } from '../components/skeleton.js';
import { DataTable } from '../components/table.js';
import { toast } from '../components/toast.js';
import { el, icon, keepFocus } from '../dom.js';
import { exactTime, NO_VALUE, number, plural, relativeTime } from '../format.js';
import { detailHref } from '../router.js';
import { cleanScoreFilter, scoreBounds, scoreFilterWords } from '../score-filter.js';
import { siteName } from '../sites.js';
import { rangeLabel, rangeParams, siteParams, state } from '../state.js';

const STATES = ['pending', 'applied', 'discarded'];
const STATE_LABELS = { pending: 'Pending', applied: 'Applied', discarded: 'Discarded' };
const SORT_KEYS = ['skippedAt', 'title', 'company', 'postedAt', 'score'];
const DEFAULT_SORT = 'skippedAt';
const DEFAULT_DIR = { skippedAt: 'desc', title: 'asc', company: 'asc', postedAt: 'desc', score: 'desc' };
const PAGE_SIZES = [25, 50, 100];
const DEFAULT_PAGE_SIZE = 50;
const SEARCH_DEBOUNCE_MS = 250;
const SKELETON_ROWS = 10;
const SHOWN_TAGS = 3;
/** How many postings of a row are marked or cleared at once. The server makes its changes one at a time either way. */
const SAVES_AT_ONCE = 4;
const LEFT_QUOTE = '“';
const RIGHT_QUOTE = '”';
const quoted = (text) => LEFT_QUOTE + text + RIGHT_QUOTE;

/** A site's own settings line, as .env names it (NAUKRI_EXCLUDE_COMPANIES, INDEED_..., WELLFOUND_..., LINKEDIN_...): each site filters by its own. */
const siteSetting = (site, name) => `${String(site).toUpperCase()}_${name}`;

/** Why a job was skipped, in plain words: a short label for the chip and a sentence for its tooltip, given the detail, the job's site, and its row. */
const REASONS = {
  external_apply: { label: 'Company site', text: () => "The job is applied to on the company's own site, which the tool does not do." },
  excluded_title: { label: 'Title word excluded', text: (detail, site) => `The title has ${quoted(detail ?? '')}, a word in ${siteSetting(site, 'EXCLUDE_TITLE_KEYWORDS')}.` },
  excluded_title_missing: { label: 'Title lacks your words', text: (detail, site) => `The title has none of the words in ${siteSetting(site, 'REQUIRE_TITLE_KEYWORDS')}.` },
  excluded_company: { label: 'Company excluded', text: (detail, site) => `The company matches ${quoted(detail ?? '')} in ${siteSetting(site, 'EXCLUDE_COMPANIES')}.` },
  company_cap: {
    label: 'Company limit',
    text: (detail) => `The tool had already applied to ${detail ?? 'the limit of'} jobs at this company (MAX_APPLICATIONS_PER_COMPANY).`,
  },
  no_apply_button: { label: 'No Apply button', text: () => 'The job page showed no Apply button: a walk-in, a closed posting, or a page that did not load fully.' },
  already_applied: { label: 'Already applied', text: () => 'The job page said the job was already applied to. Mark it applied if that is right.' },
  no_resume: {
    label: 'No resume on the site',
    text: (detail, site) =>
      site === 'linkedin'
        ? 'The form asked for a resume and your LinkedIn account has none. Upload one on LinkedIn, then run again.'
        : `${siteName(site)} had no resume chosen for the application. Add a resume to your ${siteName(site)} profile, then run again.`,
  },
  closed: { label: 'Closed', text: () => 'The job no longer takes applications, so nothing was sent.' },
  apply_refused: {
    label: "Site's apply limit",
    text: (detail, site) => `${siteName(site)} refused the application because its limit for the day was reached, so nothing was sent. A later run tries the job again.`,
  },
  fill_not_accepted: { label: 'Answer not accepted', text: () => "The form did not accept an answer the tool gave, so nothing was sent. A later run tries the job again." },
  unanswered_question: { label: 'Question not answered', text: () => "The form asked a question nothing could answer, so the tool stopped at it and sent nothing." },
  no_outcome: { label: 'No outcome seen', text: () => 'The tool pressed the final button but the page showed no sign that the application was sent, so it may or may not have gone through. Check the job on the site.' },
  needs_profile_section: {
    label: 'Needs your work or education details',
    text: () =>
      'The form asked for work experience or education details LinkedIn did not prefill and profile.yaml does not state. Fill Experience and Education on your LinkedIn profile, or set LINKEDIN_FILL_PROFILE_SECTIONS=true to let the AI answer from your resume text.',
  },
  required_box: {
    label: 'Needs a box ticked by you',
    text: () => 'The form has a required box the tool does not tick for you, so nothing was sent. Apply by hand, or see LINKEDIN_TICK_REQUIRED_CONSENTS.',
  },
  needs_document: { label: 'Needs a document', text: () => 'The application asks for a file (a cover letter or another document). The tool uploads nothing; apply by hand if you want this job.' },
  captcha_box: { label: 'Asked "I\'m not a robot"', text: () => 'The site showed its "I\'m not a robot" box, or another check, before the application could be sent. The tool never ticks it, so nothing was sent. A later run tries the job again, or apply by hand.' },
  no_note: { label: 'No note written', text: () => 'No AI provider could write a note for this Wellfound job that passed its checks, so nothing was sent. A later run tries the job again.' },
  too_senior: { label: 'Asks more years', text: () => "The job's popup asks for more years of experience than WELLFOUND_MAX_YEARS_REQUIRED, or than your own years when that is empty, so nothing was sent." },
  ai_assessment: { label: "Needs Wellfound's AI assessment", text: () => "Wellfound asks for its own AI assessment before this job's application. The tool does not take it, so nothing was sent." },
  form_disabled: {
    label: 'Wellfound disabled the form',
    text: () => "Wellfound turned this job's form off, often until your Wellfound profile is complete, so nothing was sent. A later run tries the job again.",
  },
  // The score itself is in the row's AI score column, so a row with one does not show it twice.
  low_match: {
    label: 'Low AI match',
    text: (detail, site, row) =>
      row.match
        ? 'The AI scored your resume against the job description below AI_MATCH_MIN_SCORE. The AI score column has its score and its reason.'
        : `The AI scored your resume against the job description at ${detail} of 100, below AI_MATCH_MIN_SCORE.`,
  },
  match_unscored: { label: 'Not scored by the AI', text: (detail) => `The AI could not score this job (${detail}), so nothing was sent. A later run tries it again.` },
  redirected_off_site: { label: 'Left the site', text: () => 'The job link led away from the job site, so the tool did not touch the page.' },
  untrusted_job_url: { label: 'Link not on the site', text: () => 'The job link was not an address on the job site, so the tool did not open it.' },
  skipped_by_user: { label: 'You skipped it', text: () => 'You typed s at the terminal when the tool asked you a question.' },
  stopped_by_user: { label: 'You stopped the run', text: () => 'You typed q at the terminal, which ended the run at this job.' },
};
const reasonLabel = (key) => REASONS[key]?.label ?? key.replace(/_/g, ' ');
const reasonText = (row) => REASONS[row.reasonKey]?.text(row.reasonDetail, row.portal, row) ?? 'Recorded as ' + quoted(row.reason) + '.';

/**
 * What came of the tool opening a job's company site through the job site's own button, in plain words: a short line for the
 * cell and a sentence for its tooltip, given the site's name, when it happened (" on 8 Nov 2026, 3:20 pm", or nothing), and
 * what went wrong.
 */
const OPEN_RESULTS = {
  marked: {
    short: 'Opened, listed as applied',
    text: (site, when) => `The tool opened the company's site from ${site}'s own button${when}, so ${site} now lists the job as applied. Apply on the company's site yourself, then mark it applied here.`,
  },
  opened: {
    short: 'Company site opened',
    text: (site, when) => `The tool opened the company's site from ${site}'s own button${when}. ${site} does not list the job as applied after that.`,
  },
  already_applied: {
    short: 'Already listed as applied',
    text: (site, when) => `When the tool went to open the company's site${when}, ${site} already listed the job as applied, so it pressed nothing.`,
  },
  no_button: {
    short: 'Opening did not work',
    text: (site, when, detail) => `The tool went to open the company's site${when}, but the job's page on ${site} had no button for it${detail ? ' (' + detail + ')' : ''}. A later run may try again.`,
  },
  failed: {
    short: 'Opening did not work',
    text: (site, when, detail) => `Opening the company's site from ${site}'s own button did not work as it should${when}${detail ? ' (' + detail + ')' : ''}. A later run may try again.`,
  },
};

/** The row id of every posting a row stands for. */
const postingIdsOf = (row) => (Array.isArray(row.postingIds) && row.postingIds.length > 0 ? row.postingIds : [row.id]);

/** "both postings" or "all 78 postings". */
const allPostings = (count) => (count === 2 ? 'both postings' : 'all ' + number(count) + ' postings');

/** The places of a row's postings as one line: "Bengaluru, Mumbai and 3 more", with semicolons between places that hold commas. */
function placesText(row) {
  const more = row.placeCount - row.places.length;
  const separator = row.places.some((place) => place.includes(',')) ? '; ' : ', ';
  return row.places.join(separator) + (more > 0 ? ' and ' + more + ' more' : '');
}

/** Runs `task` on every item, at most `limit` at a time. After a failure no new item starts, and the first failure is thrown. */
async function eachLimited(items, limit, task) {
  let next = 0;
  let failed = false;
  let failure;
  const worker = async () => {
    while (!failed && next < items.length) {
      const item = items[next];
      next += 1;
      try {
        await task(item);
      } catch (error) {
        if (!failed) failure = error;
        failed = true;
      }
    }
  };
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, worker));
  if (failed) throw failure;
}

const muted = (text, attrs = {}) => el('span', { class: 'muted', ...attrs, text });
const plainClick = (event) => event.button === 0 && !event.ctrlKey && !event.metaKey && !event.shiftKey && !event.altKey;

// ---------------------------------------------------------------------------------------------------------------- cells

const jobSkeleton = () =>
  el('div', { class: 'job' }, [
    skeleton({ width: 28, height: 28, shape: 'circle' }),
    el('div', { style: { flex: '1' } }, [skeleton({ width: '70%', height: 12 }), el('div', { style: { height: '5px' } }), skeleton({ width: '40%', height: 10 })]),
  ]);

function textCell(value, title) {
  return value ? el('span', { class: 'cell__text', title: title ?? value, text: value }) : muted(NO_VALUE);
}

function timeCell(value, prefix) {
  const when = relativeTime(value);
  if (when === NO_VALUE) return muted(NO_VALUE);
  return el('span', { class: 'cell__text', title: prefix + ' ' + exactTime(value), text: when });
}

/** Where the job is: for a job listed in several places, every place its postings name. */
function locationCell(row) {
  if (row.placeCount > 1) return textCell(placesText(row));
  return textCell(row.location);
}

/** For a job its site lists more than once: how many times, with the places in its title. The company's name gives way to it. */
function postingsChip(row) {
  const where = row.placeCount > 0 ? ', in ' + placesText(row) : '';
  const times = row.postings === 2 ? 'twice' : number(row.postings) + ' times';
  const node = chip(number(row.postings) + ' postings', {
    title: siteName(row.portal) + ' lists this job ' + times + ', each under an id of its own' + where + '. The row shows the newest; Mark applied and Undo act on ' + allPostings(row.postings) + '.',
  });
  node.style.flexShrink = '0';
  return node;
}

/** A short line under the reason, when the tool opened the job's company site: what came of it, the whole story in its title. */
function openLine(row) {
  const open = row.companySiteOpen;
  const words = open && Object.hasOwn(OPEN_RESULTS, open.result) ? OPEN_RESULTS[open.result] : undefined;
  if (!words) return null;
  const at = exactTime(open.at);
  return el('span', { class: 'job__company', title: words.text(siteName(row.portal), at === '' ? '' : ' on ' + at, open.detail), text: words.short });
}

function reasonCell(row) {
  const reason = chip(reasonLabel(row.reasonKey), { tone: row.reasonKey === 'external_apply' ? 'info' : undefined, title: reasonText(row) });
  const open = openLine(row);
  return open === null ? reason : el('div', { class: 'job__text' }, [reason, open]);
}

/** The AI's score of the job (the newest among its postings), toned against your score (AI_MATCH_MIN_SCORE). */
const scoreCell = (row, minScore) => (row.match ? scoreChip(row.match, minScore) : muted(NO_VALUE, { title: 'Not scored by the AI' }));

/** Names in a sentence: "Naukri", "Naukri and Indeed", "Naukri, Indeed and Wellfound". */
const namesText = (names) => (names.length <= 1 ? names.join('') : names.slice(0, -1).join(', ') + ' and ' + names[names.length - 1]);

/** The line that says which sites' company-site jobs are scored (AI_MATCH_COMPANY_SITE_JOBS), or which line of .env turns it on. */
function companySiteLine(sites) {
  const setting = el('code', { text: 'AI_MATCH_COMPANY_SITE_JOBS' });
  const env = el('code', { text: '.env' });
  if (!Array.isArray(sites) || sites.length === 0) {
    return ['Company-site jobs are not scored. To score them, set ', setting, ' in ', env, ' to the sites, for example ', el('code', { text: 'naukri' }), '.'];
  }
  return ['Company-site jobs are scored on ' + namesText(sites.map(siteName)) + ' (', setting, ' in ', env, ').'];
}

function skippedCell(row) {
  const when = relativeTime(row.skippedAt);
  if (when === NO_VALUE) return muted(NO_VALUE);
  const over = row.postings > 1 ? ' over its ' + row.postings + ' postings' : '';
  const times = row.timesSkipped > 1 ? ' (skipped ' + row.timesSkipped + ' times' + over + ')' : '';
  return el('span', { class: 'cell__text', title: 'Last skipped ' + exactTime(row.skippedAt) + times, text: when });
}

function linkCell(row) {
  // The company's own page, kept when the tool pressed the job site's button: once Naukri lists the job as applied, its page has
  // no button for the company's site any more, so this link is the way there.
  const companyPage = row.companyPage && /^https:\/\//i.test(row.companyPage.url) ? row.companyPage : null;
  const links = [];
  if (row.url) {
    const what = row.postings > 1 ? 'the newest of its ' + row.postings + ' postings' : 'the job';
    let where = '';
    if (row.reasonKey === 'external_apply') {
      // Once the site took the tool's press (Naukri lists the job as applied), its page shows only Applied, without the button.
      if (row.companySiteOpen && row.companySiteOpen.result === 'marked') {
        where = companyPage
          ? "; its page shows only Applied now, so use Company to apply on the company's own page"
          : "; its page shows only Applied now and no address of the company's page was kept, so look for the job on the company's own careers site";
      } else {
        where = ", then use its button for the company's site";
      }
    }
    links.push(
      el('a', { class: 'btn btn--sm', href: row.url, target: '_blank', rel: 'noopener noreferrer', title: 'Open ' + what + ' on ' + siteName(row.portal) + ' in a new tab' + where }, [
        icon('external'),
        el('span', { text: 'Open' }),
      ]),
    );
  }
  if (companyPage) {
    const title =
      "The company's own page for this job, as it opened when the tool pressed " + siteName(row.portal) + "'s button " + exactTime(companyPage.at) + '. Apply there, then mark the job applied here.';
    links.push(
      el('a', { class: 'btn btn--sm', href: companyPage.url, target: '_blank', rel: 'noopener noreferrer', title }, [icon('external'), el('span', { text: 'Company' })]),
    );
  }
  if (links.length === 0) return muted(NO_VALUE, { title: 'No link was recorded for this job.' });
  return links.length === 1 ? links[0] : el('span', { class: 'cell__links' }, links);
}

// ---------------------------------------------------------------------------------------------------------------- the page

export function mount(root, ctx) {
  const { signal } = ctx;
  const loader = createLoader(signal);
  let data = { rows: [], total: 0, page: 1, pageSize: DEFAULT_PAGE_SIZE, counts: { pending: 0, applied: 0, discarded: 0 }, reasons: [] };
  let loaded = false;
  let searchTimer = 0;
  let queryKey = null;
  // AI_MATCH_MIN_SCORE, from the list's answer: each AI score is toned against it, and the filter's Your score pick fills it in.
  let minScore = null;
  /** The rows being marked or cleared, by row id, with how many of their postings are done. */
  const saving = new Map();

  const address = bindAddress(ctx, {
    range: true,
    site: true,
    read: (query) => {
      const sort = SORT_KEYS.includes(query.get('sort')) ? query.get('sort') : DEFAULT_SORT;
      const page = Number(query.get('page'));
      const size = Number(query.get('pageSize'));
      return {
        status: STATES.includes(query.get('status')) ? query.get('status') : 'pending',
        reason: /^[a-z_]{1,40}$/.test(query.get('reason') ?? '') ? query.get('reason') : null,
        q: (query.get('q') ?? '').trim().slice(0, 200),
        ai: cleanScoreFilter(query.get('ai')),
        sort,
        dir: ['asc', 'desc'].includes(query.get('dir')) ? query.get('dir') : DEFAULT_DIR[sort],
        page: Number.isInteger(page) && page >= 1 ? page : 1,
        pageSize: PAGE_SIZES.includes(size) ? size : DEFAULT_PAGE_SIZE,
        open: query.get('open') || null,
      };
    },
    write: (view) => ({
      status: view.status === 'pending' ? undefined : view.status,
      reason: view.reason ?? undefined,
      q: view.q || undefined,
      ai: view.ai ?? undefined,
      sort: view.sort === DEFAULT_SORT ? undefined : view.sort,
      dir: view.dir === DEFAULT_DIR[view.sort] ? undefined : view.dir,
      page: view.page > 1 ? view.page : undefined,
      pageSize: view.pageSize === DEFAULT_PAGE_SIZE ? undefined : view.pageSize,
      open: view.open ?? undefined,
    }),
    onView: (view, source) => {
      table.setSort({ key: view.sort, dir: view.dir });
      if (source === 'address' && search.value.trim() !== view.q) search.value = view.q;
      renderScoreFilter();
      // Opening or closing the detail panel changes the address but not the list, so the list is read again only when it changes.
      if (keyOf(view) !== queryKey) void load();
      panel.sync(view.open, source);
    },
  });
  const keyOf = (view) => [view.status, view.reason, view.q, view.ai, view.sort, view.dir, view.page, view.pageSize].join('|');
  // The panel can change the job (a note, a stage), so the list is read again, quietly, when it closes.
  const panel = createPanelLink(ctx, address, { onClosed: () => load({ quiet: true }) });

  // ------------------------------------------------------------------------------------------ marking a job applied

  /** Draws a row again as the list now has it, when it is still shown. */
  function redraw(id) {
    const current = data.rows.find((candidate) => candidate.id === id);
    if (current) table.updateRow(id, current);
  }

  // A row's mark is on each of its postings, so every one is marked or cleared: a row is applied while any posting is marked.
  async function setApplied(row, applied) {
    if (saving.has(row.id)) return;
    const ids = postingIdsOf(row);
    const progress = { done: 0, total: ids.length };
    saving.set(row.id, progress);
    table.updateRow(row.id, row);
    try {
      await eachLimited(ids, SAVES_AT_ONCE, async (id) => {
        await saveAnnotation(id, { appliedByHand: applied });
        progress.done += 1;
        if (ids.length > 1) redraw(row.id);
      });
      const job = row.title + (row.company ? ' at ' + row.company : '') + (ids.length > 1 ? ', ' + allPostings(ids.length) : '');
      toast({
        tone: applied ? 'ok' : 'info',
        title: applied ? 'Marked as applied' : 'Moved back to Pending',
        message: applied ? job + '. The tool will not apply to ' + (ids.length > 1 ? 'them.' : 'it.') : job,
      });
    } catch (error) {
      const partly = progress.done > 0 ? ' ' + progress.done + ' of ' + ids.length + ' postings were saved.' : '';
      toast({ tone: 'danger', title: 'Could not save', message: error.message + partly });
    } finally {
      saving.delete(row.id);
    }
    await load({ quiet: true });
  }

  // A row's discard is on each of its postings too: one request carries them all.
  async function setDiscarded(row, discarded) {
    if (saving.has(row.id)) return;
    const ids = postingIdsOf(row);
    saving.set(row.id, { done: 0, total: ids.length });
    table.updateRow(row.id, row);
    try {
      await saveAnnotations(ids, { discarded }, { signal });
      const job = row.title + (row.company ? ' at ' + row.company : '') + (ids.length > 1 ? ', ' + allPostings(ids.length) : '');
      toast({
        tone: discarded ? 'ok' : 'info',
        title: discarded ? 'Discarded' : 'Moved back to Pending',
        message: discarded ? job + '. The tool will not apply to ' + (ids.length > 1 ? 'them.' : 'it.') + ' Discarded shows it, and Put back returns it.' : job,
      });
    } catch (error) {
      toast({ tone: 'danger', title: 'Could not save', message: error.message });
    } finally {
      saving.delete(row.id);
    }
    await load({ quiet: true });
  }

  /** The button's text while a row is being saved: how far it has got, for a row of several postings. */
  function savingText(row) {
    const progress = saving.get(row.id);
    return progress.total > 1 ? 'Saving ' + progress.done + '/' + progress.total + '…' : 'Saving…';
  }

  function actionCell(row) {
    const busy = saving.has(row.id);
    const all = row.postings > 1 ? ', ' + allPostings(row.postings) : '';
    const name = row.title || 'this job';
    const markButton = () =>
      button({
        text: busy ? savingText(row) : 'Mark applied',
        iconName: 'check',
        small: true,
        disabled: busy,
        label: 'Mark ' + name + ' as applied' + all,
        title:
          row.postings > 1
            ? 'You applied to this job yourself: move it to Applied with ' + allPostings(row.postings) + ', and the tool will never apply to any of them'
            : 'You applied to this job yourself: move it to Applied, and the tool will never apply to it',
        onClick: () => setApplied(row, true),
      });
    if (row.discardedAt) {
      return el('span', { class: 'cell' }, [
        button({ text: 'Put back', small: true, disabled: busy, label: 'Put ' + name + ' back to Pending' + all, title: 'Move it back to Pending: the tool may apply to it again', onClick: () => setDiscarded(row, false) }),
        markButton(),
      ]);
    }
    if (row.applied === null) {
      return el('span', { class: 'cell' }, [
        markButton(),
        button({
          text: 'Discard',
          small: true,
          disabled: busy,
          label: 'Discard ' + name + all,
          title: 'You do not want this job: it leaves Pending, the tool never applies to it, and Discarded has it for Put back',
          onClick: () => setDiscarded(row, true),
        }),
      ]);
    }
    const when = relativeTime(row.applied.at);
    return el('span', { class: 'cell' }, [
      chip('Applied by you', { tone: 'ok', iconName: 'check', title: 'You marked it applied ' + exactTime(row.applied.at) }),
      // While its postings are cleared, the button's progress takes the place of the time.
      when === NO_VALUE || busy ? null : el('span', { class: 'cell__text muted', title: exactTime(row.applied.at), text: when }),
      button({ text: busy ? savingText(row) : 'Undo', small: true, disabled: busy, label: 'Move ' + (row.title || 'this job') + ' back to Pending' + all, onClick: () => setApplied(row, false) }),
    ]);
  }

  function jobCell(row) {
    const title = row.title || 'Untitled job';
    const link = el('a', {
      class: 'job__title',
      href: detailHref(row.id),
      title,
      text: title,
      on: {
        click: (event) => {
          if (!plainClick(event)) return;
          event.preventDefault();
          panel.open(row.id);
        },
      },
    });
    const tags = row.tags.slice(0, SHOWN_TAGS).join(', ') + (row.tags.length > SHOWN_TAGS ? ' and ' + (row.tags.length - SHOWN_TAGS) + ' more' : '');
    const company = el('span', { class: 'job__company', title: row.company, text: row.company || NO_VALUE });
    return el('div', { class: 'job' }, [
      monogram(row.company),
      el('div', { class: 'job__text' }, [
        link,
        row.postings > 1 ? el('span', { class: 'cell' }, [company, postingsChip(row)]) : company,
        tags ? el('span', { class: 'job__company muted', title: row.tags.join(', '), text: tags }) : null,
      ]),
    ]);
  }

  const columns = [
    { key: 'site', label: 'Site', width: 52, csv: (row) => siteName(row.portal), render: (row) => siteChip(row.portal), skeleton: () => skeleton({ width: 28, height: 20, shape: 'pill' }) },
    { key: 'job', label: 'Job', min: 220, sort: 'title', csv: (row) => row.title, render: jobCell, skeleton: jobSkeleton },
    { key: 'location', label: 'Location', width: 150, optional: true, priority: 50, render: locationCell },
    { key: 'experience', label: 'Experience', width: 104, optional: true, priority: 40, render: (row) => textCell(row.experience) },
    { key: 'salary', label: 'Salary', width: 120, optional: true, priority: 20, render: (row) => textCell(row.salary) },
    { key: 'posted', label: 'Posted', width: 96, optional: true, priority: 30, sort: 'postedAt', render: (row) => timeCell(row.postedAt, 'Posted') },
    { key: 'reason', label: 'Why skipped', width: 168, csv: (row) => reasonLabel(row.reasonKey), render: reasonCell },
    // Not one that drops out for room: a low-match skip's reason leaves its score to this column.
    { key: 'score', label: 'AI score', width: 84, sort: 'score', csv: (row) => (row.match ? Math.round(row.match.score) : null), render: (row) => scoreCell(row, minScore), skeleton: () => skeleton({ width: 32, height: 20, shape: 'pill' }) },
    { key: 'skipped', label: 'Skipped', width: 96, optional: true, priority: 60, sort: 'skippedAt', render: skippedCell },
    { key: 'link', label: 'Link', width: 112, csv: (row) => row.url, render: linkCell },
    { key: 'action', label: 'Applied?', width: 276, export: false, render: actionCell, skeleton: () => skeleton({ width: 96, height: 24 }) },
  ];

  const table = new DataTable({
    caption: 'Skipped jobs',
    columns,
    getKey: (row) => row.id,
    density: state.get('density'),
    selectable: { label: (row) => row.title || 'untitled job' },
    exportExtra: [
      { label: 'Company', value: (row) => row.company },
      { label: 'Postings', value: (row) => row.postings },
      { label: 'State', value: (row) => (row.discardedAt ? 'discarded' : row.applied === null ? 'pending' : 'applied') },
    ],
    onOpen: (row) => panel.open(row.id),
    onSort: (key) => {
      const { sort, dir } = address.view;
      address.set({ sort: key, dir: sort === key ? (dir === 'asc' ? 'desc' : 'asc') : DEFAULT_DIR[key], page: 1 });
    },
  });
  table.setSort({ key: address.view.sort, dir: address.view.dir });
  state.subscribe('density', (value) => table.setDensity(value), { signal });

  // ------------------------------------------------------------------------------------------ the batch bar

  /** One change to every posting of the rows, counted as rows: a row is passed over when the server passed over each of its postings. */
  async function annotateRows(rows, patch) {
    const outcome = await saveAnnotations(rows.flatMap(postingIdsOf), patch, { signal });
    const why = new Map();
    for (const entry of outcome.passedOver) if (!why.has(entry.id)) why.set(entry.id, entry.why);
    const passedOver = rows.filter((row) => postingIdsOf(row).every((id) => why.has(id))).map((row) => ({ why: why.get(postingIdsOf(row)[0]) }));
    return { changed: rows.length - passedOver.length, passedOver };
  }

  const inView = (...views) => () => views.includes(address.view.status);
  tableBatchBar({
    table,
    ctx,
    noun: 'job',
    nouns: 'jobs',
    onDone: () => load({ quiet: true }),
    matching: { total: () => data.total, readAll: () => readEveryRow('/api/skipped', listParams(address.view), { signal }) },
    actions: [
      { key: 'mark', label: 'Mark applied', iconName: 'check', title: 'You applied to these jobs yourself: move them to Applied, and the tool never applies to them', show: inView('pending', 'discarded'), run: (rows) => annotateRows(rows, { appliedByHand: true }) },
      { key: 'unmark', label: 'Undo mark', title: 'Move these jobs back to Pending', show: inView('applied'), run: (rows) => annotateRows(rows, { appliedByHand: false }) },
      { key: 'discard', label: 'Discard', title: 'You do not want these jobs: they leave Pending and the tool never applies to them; Put back returns them', show: inView('pending', 'applied'), run: (rows) => annotateRows(rows, { discarded: true }) },
      { key: 'putback', label: 'Put back', title: 'Move these jobs back to Pending', show: inView('discarded'), run: (rows) => annotateRows(rows, { discarded: false }) },
      copyAction({ value: (row) => row.url, label: 'Copy links', what: 'link' }),
      exportAction({ table, filename: 'skipped-jobs.csv', noun: 'job', nouns: 'jobs' }),
    ],
  });

  // ------------------------------------------------------------------------------------------ the toolbar

  const stateButtons = new Map();
  const stateRow = el(
    'div',
    { class: 'segmented', role: 'group', 'aria-label': 'Show' },
    STATES.map((key) => {
      const count = el('span', { class: 'segmented__count', text: '0' });
      const control = el('button', { type: 'button', class: 'segmented__btn', 'aria-pressed': 'false', on: { click: () => address.set({ status: key, reason: null, page: 1 }) } }, [
        el('span', { text: STATE_LABELS[key] }),
        count,
      ]);
      stateButtons.set(key, { control, count });
      return control;
    }),
  );

  const search = el('input', {
    type: 'search',
    class: 'input',
    placeholder: 'Search skipped jobs',
    'aria-label': 'Search skipped jobs',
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

  // The AI score filter, as on Applications: a chip with its score box, and a token for the filter applied.
  const scoreFilter = scoreFilterChip({
    label: 'AI score',
    value: () => address.view.ai,
    onChange: (text, { replace }) => address.set({ ai: text, page: 1 }, { replace }),
    picks: () => aiScorePicks(minScore, 'AI_MATCH_MIN_SCORE: a run applies to a job scored this or more'),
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

  const reasonHost = el('div', { class: 'segmented segmented--wrap', role: 'group', 'aria-label': 'Why skipped' });
  const summary = el('span', { class: 'toolbar__note', 'aria-live': 'polite' });
  const note = el('p', { class: 'page-note' });
  const companySiteNote = el('p', { class: 'page-note', hidden: true });
  const footerHost = el('div', { class: 'table-footer', hidden: true });
  root.replaceChildren(
    el('div', { class: 'apps' }, [
      el('p', {
        class: 'page-note',
        text: "Jobs the tool skipped, and why: one row for each job, however many times its site lists it. Open a job, apply on its page, then mark it applied: the tool will never apply to it. Discard a job you do not want, the same way. Tick several to mark or discard them together. Jobs a dry run would have applied to are not listed, since a live run applies to those itself.",
      }),
      companySiteNote,
      el('div', { class: 'toolbar' }, [stateRow, el('div', { class: 'toolbar__search', role: 'search' }, [icon('search'), search]), scoreFilter.root, summary]),
      reasonHost,
      appliedHost,
      note,
      el('div', { class: 'table-card' }, [table.element, footerHost]),
    ]),
  );

  function renderStates() {
    for (const [key, { control, count }] of stateButtons) {
      control.setAttribute('aria-pressed', String(address.view.status === key));
      count.textContent = number(data.counts[key] ?? 0);
    }
  }

  function renderReasons() {
    const current = address.view.reason;
    const total = data.reasons.reduce((sum, entry) => sum + entry.count, 0);
    const entries = [{ key: null, label: 'All reasons', count: total }, ...data.reasons.map((entry) => ({ key: entry.key, label: reasonLabel(entry.key), count: entry.count }))];
    // A reason that is asked for but has no job here still gets its button, so it can be turned off.
    if (current !== null && !data.reasons.some((entry) => entry.key === current)) entries.push({ key: current, label: reasonLabel(current), count: 0 });
    keepFocus(reasonHost, () =>
      reasonHost.replaceChildren(
        ...entries.map((entry) =>
          el(
            'button',
            {
              type: 'button',
              class: 'segmented__btn',
              'aria-pressed': String(entry.key === current),
              on: { click: () => address.set({ reason: entry.key, page: 1 }) },
            },
            [el('span', { text: entry.label }), el('span', { class: 'segmented__count', text: number(entry.count) })],
          ),
        ),
      ),
    );
    reasonHost.hidden = entries.length <= 1 && current === null;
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
    const { status, reason, q, ai } = address.view;
    const range = state.get('range');
    const everything = data.counts.pending + data.counts.applied + (data.counts.discarded ?? 0);
    if (q !== '' || reason !== null || ai !== null) {
      const clear = () => {
        search.value = '';
        address.set({ q: '', reason: null, ai: null, page: 1 });
      };
      const which = status;
      let what = 'No ' + which + ' job has an AI score that fits this filter';
      if (q !== '') what = 'No skipped job matches ' + quoted(q);
      else if (reason !== null) what = 'No ' + which + ' job was skipped for this reason';
      const text = ai === null ? 'Clear the search and the reason to see every skipped job.' : 'Clear the search, the reason, and the AI score to see every skipped job.';
      return emptyState({ icon: 'search', title: what, text, actions: [button({ text: 'Clear filters', variant: 'primary', onClick: clear })] });
    }
    if (status === 'discarded') {
      return emptyState({
        icon: 'skipped',
        title: 'No job discarded ' + (range.preset === 'all' ? 'yet' : rangePhrase(range)),
        text: 'Discard a pending job you do not want: it leaves Pending, the tool never applies to it, and it shows here for Put back.',
      });
    }
    if (status === 'applied') {
      return emptyState({
        icon: 'check',
        title: 'Nothing applied to by hand ' + (range.preset === 'all' ? 'yet' : rangePhrase(range)),
        text: 'Open a pending job, apply on its page or anywhere else, then press Mark applied.',
      });
    }
    if (everything === 0 && range.preset !== 'all') {
      return emptyState({
        icon: 'skipped',
        title: 'Nothing skipped ' + rangePhrase(range),
        text: 'Look further back to see older skipped jobs.',
        actions: [button({ text: 'Show all time', variant: 'primary', onClick: () => state.set('range', { preset: 'all', from: null, to: null }) })],
      });
    }
    return emptyState({
      icon: 'skipped',
      title: everything === 0 ? 'Nothing skipped yet' : 'Every skipped job is applied to',
      text:
        everything === 0
          ? ['Jobs the tool skips show here with their link, so you can apply to them yourself. Run ', ...runCommands(), ' from the project folder.']
          : 'Nothing is left to apply to by hand in this period.',
    });
  }

  /** What the list is asked for, without its page: the filters of the view, the date range, and the site. */
  function listParams(view) {
    const bounds = scoreBounds(view.ai);
    return {
      ...rangeParams(),
      ...siteParams(),
      state: view.status,
      reason: view.reason ?? undefined,
      search: view.q || undefined,
      scoreMin: bounds.min,
      scoreMax: bounds.max,
      scored: bounds.scored === undefined ? undefined : bounds.scored ? 'yes' : 'no',
      sort: view.sort,
      dir: view.dir,
    };
  }

  async function load({ quiet = false } = {}) {
    if (signal.aborted) return;
    const view = address.view;
    queryKey = keyOf(view);
    const limited = Object.keys(rangeParams()).length > 0;
    note.textContent = limited ? 'Date range: ' + rangeLabel(state.get('range')) + '. Jobs skipped in that period.' : 'All time.';
    if (!quiet || !loaded) table.setLoading(SKELETON_ROWS);
    try {
      const params = { ...listParams(view), page: view.page, pageSize: view.pageSize };
      const result = await loader.run((s) => api.get('/api/skipped', params, { signal: s }));
      if (result === null) return;
      data = result.value;
      loaded = true;
      if (Number.isInteger(data.aiMinScore)) minScore = data.aiMinScore;
      companySiteNote.replaceChildren(...companySiteLine(data.companySiteScored));
      companySiteNote.hidden = false;
      renderScoreFilter();
      // A page past the end, after jobs moved to Applied, goes back to the last page that has rows.
      const lastPage = Math.max(1, Math.ceil(data.total / data.pageSize));
      if (data.total > 0 && view.page > lastPage) {
        address.set({ page: lastPage }, { replace: true });
        return;
      }
      renderStates();
      renderReasons();
      const words = {
        pending: ['job to apply to', 'jobs to apply to'],
        applied: ['job applied to', 'jobs applied to'],
        discarded: ['job discarded', 'jobs discarded'],
      }[view.status];
      summary.textContent = plural(data.total, words[0], words[1]);
      // The selection is of this query: a change of the view, the filters, the sort, the range, or the site clears it; paging keeps it.
      table.setQueryKey(JSON.stringify([view.status, view.reason, view.q, view.ai, view.sort, view.dir, rangeParams(), siteParams()]));
      if (data.rows.length > 0) table.setRows(data.rows);
      else table.setMessage(emptyMessage());
      renderFooter();
    } catch (error) {
      if (quiet && loaded) return;
      loaded = false;
      summary.textContent = '';
      footerHost.hidden = true;
      table.setMessage(errorCard({ title: 'Could not load the skipped jobs', message: error.message, onRetry: () => load() }));
    }
  }

  state.subscribe('range', () => (address.view.page > 1 ? address.set({ page: 1 }, { replace: true }) : load()), { signal });
  state.subscribe('site', () => (address.view.page > 1 ? address.set({ page: 1 }, { replace: true }) : load()), { signal });
  ctx.onDataChanged(() => load({ quiet: true }));
  renderStates();
  renderScoreFilter();
  void load();
  panel.sync(address.view.open, 'initial');

  return {
    update(route) {
      address.sync(route);
    },
    unmount() {
      table.destroy();
    },
  };
}
