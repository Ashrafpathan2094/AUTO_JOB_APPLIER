import { join } from 'node:path';
import type { BrowserContext, Page } from 'playwright';
import type { Config } from '../../config/env';
import type { Logger } from '../../core/logger';
import type { JobRef, QuestionAnswerer, SearchFilters } from '../../core/types';
import { ApplicationStore } from '../../storage/application-store';
import { NaukriStatusStore, statusFileName } from '../../storage/naukri-status-store';
import { PerformanceStore } from '../../storage/performance-store';
import { FatalPortalError, type ApplyOutcome, type ApplyRunContext, type Portal, type SyncSummary } from '../portal';
import { browserProfileDir } from '../sites';
import { applyToJob, describeFailure } from './apply';
import { syncNaukri, type SyncDeps } from './history';
import { isNaukriJobUrl, SessionLostError } from './page-state';
import { searchJobs } from './search';
import { ensureLoggedIn, launchNaukri } from './session';

const CAPTCHA_MESSAGE = 'Naukri is showing a captcha. Solve it in the browser window.';

export interface NaukriPortalDeps {
  config: Config;
  log: Logger;
  waitForEnter: (message: string) => Promise<void>;
  launch?: typeof launchNaukri;
  /** Applies to one job. Defaults to applyToJob; tests replace it to script session losses. */
  applyJob?: typeof applyToJob;
  /** Overrides the session check, as LoginOptions.probe does. Tests use it; production leaves it undefined. */
  probe?: () => Promise<boolean>;
  /** The stores a status sync reads and writes. Left undefined, they are the files in the data folder. */
  syncStores?: ReturnType<typeof naukriSyncStores>;
}

/** Where the Naukri portal keeps its browser profile and failure screenshots. The login commands use the same profile. */
export function naukriPaths(dataDir: string): { userDataDir: string; screenshotDir: string; captureDir: string } {
  return {
    userDataDir: browserProfileDir(dataDir, 'naukri'),
    screenshotDir: join(dataDir, 'screenshots'),
    captureDir: join(dataDir, 'drawer-captures'),
  };
}

/** The stores a status sync reads and writes, as files in the data folder. The portal and the sync command use the same ones. */
export function naukriSyncStores(dataDir: string, log: Logger): Pick<SyncDeps, 'statuses' | 'performance' | 'applications'> {
  return {
    statuses: new NaukriStatusStore(join(dataDir, statusFileName('naukri')), log),
    performance: new PerformanceStore(join(dataDir, 'naukri-performance.jsonl'), log),
    applications: new ApplicationStore(join(dataDir, 'applications.jsonl'), log),
  };
}

/**
 * Marks the outcome as a submit attempt when Apply was clicked in an earlier try at the same job. A refusal is left as it is:
 * this try found the job not applied to and clicked Apply, so the earlier click did not submit it either.
 */
function withEarlierAttempt(outcome: ApplyOutcome, clickedEarlier: boolean): ApplyOutcome {
  return clickedEarlier && outcome.refusal === undefined ? { ...outcome, submitAttempted: true } : outcome;
}

export class NaukriPortal implements Portal {
  readonly id = 'naukri' as const;
  readonly paths: ReturnType<typeof naukriPaths>;
  private context?: BrowserContext;
  private page?: Page;
  /** Jobs the search found that are applied to on the company's own site, and so were left out. */
  private leftOutCompanySite = 0;
  /** Jobs the search found whose link is not an https naukri.com address, and so were left out. */
  private leftOutUntrusted = 0;
  /** The company-site jobs left out since the runner last took them (see `takeLeftOut`). */
  private leftOutJobs: JobRef[] = [];

  constructor(private readonly deps: NaukriPortalDeps) {
    this.paths = naukriPaths(deps.config.run.dataDir);
  }

  async ensureLoggedIn(): Promise<void> {
    if (!this.page) {
      const launch = this.deps.launch ?? launchNaukri;
      // The apply command handles Ctrl+C itself, so Playwright must not close the browser under a job on the first one.
      const { context, page } = await launch({
        userDataDir: this.paths.userDataDir,
        headless: this.deps.config.run.headless,
        handleSignals: false,
      });
      this.context = context;
      this.page = page;
    }
    await ensureLoggedIn(this.page, {
      email: this.deps.config.naukri.email,
      password: this.deps.config.naukri.password,
      waitForEnter: this.deps.waitForEnter,
      log: this.deps.log,
      probe: this.deps.probe,
    });
  }

  search(filters: SearchFilters): AsyncIterable<JobRef> {
    const page = this.requirePage();
    return this.trustedJobs(searchJobs(page, filters, { log: this.deps.log, onSessionLost: (lost) => this.restoreSession(lost) }));
  }

