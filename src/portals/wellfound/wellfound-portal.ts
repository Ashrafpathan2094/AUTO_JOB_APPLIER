import { join } from 'node:path';
import type { BrowserContext, Page } from 'playwright';
import type { WriteNote } from '../../answering/note-writer';
import { siteRunSettings, type Config } from '../../config/env';
import type { Profile } from '../../config/profile';
import type { ResumeText } from '../../config/resume';
import type { Logger } from '../../core/logger';
import type { JobRef, QuestionAnswerer, SearchFilters } from '../../core/types';
import type { MatchJob } from '../../matching/job-matcher';
import { randomDelayMs, sleep } from '../../runner/delays';
import { StatusStore, statusFileName } from '../../storage/naukri-status-store';
import { SessionLostError } from '../indeed/page-state';
import type { CheckCounter } from '../indeed/session';
import type { ApplyOutcome, ApplyRunContext, CompanySiteOutcome, Portal, SyncSummary } from '../portal';
import { browserProfileDir } from '../sites';
import { applyToWellfoundJob } from './apply';
import { readAppliedIds } from './applied';
import { openWellfoundCompanySite } from './company-site';
import { searchWellfound } from './search';
import { ensureLoggedIn, isCheckPage, launchWellfound, passCheck } from './session';
import { syncWellfound, type WellfoundSyncDeps } from './status-sync';

export interface WellfoundPortalDeps {
  config: Config;
  log: Logger;
  waitForEnter: (message: string) => Promise<void>;
  profile: Profile;
  resume?: ResumeText;
  /** Writes the note for each open question; without it, such jobs are left as `no_note`. */
  writeNote?: WriteNote;
  /** Scores a job in its popup before the form is filled. Left undefined (AI_MATCH_JOBS off), no job is scored. */
  matchJob?: MatchJob;
  /**
   * Scores a company-site job in its popup, pressing nothing to do so. Left undefined (Wellfound not in
   * AI_MATCH_COMPANY_SITE_JOBS), none is scored.
   */
  scoreCompanySite?: MatchJob;
  /** Opens the browser. Defaults to launchWellfound; checks replace it. */
  launch?: typeof launchWellfound;
}

/** Where the Wellfound portal keeps its browser profile, its failure screenshots (shared with the other sites'), and its captures. */
export function wellfoundPaths(dataDir: string): { userDataDir: string; screenshotDir: string; captureDir: string } {
  return {
    userDataDir: browserProfileDir(dataDir, 'wellfound'),
    screenshotDir: join(dataDir, 'screenshots'),
    captureDir: join(dataDir, 'wellfound', 'captures'),
  };
}

/** What a Wellfound status sync writes, in the data folder. The portal and the sync command use the same files. */
export function wellfoundSyncDeps(dataDir: string, log: Logger): WellfoundSyncDeps {
  return {
    statuses: new StatusStore(join(dataDir, statusFileName('wellfound')), log),
    log,
    lastSyncFile: join(dataDir, 'wellfound-last-sync.json'),
  };
}

export class WellfoundPortal implements Portal {
  readonly id = 'wellfound' as const;
  readonly paths: ReturnType<typeof wellfoundPaths>;
  private context?: BrowserContext;
  private page?: Page;
  /** How many checks Wellfound has shown in this run: a second one ends the run. */
  private readonly checks: CheckCounter = { seen: 0 };
  /** Jobs in a row whose form Wellfound had disabled: a second one in a row ends the run (apply.ts FORM_DISABLED_STOP). */
  private readonly formDisabled = { inARow: 0 };
  /** The jobs Wellfound's applications page lists, read once per run. */
  private applied: ReadonlySet<string> = new Set();

  constructor(private readonly deps: WellfoundPortalDeps) {
    this.paths = wellfoundPaths(deps.config.run.dataDir);
  }

  async ensureLoggedIn(): Promise<void> {
    const page = await this.openBrowser();
    await ensureLoggedIn(page, { waitForEnter: this.deps.waitForEnter, log: this.deps.log, checks: this.checks });
    this.applied = await readAppliedIds(page, { log: this.deps.log });
  }

  search(_filters: SearchFilters): AsyncIterable<JobRef> {
    const page = this.requirePage();
    // The jobs list shows the account's saved search, set on wellfound.com/jobs; Wellfound's own lines (config.wellfound)
    // leave some of its jobs out.
    return searchWellfound(page, this.deps.config.wellfound, {
      applied: this.applied,
      log: this.deps.log,
      isCheck: isCheckPage,
      onCheck: () => passCheck(page, { checks: this.checks, waitForEnter: this.deps.waitForEnter, log: this.deps.log }),
    });
  }

