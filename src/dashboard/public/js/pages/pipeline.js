// The pipeline: every tracked application as a card in the column of its stage, Applied through Offer, then Rejected and Withdrawn
// as muted columns that start collapsed. A card's menu moves it to another stage (the owner's own stage is saved and the board is
// drawn again from the server's answer). The detail panel opens over the board, and the open application is in the address. A
// card shows the AI's score of the job when a run scored it, beside Naukri's own match.

import { api, createLoader, saveAnnotation, saveAnnotations } from '../api.js';
import { bindAddress, listOfQuery } from '../address.js';
import { loadTrackedApplications } from '../applications-data.js';
import { createBatchBar } from '../components/batch-bar.js';
import { chip, matchBar, monogram, scoreChip, siteChip, stageLabel, STAGE_LABELS } from '../components/chip.js';
import { iconButton } from '../components/controls.js';
import { Selection } from '../components/selection.js';
import { emptyState, errorCard, runCommands } from '../components/empty.js';
import { createPanelLink } from '../components/panel-link.js';
import { closePopover, togglePopover } from '../components/popover.js';
import { skeleton } from '../components/skeleton.js';
import { toast } from '../components/toast.js';
import { el, icon, isTypingTarget } from '../dom.js';
import { exactTime, NO_VALUE, plural, relativeTime } from '../format.js';
import { siteName } from '../sites.js';
import { detailHref } from '../router.js';
import { siteParams, state } from '../state.js';

const STAGES = ['applied', 'viewed', 'shortlisted', 'interview', 'offer', 'rejected', 'withdrawn'];
const MUTED = ['rejected', 'withdrawn'];
const SKELETON_CARDS = { applied: 3, viewed: 2, shortlisted: 1, interview: 1, offer: 1 };
const MIDDLE_DOT = ' \xb7 ';
const REFRESH_RETRY_MS = 1500;

/** The column a row belongs in. An outcome the tool could not confirm waits in Applied, marked as unknown. */
const columnOf = (row) => (STAGES.includes(row.stage) ? row.stage : 'applied');

/** "applied 3 d ago", or a plain word when the time is missing. */
function appliedText(time) {
  const ago = relativeTime(time);
  return ago === NO_VALUE ? 'applied at an unknown time' : 'applied ' + ago;
}