  /**
   * Applies to one job. A lost session or a captcha is handed to the person once and the job is tried again; if the
   * session is lost again the job fails as `session_lost` and the run goes on. When the session cannot be put right (the
   * person cannot be asked, because the prompt was interrupted or its input closed, say) the run is asked to stop, because
   * every later job would hit the same wall. A session lost after the Apply click may follow a submission, so whatever this
   * returns then is marked submitAttempted. A fatal portal error, such as Naukri refusing the browser, is not handled here,
   * whether it comes from the job or from putting the session right: it reaches the runner and ends the run.
   */
  async apply(job: JobRef, answer: QuestionAnswerer, run: ApplyRunContext): Promise<ApplyOutcome> {
    // The link came from a scraped page, so it is checked before the browser is pointed at it.
    if (!isNaukriJobUrl(job.url)) {
      this.deps.log.warn(`naukri: skipping job ${job.id}, its link is not an https naukri.com address`);
      return { status: 'skipped', reason: 'untrusted_job_url', qa: [] };
    }
    const page = this.requirePage();
    const applyJob = this.deps.applyJob ?? applyToJob;
    const options = {
      answer,
      dryRun: this.deps.config.run.dryRun,
      screenshotDir: this.paths.screenshotDir,
      captureDir: this.paths.captureDir,
      runId: run.runId,
      log: this.deps.log,
      // The link is trusted, but a redirect can still land off naukri.com: such a page is skipped before any click.
      requireTrustedLanding: true,
    };

    let clickedEarlier = false;
    try {
      return await applyJob(page, job, options);
    } catch (err) {
      if (!(err instanceof SessionLostError)) throw err;
      clickedEarlier = err.submitAttempted;
      this.deps.log.warn(`naukri: lost the session on job ${job.id} (${err.kind}), asking you to deal with it`);
      try {
        await this.restoreSession(err);
      } catch (cause) {
        // No login or retry fixes a fatal error, so it ends the run as it is, not as a session that could not be restored.
        if (cause instanceof FatalPortalError) throw cause;
        this.deps.log.warn(`naukri: could not restore the session (${describeFailure(cause)}), stopping the run`);
        return withEarlierAttempt({ status: 'failed', reason: 'session_lost', qa: [], stopRequested: true }, clickedEarlier);
      }
    }

    try {
      return withEarlierAttempt(await applyJob(page, job, options), clickedEarlier);
    } catch (err) {
      if (!(err instanceof SessionLostError)) throw err;
      this.deps.log.warn(`naukri: lost the session again on job ${job.id} (${err.kind}), giving up on it`);
      return withEarlierAttempt({ status: 'failed', reason: 'session_lost', qa: [] }, clickedEarlier || err.submitAttempted);
    }
  }

  async close(): Promise<void> {
    await this.context?.close().catch(() => {});
    this.context = undefined;
    this.page = undefined;
  }

  stats(): Record<string, number> {
    return { leftOutCompanySite: this.leftOutCompanySite, leftOutUntrusted: this.leftOutUntrusted };
  }

  /**
   * Pulls what Naukri says about the applications made and about how the profile is doing, in the page that is open. A lost
   * session or a captcha is handed to the person once and the sync is tried again, as `apply` does. A second loss, or a
   * fatal error such as Naukri refusing the browser, reaches the caller, and so does a failure to put the session right.
   */
  async syncStatuses(): Promise<SyncSummary> {
    const page = this.requirePage();
    const deps: SyncDeps = {
      ...(this.deps.syncStores ?? naukriSyncStores(this.deps.config.run.dataDir, this.deps.log)),
      log: this.deps.log,
    };
    try {
      return await syncNaukri(page, deps);
    } catch (err) {
      if (!(err instanceof SessionLostError)) throw err;
      this.deps.log.warn(`naukri: lost the session during the sync (${err.kind}), asking you to deal with it`);
      await this.restoreSession(err);
    }
    return syncNaukri(page, deps);
  }

  /** A captcha page is still in front of the person, so they only need to solve it; a login redirect needs a new login. */
  private async restoreSession(lost: SessionLostError): Promise<void> {
    if (lost.kind === 'captcha') await this.deps.waitForEnter(CAPTCHA_MESSAGE);
    else await this.ensureLoggedIn();
  }

  /**
   * Passes on only the jobs whose link is an https naukri.com address and that are applied to on Naukri itself. The search
   * API says which jobs send the applicant to the company's own site (confirmed on 35 live jobs, 2026-10-30), and those
   * are left out here, before any page is visited. Jobs read from result cards carry no such flag and are judged on their
   * page instead.
   */
  private async *trustedJobs(jobs: AsyncIterable<JobRef>): AsyncGenerator<JobRef> {
    let companySite = 0;
    try {
      for await (const job of jobs) {
        if (!isNaukriJobUrl(job.url)) {
          this.leftOutUntrusted += 1;
          this.deps.log.debug(`naukri: dropped job ${job.id}, its link is not an https naukri.com address`);
          continue;
        }
        if (job.applyType === 'company_site') {
          companySite += 1;
          this.leftOutCompanySite += 1;
          this.leftOutJobs.push(job);
          this.deps.log.debug(`naukri: left out job ${job.id}, it is applied to on the company site`);
          continue;
        }
        yield job;
      }
    } finally {
      if (companySite > 0) {
        const jobs = companySite === 1 ? 'job that is' : 'jobs that are';
        this.deps.log.info(`naukri: left out ${companySite} ${jobs} applied to on the company site`);
      }
    }
  }

  takeLeftOut(): JobRef[] {
    const jobs = this.leftOutJobs;
    this.leftOutJobs = [];
    return jobs;
  }

  private requirePage(): Page {
    if (!this.page) throw new Error('NaukriPortal: call ensureLoggedIn() before search() or apply()');
    return this.page;
  }
}
