// The Sync control in the top bar: a button that opens a small menu (each site that has a sync, and All sites), the "synced 12
// min ago" caption, the run indicators (one per running site), and the polling behind them. Every 10 seconds the page reads the
// overview (with no date range, for the site the switch shows) for the totals the sidebar shows, the last sync, and which sites
// have a run in progress. Each site syncs in its own saved browser, so a site's sync waits only for that site's run, and two
// sites can sync at once. A sync that was started polls its status every 2 seconds until it ends.

import { api } from '../api.js';
import { el, icon, srOnly } from '../dom.js';
import { exactTime, plural, relativeTime } from '../format.js';
import { siteName, siteShort, sites } from '../sites.js';
import { emit, siteParams, state } from '../state.js';
import { closePopover, togglePopover } from './popover.js';
import { toast } from './toast.js';

const SUMMARY_MS = 10_000;
const STATUS_MS = 2_000;
const CAPTION_MS = 30_000;
const MAX_CHANGES_SHOWN = 3;
const ARROW = '\u2192';
const SYNCING = 'Syncing\u2026';

/** The sites the Sync menu offers: those the site list says have a sync. */
export const syncSites = () => sites().filter((site) => site.syncs !== false).map((site) => site.id);

const runningWarning = (name) => `A ${name} run is in progress. Sync ${name} after it finishes: both would use the same saved browser.`;

