// The detail panel of one application: a header (title, company, location, a link to the job, a star, close) over four tabs:
// Overview, Questions and answers, Timeline, and Notes. `openApplicationPanel` opens it and `show(id)` fills it; a change made in
// the panel is reported through `onChanged(row)` so the table behind it can show the same row. The Overview's Job description
// section asks for the job's kept description only when it is opened.

import { api, createLoader, flagAnswer, isAbort, saveAnnotation } from '../api.js';
import { el, externalLink, fill, icon, isHttps } from '../dom.js';
import { siteName } from '../sites.js';
import { notesSection } from './application-notes.js';
import { descriptionSection, overviewSection, qaSection, timelineSection } from './application-sections.js';
import { monogram, scoreChip, siteChip, stageChip } from './chip.js';
import { iconButton } from './controls.js';
import { emptyState, errorCard } from './empty.js';
import { createTabs, openPanel } from './panel.js';
import { skeleton, skeletonLines } from './skeleton.js';
import { toast } from './toast.js';

const SKILLS_TTL_MS = 60_000;
let skills = { at: 0, promise: null };

/** The skills the profile lists, read at most once a minute. A profile that cannot be read gives none. */
function profileSkills() {
  if (skills.promise === null || Date.now() - skills.at > SKILLS_TTL_MS) {
    skills = { at: Date.now(), promise: api.get('/api/visibility').then((visibility) => visibility.profileSkills ?? []).catch(() => []) };
  }
  return skills.promise;
}

const detailPath = (id) => `/api/applications/${encodeURIComponent(id)}`;

/** The annotation the API returns, in the shape a row carries, or null when it holds nothing. */
function rowAnnotation(view) {
  const { stage, note, tags, followUpAt, starred } = view;
  const empty = stage === null && note === null && tags.length === 0 && followUpAt === null && !starred;
  return empty ? null : { stage, note, tags, followUpAt, starred };
}