export function mount(root, ctx) {
  const { signal } = ctx;
  const loader = createLoader(signal);
  let rows = [];
  // AI_MATCH_MIN_SCORE, from the list's answer, which each card's AI score is toned against.
  let minScore = null;
  let loaded = false;
  let currentId = null;
  let renderedExpand = null;
  // The card being dragged ({ id, from }), or null; it never outlives a redraw of the board.
  let drag = null;
  // The cards ticked, by application id. The board is every application at once, so there is no paging and no "all that match".
  const selection = new Selection();

  const address = bindAddress(ctx, {
    site: true,
    read: (query) => ({
      expand: MUTED.filter((stage) => listOfQuery(query, 'expand').includes(stage)),
      open: query.get('open') || null,
    }),
    write: (view) => ({ expand: view.expand, open: view.open ?? undefined }),
    onView: (view, source) => {
      if (view.expand.join() !== renderedExpand && loaded && rows.length > 0) renderBoard();
      panel.sync(view.open, source);
    },
  });
  const panel = createPanelLink(ctx, address, {
    onChanged: (row) => replaceRow(row),
    // A save made in the panel draws the board again, so the card the panel was opened from may be a new one: focus goes to that.
    onClosed: (id) => {
      const active = document.activeElement;
      if (id !== null && (!active || active === document.body || document.querySelector('.panel')?.contains(active))) focusNear(id);
    },
  });

  const note = el('p', { class: 'page-note' });
  const count = el('span', { class: 'page-note', 'aria-live': 'polite' });
  const host = el('div');
  root.replaceChildren(el('div', { class: 'page-head' }, [note, count]), host);

  // ------------------------------------------------------------------------------------------------ cards

  async function refreshRow(id, focus) {
    try {
      const detail = await api.get(`/api/applications/${encodeURIComponent(id)}`);
      replaceRow(detail.row, focus);
    } catch {
      // The next load brings the board up to date.
    }
  }

  async function toggleStar(row) {
    const next = row.annotation?.starred !== true;
    try {
      await saveAnnotation(row.id, { starred: next });
      toast.ok(next ? `Starred ${row.title}.` : `Removed the star from ${row.title}.`);
    } catch (error) {
      toast.error(error.message);
    }
    await refreshRow(row.id, 'star');
  }

  async function move(row, stage) {
    const title = row.title || 'Untitled job';
    try {
      await saveAnnotation(row.id, { stage });
      const detail = await api.get(`/api/applications/${encodeURIComponent(row.id)}`);
      replaceRow(detail.row, 'card');
      const now = stageLabel(detail.row.stage);
      toast.ok(stage === null ? `${title}: the stage is automatic again (${now}).` : `Moved ${title} to ${now}.`);
      return true;
    } catch (error) {
      toast.error(error.message);
      return false;
    }
  }

  function menuContent(row) {
    // The stage the card has now cannot be chosen again. An outcome that could not be confirmed has none of the seven, so the person
    // who has checked on the site can choose Applied to say so.
    const here = row.stage;
    const manual = row.annotation?.stage != null;
    const choose = (stage) => {
      closePopover();
      void move(row, stage);
    };
    // Up and Down (and Home and End) move between the choices that can be taken, as in any menu; Tab still works.
    const arrows = (event) => {
      const keys = { ArrowDown: 1, ArrowUp: -1, Home: 'first', End: 'last' };
      if (!(event.key in keys) || event.ctrlKey || event.metaKey || event.altKey) return;
      const choices = [...event.currentTarget.querySelectorAll('.menu-item:not(:disabled)')];
      if (choices.length === 0) return;
      event.preventDefault();
      const step = keys[event.key];
      const at = choices.indexOf(document.activeElement);
      const next = step === 'first' ? 0 : step === 'last' ? choices.length - 1 : (at + step + choices.length) % choices.length;
      choices[next].focus();
    };
    return el('div', { class: 'popover__body', role: 'group', 'aria-label': 'Move to a stage', on: { keydown: arrows } }, [
      el('p', { class: 'menu__label', text: 'Move to' }),
      STAGES.map((stage) =>
        el('button', { type: 'button', class: 'menu-item', disabled: stage === here, 'aria-current': stage === here ? 'true' : undefined, on: { click: () => choose(stage) } }, [
          stage === here ? icon('check') : el('span', { class: 'menu-item__gap' }),
          el('span', { text: STAGE_LABELS[stage] }),
        ]),
      ),
      manual
        ? [el('div', { class: 'menu__rule' }), el('button', { type: 'button', class: 'menu-item', on: { click: () => choose(null) } }, [el('span', { class: 'menu-item__gap' }), el('span', { text: 'Reset to automatic' })])]
        : null,
    ]);
  }

  function card(row) {
    const title = row.title || 'Untitled job';
    const stage = columnOf(row);
    const starred = row.annotation?.starred === true;
    const link = el('a', {
      class: 'kanban__title',
      href: detailHref(row.id),
      title,
      text: title,
      on: {
        click: (event) => {
          // A click with a modifier is the browser's own (a new tab); a plain one opens the panel over the board.
          if (event.button !== 0 || event.ctrlKey || event.metaKey || event.shiftKey || event.altKey) return;
          event.preventDefault();
          panel.open(row.id);
        },
      },
    });
    const menu = iconButton({ iconName: 'more', label: `Move ${title} to another stage`, small: true, className: 'kanban__menu' });
    menu.setAttribute('aria-haspopup', 'dialog');
    menu.setAttribute('aria-expanded', 'false');
    menu.addEventListener('click', () => togglePopover(menu, () => menuContent(row), { label: `Move ${title}`, align: 'end' }));
    // The card is what is dragged; its link and buttons are not, so a press on them still opens or acts.
    link.draggable = false;
    menu.draggable = false;
    const star = iconButton({
      iconName: 'star',
      label: starred ? `Remove the star from ${title}` : `Star ${title}`,
      pressed: starred,
      small: true,
      className: 'icon-btn--star',
      onClick: () => toggleStar(row),
    });
    star.draggable = false;
    const pick = el('input', {
      type: 'checkbox',
      class: 'kanban__pick',
      'aria-label': 'Select ' + title,
      checked: selection.has(row.id),
      draggable: 'false',
      on: { click: (event) => pickCard(row, event) },
    });

    const naukri = row.naukri;
    const site = row.status;
    const since = site?.at ? MIDDLE_DOT + relativeTime(site.at) : '';
    const status = site?.text ? site.text + since : site ? 'No status yet' : 'Not synced';
    const where = row.company ? ' at ' + row.company : '';
    return el(
      'li',
      {
        class: 'kanban__card',
        tabindex: '-1',
        draggable: 'true',
        'aria-label': title + where + ', ' + stageLabel(stage),
        dataset: { id: row.id },
        'data-selected': selection.has(row.id) ? 'true' : undefined,
        on: {
          click: (event) => {
            if (!event.target.closest('a, button, input')) panel.open(row.id);
          },
        },
      },
      [
        el('div', { class: 'kanban__top' }, [pick, monogram(row.company, { small: true }), link, menu]),
        el('div', { class: 'kanban__sub' }, [el('span', { class: 'kanban__company', title: row.company, text: row.company || NO_VALUE }), siteChip(row.portal), star]),
        el('div', { class: 'kanban__meta' }, [
          row.appliedDateKnown === false
            ? el('span', { title: `${siteName(row.portal)} gives no date for this application. A sync first listed it ${exactTime(row.appliedAt)}.`, text: 'applied, date not known' })
            : el('span', { title: exactTime(row.appliedAt), text: appliedText(row.appliedAt) }),
          naukri?.arsScore === null || naukri?.arsScore === undefined ? null : matchBar(naukri.arsScore),
          row.match ? scoreChip(row.match, minScore) : null,
        ]),
        el('div', { class: 'kanban__status', title: site?.at ? site.text + ', ' + exactTime(site.at) : status, text: status }),
        row.stage === 'unknown'
          ? chip('Outcome unknown', { tone: 'warn', title: `Apply was clicked but no confirmation was seen. Check the application on ${siteName(row.portal)}.` })
          : null,
      ],
    );
  }

  // ------------------------------------------------------------------------------------------------ columns

  function column(stage, list) {
    const muted = MUTED.includes(stage);
    const collapsed = muted && !address.view.expand.includes(stage);
    const name = STAGE_LABELS[stage];
    const bodyId = 'pipeline-' + stage;
    const header = el('header', { class: 'kanban__header' }, [
      el('h2', { class: 'kanban__name', id: bodyId + '-title', text: name }),
      el('span', { class: 'badge', title: plural(list.length, 'application'), text: String(list.length) }),
    ]);
    if (muted) {
      const toggle = iconButton({
        iconName: 'chevron',
        small: true,
        label: collapsed ? 'Show ' + name + ' (' + list.length + ')' : 'Hide ' + name,
        className: 'kanban__toggle',
        onClick: () => {
          const open = address.view.expand;
          address.set({ expand: MUTED.filter((entry) => (entry === stage ? collapsed : open.includes(entry))) }, { replace: true });
        },
      });
      toggle.setAttribute('aria-expanded', String(!collapsed));
      toggle.setAttribute('aria-controls', bodyId);
      header.prepend(toggle);
    }
    const cards = list.length > 0 ? list.map(card) : el('li', { class: 'kanban__empty', text: 'Nothing here' });
    const body = collapsed ? null : el('ul', { class: 'kanban__body', id: bodyId, 'aria-labelledby': bodyId + '-title' }, cards);
    return el('section', { class: ['kanban__column', muted && 'kanban__column--muted', collapsed && 'is-collapsed'], dataset: { stage }, 'aria-labelledby': bodyId + '-title' }, [header, body]);
  }

  const cardById = (id) => [...host.querySelectorAll('.kanban__card')].find((item) => item.dataset.id === id) ?? null;

  // The card with the tab stop: one for the whole board, with its own controls; the arrow keys move it.
  function setCurrent(id) {
    currentId = id;
    for (const item of host.querySelectorAll('.kanban__card')) {
      const on = item.dataset.id === id;
      item.tabIndex = on ? 0 : -1;
      for (const control of item.querySelectorAll('a, button, input')) {
        if (on) control.removeAttribute('tabindex');
        else control.tabIndex = -1;
      }
    }
  }

  function focusCard(id, control = 'card') {
    const item = cardById(id);
    if (item === null) return false;
    setCurrent(id);
    const targets = { card: item, link: item.querySelector('.kanban__title'), menu: item.querySelector('.kanban__menu'), pick: item.querySelector('.kanban__pick'), star: item.querySelector('.icon-btn--star') };
    const target = targets[control] ?? item;
    target.focus({ preventScroll: true });
    target.scrollIntoView({ block: 'nearest', inline: 'nearest' });
    return true;
  }

  /** Focuses a control of a card, or, when its column is collapsed, that column's own button, the nearest place. */
  function focusNear(id, control = 'card') {
    if (focusCard(id, control)) return;
    const row = rows.find((entry) => entry.id === id);
    if (row) host.querySelector('.kanban__column[data-stage="' + columnOf(row) + '"] .kanban__toggle')?.focus({ preventScroll: true });
  }

  function heldFocus() {
    const active = document.activeElement;
    const item = active instanceof HTMLElement ? active.closest('.kanban__card') : null;
    if (item === null || !host.contains(item)) return null;
    let control = 'star';
    if (active === item) control = 'card';
    else if (active.classList.contains('kanban__title')) control = 'link';
    else if (active.classList.contains('kanban__menu')) control = 'menu';
    else if (active.classList.contains('kanban__pick')) control = 'pick';
    return { id: item.dataset.id, control };
  }

  /** Draws the board again. `focus` names a card and a control to focus afterwards; without it, where the person was. */
  function renderBoard({ focus } = {}) {
    renderedExpand = address.view.expand.join();
    // The nodes a drag was on are replaced below, so the drag's state goes with them.
    drag = null;
    const held = heldFocus();
    const groups = new Map(STAGES.map((stage) => [stage, []]));
    for (const row of rows) groups.get(columnOf(row)).push(row);
    const columns = STAGES.map((stage) => column(stage, groups.get(stage)));
    host.replaceChildren(el('div', { class: 'kanban kanban--board', role: 'group', 'aria-label': 'Pipeline board' }, columns));
    setCurrent(cardById(currentId) ? currentId : (host.querySelector('.kanban__card')?.dataset.id ?? null));
    count.textContent = plural(rows.length, 'application');
    const want = focus ?? held;
    if (want) focusNear(want.id, want.control);
  }

  /** Puts a fresh row (from a save, or from the panel) in its place and draws the board. `control` is what to focus on the card after. */
  function replaceRow(row, control) {
    if (!rows.some((entry) => entry.id === row.id)) return;
    rows = rows.map((entry) => (entry.id === row.id ? row : entry));
    selection.refresh(row.id, row);
    renderBoard({ focus: control ? { id: row.id, control } : undefined });
  }

  // ------------------------------------------------------------------------------------------------ selecting

  /** A click on a card's box: Shift extends from the card last ticked to this one, in the order the board reads (column by column). */
  function pickCard(row, event) {
    const on = event.target.checked;
    const order = ordered().flat().map((item) => item.dataset.id);
    const from = selection.anchor === null ? -1 : order.indexOf(selection.anchor);
    const to = order.indexOf(row.id);
    if (event.shiftKey && from !== -1 && to !== -1) {
      const [low, high] = from < to ? [from, to] : [to, from];
      const pairs = order.slice(low, high + 1).map((id) => [id, rows.find((entry) => entry.id === id)]);
      selection.toggleMany(pairs.filter(([, entry]) => entry), on);
    } else {
      selection.toggleMany([[row.id, row]], on);
    }
    selection.anchor = row.id;
  }

  selection.subscribe(() => {
    for (const item of host.querySelectorAll('.kanban__card[data-id]')) {
      const on = selection.has(item.dataset.id);
      item.toggleAttribute('data-selected', on);
      if (on) item.setAttribute('data-selected', 'true');
      const box = item.querySelector('.kanban__pick');
      if (box) box.checked = on;
    }
  });

  // ------------------------------------------------------------------------------------------------ keyboard

  const ordered = () => [...host.querySelectorAll('.kanban__column')].map((section) => [...section.querySelectorAll('.kanban__card')]).filter((cards) => cards.length > 0);

  /** Moves the focus from a card by columns (`dx`) or cards (`dy`). */
  function step(from, dx, dy) {
    const columns = ordered();
    let c = columns.findIndex((cards) => cards.includes(from));
    if (c === -1) return;
    let r = columns[c].indexOf(from);
    if (dy !== 0) r = Math.max(0, Math.min(columns[c].length - 1, r + dy));
    if (dx !== 0) {
      c = Math.max(0, Math.min(columns.length - 1, c + dx));
      r = Math.min(r, columns[c].length - 1);
    }
    focusCard(columns[c][r].dataset.id);
  }

  host.addEventListener('focusin', (event) => {
    const item = event.target.closest?.('.kanban__card');
    if (item && item.dataset.id !== currentId) setCurrent(item.dataset.id);
  });

  host.addEventListener('keydown', (event) => {
    if (event.ctrlKey || event.metaKey || event.altKey || event.defaultPrevented) return;
    const item = event.target.closest?.('.kanban__card');
    // Keys inside a card's own controls belong to the controls.
    if (!item || event.target !== item) return;
    if (event.key === 'Enter') {
      event.preventDefault();
      panel.open(item.dataset.id);
      return;
    }
    if (event.key === 'x') {
      event.preventDefault();
      const row = rows.find((entry) => entry.id === item.dataset.id);
      if (row) selection.toggleMany([[row.id, row]], !selection.has(row.id));
      selection.anchor = item.dataset.id;
      return;
    }
    const by = { ArrowDown: [0, 1], j: [0, 1], ArrowUp: [0, -1], k: [0, -1], ArrowRight: [1, 0], ArrowLeft: [-1, 0] }[event.key];
    if (by) {
      event.preventDefault();
      step(item, by[0], by[1]);
    } else if (event.key === 'Home' || event.key === 'End') {
      event.preventDefault();
      const cards = ordered().find((list) => list.includes(item));
      focusCard((event.key === 'Home' ? cards[0] : cards[cards.length - 1]).dataset.id);
    }
  });

  // ------------------------------------------------------------------------------------------------ drag and drop
  // The browser's own drag and drop, by delegation on the board's host, so a redraw leaves nothing to re-attach. A card dragged over
  // another lane (a collapsed one too) shows a drop slot there; dropping saves the stage as the card's menu does.

  const clearSlots = () => {
    for (const mark of host.querySelectorAll('.kanban__drop')) mark.remove();
    for (const mark of host.querySelectorAll('.is-drop-target')) mark.classList.remove('is-drop-target');
  };
  const clearDrag = () => {
    clearSlots();
    for (const mark of host.querySelectorAll('.kanban__card.is-dragging')) mark.classList.remove('is-dragging');
  };

  function showSlot(lane) {
    if (lane.classList.contains('is-drop-target')) return;
    clearSlots();
    lane.classList.add('is-drop-target');
    const body = lane.querySelector('.kanban__body');
    const slot = el(body ? 'li' : 'div', { class: 'kanban__drop', 'aria-hidden': 'true', text: 'Drop to mark as ' + STAGE_LABELS[lane.dataset.stage].toLowerCase() });
    // At the top of an open lane's list, where it stays in view while the list is scrolled; in a collapsed lane, after its header.
    if (body) body.prepend(slot);
    else lane.append(slot);
  }

  host.addEventListener('dragstart', (event) => {
    const item = event.target instanceof Element ? event.target.closest('.kanban__card[data-id]') : null;
    const row = item ? rows.find((entry) => entry.id === item.dataset.id) : null;
    if (!item || !row || !event.dataTransfer) return;
    event.dataTransfer.setData('text/plain', row.id);
    event.dataTransfer.effectAllowed = 'move';
    drag = { id: row.id, from: columnOf(row) };
    item.classList.add('is-dragging');
  });

  host.addEventListener('dragover', (event) => {
    if (drag === null) return;
    const lane = event.target instanceof Element ? event.target.closest('.kanban__column[data-stage]') : null;
    // Over its own lane, or over nothing, a card cannot be dropped.
    if (!lane || lane.dataset.stage === drag.from) {
      clearSlots();
      return;
    }
    event.preventDefault();
    if (event.dataTransfer) event.dataTransfer.dropEffect = 'move';
    showSlot(lane);
  });

  host.addEventListener('dragleave', (event) => {
    const lane = event.target instanceof Element ? event.target.closest('.kanban__column') : null;
    if (lane && !(event.relatedTarget instanceof Node && lane.contains(event.relatedTarget))) {
      lane.classList.remove('is-drop-target');
      lane.querySelector('.kanban__drop')?.remove();
    }
  });

  host.addEventListener('drop', (event) => {
    if (drag === null) return;
    const lane = event.target instanceof Element ? event.target.closest('.kanban__column[data-stage]') : null;
    const { id, from } = drag;
    drag = null;
    clearDrag();
    if (!lane || lane.dataset.stage === from) return;
    event.preventDefault();
    const stage = lane.dataset.stage;
    const row = rows.find((entry) => entry.id === id);
    if (!row) return;
    void move(row, stage).then((saved) => {
      // A collapsed Rejected or Withdrawn lane opens after the save, so the card can be seen where it went.
      if (saved && MUTED.includes(stage) && !address.view.expand.includes(stage)) {
        address.set({ expand: MUTED.filter((entry) => entry === stage || address.view.expand.includes(entry)) }, { replace: true });
      }
    });
  });

  host.addEventListener('dragend', () => {
    drag = null;
    clearDrag();
  });

  // j and k from anywhere that is not a field move into the board.
  document.addEventListener(
    'keydown',
    (event) => {
      if (event.defaultPrevented || event.ctrlKey || event.metaKey || event.altKey || (event.key !== 'j' && event.key !== 'k')) return;
      if (isTypingTarget(event.target) || host.contains(event.target) || document.querySelector('.panel, .popover')) return;
      const first = currentId ?? host.querySelector('.kanban__card')?.dataset.id;
      if (!first) return;
      event.preventDefault();
      focusCard(first);
    },
    { signal },
  );

  // ------------------------------------------------------------------------------------------------ loading

  function skeletonBoard() {
    const columns = STAGES.map((stage) => {
      const collapsed = MUTED.includes(stage);
      const cards = Array.from({ length: SKELETON_CARDS[stage] ?? 1 }, () =>
        el('div', { class: 'kanban__card kanban__card--skeleton' }, [skeleton({ width: '80%', height: 14 }), skeleton({ width: '50%', height: 12 }), skeleton({ width: '65%', height: 12 })]),
      );
      return el('div', { class: ['kanban__column', collapsed && 'kanban__column--muted is-collapsed'], dataset: { stage } }, [
        el('div', { class: 'kanban__header' }, collapsed ? skeleton({ width: 16, height: 16 }) : skeleton({ width: '60%', height: 14 })),
        collapsed ? null : el('div', { class: 'kanban__body' }, cards),
      ]);
    });
    return el('div', { class: 'kanban kanban--board', 'aria-busy': 'true', 'aria-hidden': 'true' }, columns);
  }

  const NOTE = 'Every application the tool made or a site lists, by stage. The date range does not apply here.';

  async function load({ quiet = false } = {}) {
    if (signal.aborted) return;
    note.textContent = NOTE;
    if (!quiet || !loaded) {
      host.replaceChildren(skeletonBoard());
      count.textContent = '';
    }
    try {
      const result = await loader.run((s) => loadTrackedApplications({ params: siteParams(), signal: s }));
      if (result === null) return;
      rows = result.value.rows;
      // A card that is gone (it left the site's list) is no longer selected; the others are the rows as just read.
      selection.retain(new Set(rows.map((row) => row.id)));
      for (const row of rows) selection.refresh(row.id, row);
      minScore = result.value.aiMinScore;
      loaded = true;
      if (rows.length === 0) {
        count.textContent = '';
        host.replaceChildren(
          el(
            'div',
            { class: 'card' },
            emptyState({
              icon: 'pipeline',
              title: 'Nothing in the pipeline yet',
              text: ['Run ', ...runCommands(), ' from the project folder; each application appears here as it is made.'],
            }),
          ),
        );
        return;
      }
      renderBoard();
      panel.sync(address.view.open, 'initial');
    } catch (error) {
      if (quiet && loaded) return;
      loaded = false;
      count.textContent = '';
      host.replaceChildren(errorCard({ title: 'Could not load the pipeline', message: error.message, onRetry: () => load() }));
    }
  }

  // A refresh waits while a menu or the panel is up, so it never pulls either away.
  let refreshTimer = 0;
  function refreshWhenFree() {
    window.clearTimeout(refreshTimer);
    if (drag !== null || document.querySelector('.popover, .panel')) {
      refreshTimer = window.setTimeout(refreshWhenFree, REFRESH_RETRY_MS);
      return;
    }
    void load({ quiet: true });
  }
  signal.addEventListener('abort', () => window.clearTimeout(refreshTimer), { once: true });
  ctx.onDataChanged(refreshWhenFree);
  state.subscribe(
    'site',
    () => {
      selection.clear();
      void load();
    },
    { signal },
  );

  // The batch bar. Stage, Star, and Unstar change the owner's own annotation of each selected application in one request.
  const AUTO = '__auto';
  const batch = (patch) => (selected) => saveAnnotations(selected.map((row) => row.id), patch, { signal });
  createBatchBar({
    selection,
    signal,
    host: ctx.shell.main,
    noun: 'application',
    nouns: 'applications',
    label: 'Batch actions for the selected cards',
    pageKeys: () => rows.map((row) => row.id),
    getKey: (row) => row.id,
    onDone: () => load({ quiet: true }),
    returnFocus: () => (currentId === null ? undefined : focusNear(currentId)),
    actions: [
      {
        key: 'stage',
        label: 'Set stage',
        kind: 'menu',
        menuLabel: 'Move to',
        choices: () => [...STAGES.map((stage) => ({ value: stage, label: STAGE_LABELS[stage] })), { value: AUTO, label: 'Reset to automatic' }],
        run: (selected, value) => batch({ stage: value === AUTO ? null : value })(selected),
      },
      { key: 'star', label: 'Star', iconName: 'star', run: batch({ starred: true }) },
      { key: 'unstar', label: 'Unstar', run: batch({ starred: false }) },
    ],
  });
  void load();

  return {
    update(route) {
      address.sync(route);
    },
    unmount() {
      closePopover();
      panel.close();
    },
  };
}
