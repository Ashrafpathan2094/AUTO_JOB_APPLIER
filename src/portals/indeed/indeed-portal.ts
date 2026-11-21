import { join } from 'node:path';
import type { BrowserContext, Page } from 'playwright';
import { siteRunSettings, type Config } from '../../config/env';
import type { Profile } from '../../config/profile';
import type { ResumeText } from '../../config/resume';
import { describeFailure } from '../../core/failure-text';
import type { Logger } from '../../core/logger';
import type { JobRef, QuestionAnswerer, SearchFilters } from '../../core/types';
import type { MatchJob } from '../../matching/job-matcher';
import { randomDelayMs, sleep } from '../../runner/delays';
import { StatusStore, statusFileName } from '../../storage/naukri-status-store';
import {
  FatalPortalError,
  type ApplyOutcome,
  type ApplyRunContext,
  type CompanySiteOutcome,
  type CompanySiteRead,
  type Portal,
  type SyncSummary,
} from '../portal';
import { browserProfileDir } from '../sites';
import { applyToJob, confirmAppliedAfterReload, type ApplyOptions } from './apply';
import { openIndeedCompanySite, readIndeedCompanySiteJob } from './company-site';
import { isIndeedUrl, SessionLostError } from './page-state';
import { searchJobs } from './search';
import { ensureLoggedIn, launchIndeed, passCheck, type CheckCounter } from './session';
import { syncIndeed, type IndeedSyncDeps } from './status-sync';

export interface IndeedPortalDeps {
  config: Config;
  log: Logger;
  waitForEnter: (message: string) => Promise<void>;
  /** The profile, and the resume text when there is one: the contact and experience steps are filled from these alone. */
  profile: Profile;
  resume?: ResumeText;
  /** Opens the browser. Defaults to launchIndeed; tests replace it. */
  launch?: typeof launchIndeed;
  /** Applies to one job. Defaults to applyToJob; tests replace it to script session losses. */
  applyJob?: typeof applyToJob;
  /** Overrides the session check, as the session's LoginOptions.probe does. Tests use it; production leaves it undefined. */
  probe?: () => Promise<boolean>;
  /** Scores a job before Apply now. Left undefined (AI_MATCH_JOBS off), no job is scored. */
  matchJob?: MatchJob;
  /** Scores a company-site job, pressing nothing to do so. Left undefined (Indeed not in AI_MATCH_COMPANY_SITE_JOBS), none is scored. */
  scoreCompanySite?: MatchJob;
}

/**
 * Marks the outcome as a submit attempt when Submit was pressed in an earlier try at the same job. A refusal is left as it
 * is: this try found the job not applied to and went through the form again, so the earlier press did not submit it either.
 */
function withEarlierAttempt(outcome: ApplyOutcome, pressedEarlier: boolean): ApplyOutcome {
  return pressedEarlier && outcome.refusal === undefined ? { ...outcome, submitAttempted: true } : outcome;
}

/** Where the Indeed portal keeps its browser profile, its failure screenshots (shared with Naukri's), and its captures. */
export function indeedPaths(dataDir: string): { userDataDir: string; screenshotDir: string; captureDir: string } {
  return {
    userDataDir: browserProfileDir(dataDir, 'indeed'),
    screenshotDir: join(dataDir, 'screenshots'),
    captureDir: join(dataDir, 'indeed', 'captures'),
  };
}

/** What an Indeed status sync writes, in the data folder. The portal and the sync command use the same files. */
export function indeedSyncDeps(dataDir: string, log: Logger): IndeedSyncDeps {
  return {
    statuses: new StatusStore(join(dataDir, statusFileName('indeed')), log),
    log,
    captureDir: indeedPaths(dataDir).captureDir,
    lastSyncFile: join(dataDir, 'indeed-last-sync.json'),
  };
}

