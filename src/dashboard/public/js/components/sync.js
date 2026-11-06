// The Sync button, the "synced 12 min ago" caption, the run indicators (one per running site), and the polling behind them. Every
// 10 seconds the page reads the overview (with no date range, for the site the switch shows) for the totals the sidebar shows,
// the last sync, and which sites have a run in progress. A sync that was started polls the sync status every 2 seconds until
// it ends. The sync is Naukri's: only Naukri has statuses to pull, so the button says so and waits only for a Naukri run.

import { api } from '../api.js';
import { el, icon } from '../dom.js';
import { exactTime, plural, relativeTime } from '../format.js';
import { siteName } from '../sites.js';
import { emit, siteParams, state } from '../state.js';
import { toast } from './toast.js';

const SYNC_SITE = 'naukri';

const SUMMARY_MS = 10_000;
const STATUS_MS = 2_000;
const CAPTION_MS = 30_000;
const MAX_CHANGES_SHOWN = 3;
const ARROW = '\u2192';

export function createSyncControls() {
  const caption = el('span', { class: 'sync__caption', text: 'checking\u2026' });
  const syncIcon = icon('sync');
  const label = el('span', { text: 'Sync Naukri' });
  const button = el(
    'button',
    { type: 'button', class: 'btn', title: 'Pull the latest statuses and profile performance from Naukri. A browser window opens for a few seconds.' },
    [syncIcon, label],
  );
  const root = el('div', { class: 'sync' }, [caption, button]);
  const indicator = el('div', { class: 'run-indicators', 'aria-live': 'polite', 'aria-atomic': 'true' });

  let summary = null;
  let unreachable = 0;
  let syncing = false;
  const watchers = new Set();
  let statusTimer = 0;
  let notice = null;

  /** The runs in progress, one per site at most. An older server names only Naukri's. */
  const runsOf = (overview) => overview.runsInProgress ?? (overview.runInProgress ? [{ ...overview.runInProgress, site: SYNC_SITE }] : []);
  const syncSiteRunning = () => (summary?.runsInProgress ?? []).some((run) => run.site === SYNC_SITE);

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
      ...runs.map((run) =>
        el('span', { class: `run-indicator run-indicator--${run.site}`, 'data-active': 'true', title: `Run ${run.runId}, last seen ${relativeTime(run.lastHeartbeat)}` }, [
          el('span', { class: 'pulse-dot' }),
          el('span', { text: `${siteName(run.site)} running, ${run.applied} applied` }),
        ]),
      ),
    );
    // The Sync button waits only for a Naukri run: both would use Naukri's saved browser.
    button.disabled = syncing || syncSiteRunning();
  }

  function changeSignature(next) {
    const runs = (next.runsInProgress ?? []).map((run) => `${run.site}:${run.applied}`).join(',');
    return `${next.applications}|${next.skippedPending}|${next.lastSync?.at ?? ''}|${runs}`;
  }

  async function refresh() {
    try {
      const overview = await api.get('/api/overview', siteParams());
      const next = {
        applications: overview.kpis.applications.value,
        attention: overview.kpis.attention.value,
        skippedPending: overview.skippedPending ?? 0,
        runInProgress: overview.runInProgress,
        runsInProgress: runsOf(overview),
        lastSync: overview.lastSync,
      };
      const changed = summary !== null && changeSignature(summary) !== changeSignature(next);
      summary = next;
      unreachable = 0;
      renderCaption();
      renderIndicator();
      emit('summary', summary);
      if (changed) emit('data-changed', { reason: 'summary' });
    } catch {
      unreachable += 1;
      renderCaption();
    }
  }

  // A button that is disabled loses keyboard focus, so it is given back when the sync is over, unless focus went somewhere else.
  let regainFocus = false;
  function setSyncing(on) {
    if (on && document.activeElement === button) regainFocus = true;
    syncing = on;
    for (const watcher of [...watchers]) watcher(on);
    button.disabled = on || syncSiteRunning();
    label.textContent = on ? 'Syncing\u2026' : 'Sync Naukri';
    syncIcon.classList.toggle('icon--spin', on);
    if (!on && regainFocus) {
      regainFocus = false;
      if (document.activeElement === document.body) button.focus({ preventScroll: true });
    }
  }

  function finish(status) {
    window.clearTimeout(statusTimer);
    notice?.dismiss();
    notice = null;
    setSyncing(false);
    if (status.error) {
      toast({ tone: 'danger', title: 'Sync failed', message: status.error, duration: 10_000 });
    } else if (status.summary) {
      const { applications, recruiterActions, changed } = status.summary;
      const lines = changed.slice(0, MAX_CHANGES_SHOWN).map((change) => `${change.title} at ${change.company}: ${change.from ?? 'new'} ${ARROW} ${change.to ?? 'unknown'}`);
      if (changed.length > MAX_CHANGES_SHOWN) lines.push(`and ${changed.length - MAX_CHANGES_SHOWN} more`);
      toast({
        tone: 'ok',
        title: 'Sync finished',
        message: `${plural(applications, 'application')} on Naukri, ${recruiterActions} with a recruiter action, ${plural(changed.length, 'status change')} since the last sync.`,
        lines,
        duration: 10_000,
      });
    }
    void refresh().then(() => emit('data-changed', { reason: 'sync' }));
  }

  async function pollStatus() {
    try {
      const status = await api.get('/api/sync/status');
      if (!status.running) {
        finish(status);
        return;
      }
      if (notice === null && status.message) notice = toast({ tone: 'info', title: 'Syncing with Naukri', message: status.message, sticky: true });
    } catch {
      // A missed answer is tried again; a server that is really gone shows in the caption.
    }
    statusTimer = window.setTimeout(pollStatus, STATUS_MS);
  }

  async function start() {
    if (syncing) return;
    // The server refuses it too; saying so here saves a request that is certain to fail.
    if (syncSiteRunning()) {
      toast.warn('A Naukri run is in progress. Sync after it finishes: both would use the same browser profile.');
      return;
    }
    setSyncing(true);
    try {
      await api.post('/api/sync', {});
    } catch (error) {
      const alreadyRunning = error.status === 409 && error.data?.running === true && error.data?.runInProgress !== true;
      if (!alreadyRunning) {
        setSyncing(false);
        if (error.status === 409) {
          toast.warn('A Naukri run is in progress. Sync after it finishes: both would use the same browser profile.');
        } else {
          toast.error(error.message);
        }
        return;
      }
    }
    void pollStatus();
  }

  button.addEventListener('click', start);

  // A sync started elsewhere (another tab) is picked up on load.
  api
    .get('/api/sync/status')
    .then((status) => {
      if (status.running) {
        setSyncing(true);
        void pollStatus();
      }
    })
    .catch(() => {});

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
    summary: () => summary,
    /** Whether a sync is running now. */
    syncing: () => syncing,
    /** Calls `watcher(on)` whenever a sync starts or ends, until `signal` aborts. Pages that carry a Sync button of their own use it. */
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
