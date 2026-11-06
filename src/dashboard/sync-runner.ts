import { describeFailure } from '../core/failure-text';
import type { Logger } from '../core/logger';
import type { PortalId } from '../core/types';
import type { SyncSummary } from '../portals/portal';
import { siteInfo } from '../portals/sites';

/** What a finished sync hands back: the counts, and the lines the sync command would print for them. */
export interface SyncOutcome {
  summary: SyncSummary;
  lines: string[];
}

export interface SyncStatus {
  /** The site this sync is for. */
  site: PortalId;
  running: boolean;
  startedAt: string | null;
  finishedAt: string | null;
  /** What the last sync found, when it ended well. */
  summary: (SyncSummary & { lines: string[] }) | null;
  /** One sanitized line, when the last sync failed. */
  error: string | null;
  /** Tells the person what to expect while a sync runs. */
  message: string | null;
}

/** The command that checks a site's saved login in a terminal. */
export function checkLoginCommand(site: PortalId): string {
  return site === 'naukri' ? 'npm run check-login' : `npm run check-login:${site}`;
}

function runningMessage(site: PortalId): string {
  const name = siteInfo(site).name;
  return (
    `The ${name} sync is running. A browser window opens for a few seconds and closes by itself. It uses the saved ${name} login; ` +
    `if that has expired the sync stops and says so (run ${checkLoginCommand(site)} in a terminal, then sync again).`
  );
}

/**
 * Runs one site's sync, one at a time, and remembers how the last one went. `start` returns at once; the sync goes on in the
 * background and `status` says where it is. A failure never escapes: it becomes the status's one-line error. Each site has its
 * own runner, so two sites can sync at once: each uses its own saved browser.
 */
export class SyncRunner {
  private running = false;
  private startedAt: string | null = null;
  private finishedAt: string | null = null;
  private summary: SyncStatus['summary'] = null;
  private error: string | null = null;

  constructor(
    private readonly site: PortalId,
    private readonly run: () => Promise<SyncOutcome>,
    private readonly options: { log?: Logger; now?: () => Date } = {},
  ) {}

  private now(): string {
    return (this.options.now?.() ?? new Date()).toISOString();
  }

  private get name(): string {
    return siteInfo(this.site).name;
  }

  /** Starts a sync and returns true. Returns false, and starts nothing, when one is already running. */
  start(): boolean {
    if (this.running) return false;
    this.running = true;
    this.startedAt = this.now();
    this.finishedAt = null;
    this.summary = null;
    this.error = null;
    this.options.log?.info(`dashboard: the ${this.name} sync started`);
    void this.execute();
    return true;
  }

  private async execute(): Promise<void> {
    try {
      const { summary, lines } = await this.run();
      this.summary = { ...summary, changed: summary.changed.map((change) => ({ ...change })), lines: [...lines] };
      this.options.log?.info(`dashboard: the ${this.name} sync finished`);
    } catch (err) {
      this.error = describeFailure(err) || 'the sync failed';
      this.options.log?.warn(`dashboard: the ${this.name} sync failed (${this.error})`);
    } finally {
      this.running = false;
      this.finishedAt = this.now();
    }
  }

  status(): SyncStatus {
    return {
      site: this.site,
      running: this.running,
      startedAt: this.startedAt,
      finishedAt: this.finishedAt,
      summary: this.summary,
      error: this.error,
      message: this.running ? runningMessage(this.site) : null,
    };
  }
}