  async apply(job: JobRef, answer: QuestionAnswerer, run: ApplyRunContext): Promise<ApplyOutcome> {
    const attempt = () =>
      applyToWellfoundJob(this.requirePage(), job, {
        answer,
        profile: this.deps.profile,
        resume: this.deps.resume,
        writeNote: this.deps.writeNote,
        matchJob: this.deps.matchJob,
        scoreCompanySite: this.deps.scoreCompanySite,
        // The years a job asks show only in its popup; unset, the owner's own years from the resume text or the profile.
        maxYearsRequired: this.deps.config.wellfound.maxYearsRequired ?? this.deps.resume?.totalYears ?? this.deps.profile.experience.totalYears,
        dryRun: siteRunSettings(this.deps.config, 'wellfound').dryRun,
        checks: this.checks,
        formDisabled: this.formDisabled,
        waitForEnter: this.deps.waitForEnter,
        captureDir: this.paths.captureDir,
        screenshotDir: this.paths.screenshotDir,
        runId: run.runId,
        pace: () => sleep(randomDelayMs(this.deps.config.wellfound.stepDelayMinMs, this.deps.config.wellfound.stepDelayMaxMs)),
        log: this.deps.log,
      });
    try {
      return await attempt();
    } catch (err) {
      // A sign-in page on the way to a job: the owner logs in again, and the job is tried once more (its popup by address,
      // since the list is gone). Nothing was sent.
      if (!(err instanceof SessionLostError) || err.kind !== 'login') throw err;
      this.deps.log.warn(`wellfound: the session ended before job ${job.id}; asking you to log in again`);
      await ensureLoggedIn(this.requirePage(), { waitForEnter: this.deps.waitForEnter, log: this.deps.log, checks: this.checks });
      return attempt();
    }
  }

  /**
   * Opens one company-site job on Wellfound (company-site.ts): its popup, and the popup's own link to the company's site, whose
   * page is closed once it loads. A check or a sign-in page is not handed to the person here: the open fails with `stopOpens`,
   * and the runner opens no more jobs in this run. A fatal portal error reaches the runner.
   */
  async openCompanySite(job: JobRef, _run: ApplyRunContext): Promise<CompanySiteOutcome> {
    return openWellfoundCompanySite(this.requirePage(), job, {
      log: this.deps.log,
      // The pause before each press on Wellfound (WELLFOUND_STEP_DELAY_*): before Learn more, and before the link.
      pace: () => sleep(randomDelayMs(this.deps.config.wellfound.stepDelayMinMs, this.deps.config.wellfound.stepDelayMaxMs)),
    });
  }

  /**
   * Pulls what Wellfound's applications page says about each application, in the page that is open, into
   * `wellfound-status.jsonl`. A sign-in page is handed to the owner once and the sync is tried again, as `apply` does; a
   * second loss, or a second check in the run, reaches the caller.
   */
  async syncStatuses(): Promise<SyncSummary> {
    const page = this.requirePage();
    const deps = wellfoundSyncDeps(this.deps.config.run.dataDir, this.deps.log);
    const options = { checks: this.checks, waitForEnter: this.deps.waitForEnter };
    try {
      return await syncWellfound(page, deps, options);
    } catch (err) {
      if (!(err instanceof SessionLostError) || err.kind !== 'login') throw err;
      this.deps.log.warn('wellfound: the session ended before the sync; asking you to log in again');
      await ensureLoggedIn(page, { waitForEnter: this.deps.waitForEnter, log: this.deps.log, checks: this.checks });
    }
    return syncWellfound(page, deps, options);
  }

  async close(): Promise<void> {
    const context = this.context;
    this.context = undefined;
    this.page = undefined;
    await context?.close().catch(() => {});
  }

  private async openBrowser(): Promise<Page> {
    if (this.page) return this.page;
    const launch = this.deps.launch ?? launchWellfound;
    // The apply command handles Ctrl+C itself, so Playwright must not close the browser under a job on the first one.
    const { context, page } = await launch({ userDataDir: this.paths.userDataDir, headless: this.deps.config.run.headless, handleSignals: false });
    this.context = context;
    this.page = page;
    return page;
  }

  private requirePage(): Page {
    if (!this.page) throw new Error('WellfoundPortal: call ensureLoggedIn() before search() or apply()');
    return this.page;
  }
}