export class IndeedPortal implements Portal {
  readonly id = 'indeed' as const;
  readonly paths: ReturnType<typeof indeedPaths>;
  private context?: BrowserContext;
  private page?: Page;
  /** Jobs the search found that are applied to on the company's own site, and so were left out. */
  private leftOutCompanySite = 0;
  /** Jobs the search found whose link is not an https Indeed address, and so were left out. */
  private leftOutUntrusted = 0;
  /** The company-site jobs left out since the runner last took them (see `takeLeftOut`). */
  private leftOutJobs: JobRef[] = [];
  /** How many checks Indeed has shown in this run: a second one ends the run (spec section 7.1). */
  private readonly checks: CheckCounter = { seen: 0 };
  /** Set once an "I'm not a robot" box went unticked in this run, so later ones are not waited for. */
  private readonly boxAway = { away: false };

  constructor(private readonly deps: IndeedPortalDeps) {
    this.paths = indeedPaths(deps.config.run.dataDir);
  }

  private get domain(): string {
    return this.deps.config.indeed.domain;
  }

  async ensureLoggedIn(): Promise<void> {
    if (!this.page) {
      const launch = this.deps.launch ?? launchIndeed;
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
      domain: this.domain,
      waitForEnter: this.deps.waitForEnter,
      log: this.deps.log,
      checks: this.checks,
      probe: this.deps.probe,
    });
  }

  search(filters: SearchFilters): AsyncIterable<JobRef> {
    const page = this.requirePage();
    return this.trustedJobs(
      searchJobs(page, filters, { domain: this.domain, log: this.deps.log, onSessionLost: (lost) => this.restoreSession(lost) }),
    );
  }

  /**
   * Applies to one job. A lost session (a sign-in page, or a check) is put right once, by the person, and the job is tried
   * again; if the session is lost again the job fails as `session_lost` and the run goes on. When the session cannot be put
   * right the run is asked to stop, because every later job would hit the same wall. A session lost after Submit was pressed
   * may follow a submission, so whatever this returns then is marked submitAttempted. A fatal portal error (a second check in
   * the run) is not handled here: it reaches the runner and ends the run.
   */
  async apply(job: JobRef, answer: QuestionAnswerer, run: ApplyRunContext): Promise<ApplyOutcome> {
    // The link came from a results page, so it is checked before the browser is pointed at it.
    if (!isIndeedUrl(job.url, this.domain)) {
      this.deps.log.warn(`indeed: skipping job ${job.id}, its link is not an https Indeed address`);
      return { status: 'skipped', reason: 'untrusted_job_url', qa: [] };
    }
    const page = this.requirePage();
    const context = this.requireContext();
    const applyJob = this.deps.applyJob ?? applyToJob;
    const options: ApplyOptions = {
      answer,
      // Indeed is dry whenever DRY_RUN or INDEED_DRY_RUN says so.
      dryRun: siteRunSettings(this.deps.config, 'indeed').dryRun,
      profile: this.deps.profile,
      resume: this.deps.resume,
      domain: this.domain,
      screenshotDir: this.paths.screenshotDir,
      captureDir: this.paths.captureDir,
      runId: run.runId,
      waitForEnter: this.deps.waitForEnter,
      checks: this.checks,
      log: this.deps.log,
      // A few seconds before each button press, so a job's form is not raced through (INDEED_STEP_DELAY_*).
      pace: () => sleep(randomDelayMs(this.deps.config.indeed.stepDelayMinMs, this.deps.config.indeed.stepDelayMaxMs)),
      // An "I'm not a robot" box waits for the owner to tick it (INDEED_CAPTCHA_WAIT_SECONDS): the window comes to the front
      // and the terminal rings, so they notice. A headless browser has no window to tick it in, so it does not wait.
      boxWaitMs: this.deps.config.run.headless ? 0 : this.deps.config.indeed.captchaWaitSeconds * 1000,
      boxAway: this.boxAway,
      shouldStop: run.shouldStop,
      matchJob: this.deps.matchJob,
      scoreCompanySite: this.deps.scoreCompanySite,
      onBox: async (formPage) => {
        await formPage.bringToFront().catch(() => {});
        process.stdout.write('\u0007');
      },
    };

    let pressedEarlier = false;
    let earlierQa: ApplyOutcome['qa'] = [];
    try {
      return await applyJob(page, context, job, options);
    } catch (err) {
      if (!(err instanceof SessionLostError)) throw err;
      pressedEarlier = err.submitAttempted;
      earlierQa = err.qa;
      this.deps.log.warn(`indeed: lost the session on job ${job.id} (${err.kind}), asking you to deal with it`);
      try {
        await this.restoreSession(err);
      } catch (cause) {
        if (cause instanceof FatalPortalError) {
          // No login or retry fixes a fatal error, so it ends the run as it is. After Submit, though, the job is put on record
          // first, as an unknown outcome, counted and never tried again.
          if (!pressedEarlier) throw cause;
          return { status: 'failed', reason: 'no_outcome', qa: earlierQa, job, submitAttempted: true, stopRequested: true, stopReason: describeFailure(cause) };
        }
        this.deps.log.warn(`indeed: could not restore the session (${describeFailure(cause)}), stopping the run`);
        return withEarlierAttempt({ status: 'failed', reason: 'session_lost', qa: earlierQa, stopRequested: true }, pressedEarlier);
      }
      if (pressedEarlier) {
        // Submit was pressed before the session went: the form is never walked again, since Indeed reopens a draft on its
        // review step and a second walk could send it twice. Only the job page is read.
        await this.closeStrayPages();
        const applied = await confirmAppliedAfterReload(page, job, { domain: this.domain, log: this.deps.log });
        await page.goto('about:blank').catch(() => {});
        return applied
          ? { status: 'applied', qa: earlierQa, job, submitAttempted: true }
          : { status: 'failed', reason: 'no_outcome', qa: earlierQa, job, submitAttempted: true };
      }
    }

    // A form tab left open by the first try would be taken for the next one's.
    await this.closeStrayPages();
    try {
      return withEarlierAttempt(await applyJob(page, context, job, options), pressedEarlier);
    } catch (err) {
      if (!(err instanceof SessionLostError)) throw err;
      this.deps.log.warn(`indeed: lost the session again on job ${job.id} (${err.kind}), giving up on it`);
      return withEarlierAttempt({ status: 'failed', reason: 'session_lost', qa: [] }, pressedEarlier || err.submitAttempted);
    }
  }

  /**
   * Opens one company-site job on Indeed (company-site.ts): presses its "Apply on company site" and closes the company's page.
   * Indeed logs the press but does not mark the job applied (seen 2026-11-08). A sign-in page or a check is not handed to the
   * person here: the open fails with `stopOpens`, and the runner opens no more jobs in this run. Tabs an earlier job left open
   * are closed first.
   */
  async openCompanySite(job: JobRef, _run: ApplyRunContext): Promise<CompanySiteOutcome> {
    const page = this.requirePage();
    await this.closeStrayPages();
    return openIndeedCompanySite(page, job, {
      domain: this.domain,
      log: this.deps.log,
      // The same pause as before Apply now (INDEED_STEP_DELAY_*), so the press does not follow the page's load at once.
      pace: () => sleep(randomDelayMs(this.deps.config.indeed.stepDelayMinMs, this.deps.config.indeed.stepDelayMaxMs)),
    });
  }

  /**
   * Reads one company-site job's page on Indeed for its description (company-site.ts), pressing nothing. A sign-in page or a
   * check is not handed to the person here, as in `openCompanySite`: the read comes back with `stop`, and the runner reads no
   * more jobs in this run. Tabs an earlier job left open are closed first.
   */
  async readCompanySiteJob(job: JobRef, _run: ApplyRunContext): Promise<CompanySiteRead> {
    const page = this.requirePage();
    await this.closeStrayPages();
    return readIndeedCompanySiteJob(page, job, { domain: this.domain, log: this.deps.log });
  }

  /**
   * Pulls what Indeed's My jobs says about the applications, in the page that is open, into `indeed-status.jsonl`. A lost
   * session or a check is handed to the person once and the sync is tried again, as `apply` does; a second loss, or a fatal
   * error such as a second check in the run, reaches the caller.
   */
  async syncStatuses(): Promise<SyncSummary> {
    const page = this.requirePage();
    const deps = indeedSyncDeps(this.deps.config.run.dataDir, this.deps.log);
    const options = { domain: this.domain, checks: this.checks, waitForEnter: this.deps.waitForEnter };
    try {
      return await syncIndeed(page, deps, options);
    } catch (err) {
      if (!(err instanceof SessionLostError)) throw err;
      this.deps.log.warn(`indeed: lost the session during the sync (${err.kind}), asking you to deal with it`);
      await this.restoreSession(err);
    }
    return syncIndeed(page, deps, options);
  }

  /** Closes every tab but the portal's own. */
  private async closeStrayPages(): Promise<void> {
    const context = this.context;
    if (!context) return;
    for (const other of context.pages()) if (other !== this.page) await other.close().catch(() => {});
  }

  async close(): Promise<void> {
    await this.context?.close().catch(() => {});
    this.context = undefined;
    this.page = undefined;
  }

  stats(): Record<string, number> {
    return { leftOutCompanySite: this.leftOutCompanySite, leftOutUntrusted: this.leftOutUntrusted };
  }

  /** A check is still in front of the person, so they only need to pass it; a sign-in needs a new login. */
  private async restoreSession(lost: SessionLostError): Promise<void> {
    if (lost.kind === 'check') {
      await passCheck(this.requirePage(), { waitForEnter: this.deps.waitForEnter, log: this.deps.log, checks: this.checks });
    } else {
      await this.ensureLoggedIn();
    }
  }

  /**
   * Passes on only the jobs whose link is an https Indeed address and that are applied to on Indeed itself, or whose result
   * did not say. The results data flags the jobs that send the applicant to the company's own site (seen 2026-11-06), and
   * those are left out here, before any page is visited; with INDEED_LIST_COMPANY_SITE_JOBS they are kept for the runner to
   * record once, so the Skipped page lists them.
   */
  private async *trustedJobs(jobs: AsyncIterable<JobRef>): AsyncGenerator<JobRef> {
    let companySite = 0;
    try {
      for await (const job of jobs) {
        if (!isIndeedUrl(job.url, this.domain)) {
          this.leftOutUntrusted += 1;
          this.deps.log.debug(`indeed: dropped job ${job.id}, its link is not an https Indeed address`);
          continue;
        }
        if (job.applyType === 'company_site') {
          companySite += 1;
          this.leftOutCompanySite += 1;
          if (this.deps.config.indeed.listCompanySiteJobs) this.leftOutJobs.push(job);
          this.deps.log.debug(`indeed: left out job ${job.id}, it is applied to on the company site`);
          continue;
        }
        yield job;
      }
    } finally {
      if (companySite > 0) {
        const jobs = companySite === 1 ? 'job that is' : 'jobs that are';
        this.deps.log.info(`indeed: left out ${companySite} ${jobs} applied to on the company site`);
      }
    }
  }

  takeLeftOut(): JobRef[] {
    const jobs = this.leftOutJobs;
    this.leftOutJobs = [];
    return jobs;
  }

  private requirePage(): Page {
    if (!this.page) throw new Error('IndeedPortal: call ensureLoggedIn() before search() or apply()');
    return this.page;
  }

  private requireContext(): BrowserContext {
    if (!this.context) throw new Error('IndeedPortal: call ensureLoggedIn() before search() or apply()');
    return this.context;
  }
}