export function openApplicationPanel({ id, onChanged, onLoaded, onClose }) {
  const loader = createLoader();
  // The Job description section's request, for the application shown: cancelled when the panel closes or shows another one.
  let descriptionRequest = null;
  const cancelDescription = () => {
    descriptionRequest?.abort();
    descriptionRequest = null;
  };
  const panel = openPanel({
    label: 'Application details',
    onClose: () => {
      loader.cancel();
      cancelDescription();
      onClose?.();
    },
  });
  let currentId = id;
  let detail = null;
  let tabs = null;
  let notes = null;
  let selectedTab = 'overview';

  const closeButton = () => iconButton({ iconName: 'close', label: 'Close panel', onClick: () => panel.close() });

  function renderLoading() {
    panel.header.replaceChildren(
      el('div', { class: 'panel__heading' }, [
        el('div', { class: 'panel__titles' }, [skeleton({ width: '70%', height: 22 }), el('div', { style: { marginTop: '8px' } }, skeleton({ width: '45%', height: 14 }))]),
        el('div', { class: 'panel__actions' }, closeButton()),
      ]),
      el('div', { style: { height: '48px' } }),
    );
    panel.body.replaceChildren(skeletonLines(8, { height: 16, gap: 12 }));
    panel.setLabel('Application details, loading');
  }

  function renderFailure(error) {
    panel.header.replaceChildren(el('div', { class: 'panel__heading' }, [el('div', { class: 'panel__titles' }, el('h2', { class: 'panel__title', text: 'Application' })), el('div', { class: 'panel__actions' }, closeButton())]), el('div', { style: { height: '16px' } }));
    const missing = error.status === 404;
    panel.body.replaceChildren(
      missing
        ? emptyState({ icon: 'search', title: 'This application is not in the data any more', text: 'It may have been removed from the data folder. Close the panel to go back to the list.' })
        : errorCard({ title: 'Could not load this application', message: error.message, onRetry: () => void show(currentId) }),
    );
  }

  async function save(patch) {
    const applicationId = detail.row.id;
    const view = await saveAnnotation(applicationId, patch);
    if (detail?.row.id !== applicationId) return;
    detail.row.annotation = rowAnnotation(view);
    try {
      const fresh = await api.get(detailPath(applicationId));
      if (detail?.row.id === applicationId) detail = fresh;
    } catch {
      // The change is saved; the page is brought up to date the next time it is read.
    }
    refresh();
    onChanged?.(detail.row);
  }

  async function toggleStar() {
    const next = detail.row.annotation?.starred !== true;
    try {
      await save({ starred: next });
      toast.ok(next ? 'Starred.' : 'Star removed.');
    } catch (error) {
      toast.error(error.message);
      updateHeader();
    }
  }

  // The header is built once for a detail and then updated in place, so a button in it keeps keyboard focus when something changes.
  let headerParts = null;

  function buildHeader() {
    const { row } = detail;
    const star = iconButton({ iconName: 'star', label: 'Star this application', pressed: false, className: 'icon-btn--star', onClick: toggleStar });
    const site = siteName(row.portal);
    const link = isHttps(row.url)
      ? externalLink(row.url, icon('external'), { class: 'icon-btn', 'aria-label': `Open on ${site} (opens in a new tab)`, title: `Open on ${site}` })
      : null;
    const title = el('h2', { class: 'panel__title' });
    const subtitle = el('p', { class: 'panel__subtitle' });
    // The marks above the title: the site, and the stage, which a save in the panel can change (updateHeader draws it again).
    const marks = el('div', { class: 'panel__site' });
    // The AI's score as the large ring, beside the title, for a job a run scored.
    const score = el('div', { class: 'panel__score' });
    headerParts = { star, title, subtitle, marks, score };
    panel.header.replaceChildren(
      el('div', { class: 'panel__heading' }, [
        el('span', { class: 'panel__mono' }, monogram(row.company, { large: true })),
        el('div', { class: 'panel__titles' }, [marks, title, subtitle]),
        score,
        el('div', { class: 'panel__actions' }, [star, link, closeButton()]),
      ]),
      tabs.list,
    );
    updateHeader();
  }

  function updateHeader() {
    const { row } = detail;
    const starred = row.annotation?.starred === true;
    const label = starred ? 'Remove star' : 'Star this application';
    headerParts.star.setAttribute('aria-pressed', String(starred));
    headerParts.star.setAttribute('aria-label', label);
    headerParts.star.title = label;
    const text = row.title || 'Untitled job';
    const place = [row.company, row.location].filter(Boolean).join(' \u00b7 ');
    headerParts.title.textContent = text;
    headerParts.title.title = text;
    headerParts.subtitle.textContent = place;
    headerParts.subtitle.title = place;
    headerParts.marks.replaceChildren(siteChip(row.portal), stageChip(row.stage, { manual: row.annotation?.stage != null }));
    const minScore = Number.isInteger(detail.aiMinScore) ? detail.aiMinScore : null;
    headerParts.score.replaceChildren(...(detail.match ? [scoreChip(detail.match, minScore, { size: 'lg' })] : []));
    headerParts.score.hidden = !detail.match;
    panel.setLabel(`${text} at ${row.company || 'an unknown company'}`);
  }

  let skillList = [];
  // The Job description section of the application shown: made once for it, so a save that draws the Overview again keeps it
  // open, with the text it read.
  let description = null;

  const overview = () => overviewSection(detail, skillList, { description });

  function refresh() {
    updateHeader();
    fill(tabs.panels.get('overview'), overview());
    notes.sync(detail);
  }

  async function onFlag(item, wrong) {
    try {
      await flagAnswer(detail.row.id, item.questionKey, wrong);
      item.flaggedWrong = wrong;
      toast.ok(wrong ? 'Marked as wrong. The next run will not reuse this answer.' : 'The flag was removed.');
    } catch (error) {
      toast.error(error.message);
      throw error;
    }
  }

  function render() {
    const count = detail.qa.length;
    tabs = createTabs({
      label: 'Application sections',
      selected: selectedTab,
      onSelect: (tab) => {
        selectedTab = tab;
      },
      tabs: [
        { id: 'overview', label: 'Overview' },
        { id: 'qa', label: 'Questions and answers', badge: count > 0 ? String(count) : undefined },
        { id: 'timeline', label: 'Timeline' },
        { id: 'notes', label: 'Notes' },
      ],
    });
    buildHeader();
    cancelDescription();
    descriptionRequest = new AbortController();
    description = descriptionSection(detail.row.id, { signal: descriptionRequest.signal });
    fill(tabs.panels.get('overview'), overview());
    fill(tabs.panels.get('qa'), qaSection(detail, { onFlag }));
    fill(tabs.panels.get('timeline'), timelineSection(detail));
    notes = notesSection(detail, { save });
    fill(tabs.panels.get('notes'), notes.node);
    panel.body.replaceChildren(...tabs.panels.values());
  }

  async function show(nextId) {
    // A note being typed is saved by its blur, before the panel shows another application.
    const focused = document.activeElement;
    if (focused instanceof HTMLElement && focused !== panel.panel && panel.panel.contains(focused)) focused.blur();
    if (nextId !== currentId) selectedTab = 'overview';
    currentId = nextId;
    // The section of the application shown until now leaves with it, and its request is cancelled.
    cancelDescription();
    renderLoading();
    try {
      const [result, list] = await Promise.all([loader.run((signal) => api.get(detailPath(nextId), undefined, { signal })), profileSkills()]);
      if (result === null) return;
      detail = result.value;
      skillList = list;
      render();
      onLoaded?.(detail);
    } catch (error) {
      if (!isAbort(error)) renderFailure(error);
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