export function createSyncControls() {
  const caption = el('span', { class: 'sync__caption', text: 'checking\u2026' });
  const syncIcon = icon('sync');
  const label = el('span', { text: 'Sync' });
  const button = el(
    'button',
    {
      type: 'button',
      class: 'btn btn--sm',
      'aria-haspopup': 'dialog',
      'aria-expanded': 'false',
      title: 'Pull the latest statuses from one site or from every site. A browser window opens for a few seconds for each.',
    },
    [syncIcon, label, icon('chevron', { className: 'sync__chevron' })],
  );
  const root = el('div', { class: 'sync' }, [caption, button]);
  const indicator = el('div', { class: 'run-indicators', 'aria-live': 'polite', 'aria-atomic': 'true' });

  let summary = null;
  let unreachable = 0;
  /** The sites whose sync is running now. */
  const syncing = new Set();
  const watchers = new Set();
  let statusTimer = 0;
  /** The "Syncing with <Site>" notice of each site whose sync is running. */
  const notices = new Map();

  /** The runs in progress, one per site at most. An older server names only Naukri's. */
  const runsOf = (overview) => overview.runsInProgress ?? (overview.runInProgress ? [{ ...overview.runInProgress, site: 'naukri' }] : []);
  const siteRunning = (site) => (summary?.runsInProgress ?? []).some((run) => run.site === site);
  const available = (site) => !syncing.has(site) && !siteRunning(site);

  function renderCaption() {
    if (unreachable >= 2) {
      caption.textContent = 'server not responding';
      caption.title = 'The dashboard server did not answer the last two checks.';
    } else if (summary?.lastSync) {
      caption.textContent = `synced ${relativeTime(summary.lastSync.at)}`;
      caption.title = `Last sync: ${exactTime(summary.lastSync.at)}`;
    } else if (summary) {
      caption.textContent = 'never synced';
      caption.title = 'No sync has been recorded yet.';
    }
  }

  function renderIndicator() {
    const runs = summary?.runsInProgress ?? [];
    indicator.replaceChildren(
      ...runs.map((run) => {
        // The day's limit for the site, when it is known: the bar is today's live applications against it.
        const today = (summary?.today ?? []).find((entry) => entry.site === run.site);
        const bar = today && today.cap > 0 ? el('span', { class: 'run-indicator__bar', 'aria-hidden': 'true' }, el('span')) : null;
        if (bar) bar.firstChild.style.width = `${Math.min(100, (today.made / today.cap) * 100)}%`;
        const card = el('span', { class: `run-indicator run-indicator--${run.site}`, 'data-active': 'true', title: `Run ${run.runId}, last seen ${relativeTime(run.lastHeartbeat)}` }, [
          el('span', { class: 'pulse-dot' }),
          // The site's short label, which the collapsed sidebar shows in place of the sentence, so the site is never told by colour alone.
          el('span', { class: 'run-indicator__short', 'aria-hidden': 'true', text: siteShort(run.site) }),
          el('span', { class: 'run-indicator__text' }, [
            el('span', { class: 'run-indicator__name' }, [siteName(run.site), srOnly(' run going')]),
            el('span', { class: 'run-indicator__count', text: `${run.applied} sent` }),
          ]),
          bar,
        ]);
        card.style.setProperty('--run-site', `var(--site-${run.site})`);
        return card;
      }),
    );
  }

  function renderButton() {
    const on = syncing.size > 0;
    label.textContent = on ? SYNCING : 'Sync';
    syncIcon.classList.toggle('icon--spin', on);
  }

  function setSyncing(site, on) {
    if (on) syncing.add(site);
    else syncing.delete(site);
    renderButton();
    for (const watcher of [...watchers]) watcher();
  }

  // What a poll says that is the same whatever site it was read for (the last sync, the runs going), and what is the site's own
  // (its counts). The counts of two polls are compared only when both are of the same site, so a site switch is not a change.
  const sharedFacts = (next) => `${next.lastSync?.at ?? ''}|${(next.runsInProgress ?? []).map((run) => `${run.site}:${run.applied}`).join(',')}`;
  const siteFacts = (next) => `${next.applications}|${next.skippedPending}`;

  async function refresh() {
    const site = state.get('site');
    try {
      const overview = await api.get('/api/overview', siteParams(site));
      // The switch moved while this was asked: the poll it started is for the site shown now, and this answer is dropped.
      if (site !== state.get('site')) return;
      const next = {
        site,
        applications: overview.kpis.applications.value,
        attention: overview.kpis.attention.value,
        skippedPending: overview.skippedPending ?? 0,
        runInProgress: overview.runInProgress,
        runsInProgress: runsOf(overview),
        lastSync: overview.lastSync,
        today: overview.today ?? [],
      };
      const changed =
        summary !== null && (sharedFacts(summary) !== sharedFacts(next) || (summary.site === next.site && siteFacts(summary) !== siteFacts(next)));
      summary = next;
      unreachable = 0;
      renderCaption();
      renderIndicator();
      for (const watcher of [...watchers]) watcher();
      emit('summary', summary);
      if (changed) emit('data-changed', { reason: 'summary' });
    } catch {
      unreachable += 1;
      renderCaption();
    }
  }

  function finish(site, status) {
    notices.get(site)?.dismiss();
    notices.delete(site);
    setSyncing(site, false);
    const name = siteName(site);
    if (status.error) {
      toast({ tone: 'danger', title: `${name} sync failed`, message: status.error, duration: 10_000 });
    } else if (status.summary) {
      const { applications, recruiterActions, changed } = status.summary;
      const lines = changed.slice(0, MAX_CHANGES_SHOWN).map((change) => `${change.title} at ${change.company}: ${change.from ?? 'new'} ${ARROW} ${change.to ?? 'unknown'}`);
      if (changed.length > MAX_CHANGES_SHOWN) lines.push(`and ${changed.length - MAX_CHANGES_SHOWN} more`);
      toast({
        tone: 'ok',
        title: `${name} sync finished`,
        message: `${plural(applications, 'application')} on ${name}, ${recruiterActions} with a recruiter action, ${plural(changed.length, 'status change')} since the last sync.`,
        lines,
        duration: 10_000,
      });
    }
    if (syncing.size === 0) void refresh().then(() => emit('data-changed', { reason: 'sync' }));
  }

  // One loop polls every site that is syncing: a second start while a round is going waits for that round, so a site's
  // end is seen once (two loops could each finish it and show its message twice).
  let polling = false;
  async function pollStatus() {
    if (polling) return;
    polling = true;
    window.clearTimeout(statusTimer);
    try {
      for (const site of [...syncing]) {
        try {
          const status = await api.get('/api/sync/status', { site });
          if (!syncing.has(site)) continue;
          if (!status.running) {
            finish(site, status);
            continue;
          }
          if (!notices.has(site) && status.message) notices.set(site, toast({ tone: 'info', title: `Syncing with ${siteName(site)}`, message: status.message, sticky: true }));
        } catch {
          // A missed answer is tried again; a server that is really gone shows in the caption.
        }
      }
    } finally {
      polling = false;
    }
    if (syncing.size > 0) statusTimer = window.setTimeout(pollStatus, STATUS_MS);
  }

  async function startOne(site) {
    if (syncing.has(site)) return;
    const name = siteName(site);
    // The server refuses it too; saying so here saves a request that is certain to fail.
    if (siteRunning(site)) {
      toast.warn(runningWarning(name));
      return;
    }
    setSyncing(site, true);
    try {
      await api.post('/api/sync', { site });
    } catch (error) {
      const alreadyRunning = error.status === 409 && error.data?.running === true && error.data?.runInProgress !== true;
      if (!alreadyRunning) {
        setSyncing(site, false);
        if (error.status === 409) toast.warn(runningWarning(name));
        else toast.error(error.message);
        return;
      }
    }
    void pollStatus();
  }

  /** Starts one site's sync, or, with 'all' (the default), the sync of every site that has one. */
  async function start(site = 'all') {
    const targets = site === 'all' ? syncSites() : [site];
    await Promise.all(targets.map((target) => startOne(target)));
  }

  function menuContent() {
    const choose = (site) => {
      closePopover();
      void start(site);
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
    const list = syncSites();
    const item = (site, text) => {
      const one = site !== 'all';
      const disabled = one ? !available(site) : !list.some(available);
      const note = one && siteRunning(site) ? 'a run is going' : one && syncing.has(site) ? 'syncing' : null;
      return el('button', { type: 'button', class: 'menu-item', disabled, on: { click: () => choose(site) } }, [
        el('span', { class: 'menu-item__gap' }),
        el('span', { text }),
        note ? el('span', { class: 'menu-item__note', text: note }) : null,
      ]);
    };
    return el('div', { class: 'popover__body', role: 'group', 'aria-label': 'Sync', on: { keydown: arrows } }, [
      el('p', { class: 'menu__label', text: 'Sync statuses from' }),
      list.map((site) => item(site, siteName(site))),
      list.length > 1 ? [el('div', { class: 'menu__rule' }), item('all', 'All sites')] : null,
    ]);
  }

  button.addEventListener('click', () => togglePopover(button, menuContent, { label: 'Sync', align: 'start' }));

  // A sync started elsewhere (another tab) is picked up on load.
  for (const site of syncSites()) {
    api
      .get('/api/sync/status', { site })
      .then((status) => {
        if (status.running) {
          setSyncing(site, true);
          void pollStatus();
        }
      })
      .catch(() => {});
  }

  const summaryTimer = window.setInterval(() => {
    if (!document.hidden) void refresh();
  }, SUMMARY_MS);
  // The sidebar's counts follow the site switch.
  state.subscribe('site', () => void refresh());
  const captionTimer = window.setInterval(renderCaption, CAPTION_MS);
  document.addEventListener('visibilitychange', () => {
    if (!document.hidden) void refresh();
  });
  void refresh();

  return {
    root,
    indicator,
    start,
    refresh,
    /** The newest poll, with the site it was read for (`site`): its counts are that site's, or every site's under 'all'. */
    summary: () => summary,
    /** Whether a sync is running now: the given site's, or any site's. */
    syncing: (site) => (site === undefined ? syncing.size > 0 : syncing.has(site)),
    /** Whether a run of the site is going now, by the last overview read. */
    running: (site) => siteRunning(site),
    /** Calls `watcher()` whenever a sync starts or ends, or the runs change, until `signal` aborts. Pages with a Sync button use it. */
    watch(watcher, { signal } = {}) {
      watchers.add(watcher);
      signal?.addEventListener('abort', () => watchers.delete(watcher), { once: true });
    },
    destroy() {
      window.clearInterval(summaryTimer);
      window.clearInterval(captionTimer);
      window.clearTimeout(statusTimer);
    },
  };
}
