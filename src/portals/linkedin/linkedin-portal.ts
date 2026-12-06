import { join } from 'node:path';
import type { BrowserContext, Page } from 'playwright';
import { siteRunSettings, type Config } from '../../config/env';
import type { Profile } from '../../config/profile';
import type { ResumeText } from '../../config/resume';
import { describeFailure } from '../../core/failure-text';
import type { Logger } from '../../core/logger';
import type { JobRef, QuestionAnswerer, SearchFilters } from '../../core/types';
import type { MatchJob } from '../../matching/job-matcher';
import { stepPace } from '../../runner/delays';
import { SessionLostError } from '../indeed/page-state';
import type { CheckCounter } from '../indeed/session';
import { FatalPortalError, type ApplyOutcome, type ApplyRunContext, type Portal } from '../portal';
import { browserProfileDir } from '../sites';
import { applyToLinkedInJob, confirmAppliedAfterReload, type ApplyOptions } from './apply';
import { searchLinkedInJobs } from './job-search';
import { ensureLoggedIn, launchLinkedIn, passCheck, waitOutCheck } from './session';

export interface LinkedInPortalDeps {
  config: Config;
  log: Logger;
  waitForEnter: (message: string) => Promise<void>;
  profile: Profile;
  resume?: ResumeText;
  /** Scores a job before Easy Apply is pressed (AI_MATCH_JOBS); left undefined, no job is scored. */
  matchJob?: MatchJob;
  /** Opens the browser. Defaults to launchLinkedIn; checks replace it. */
  launch?: typeof launchLinkedIn;
}

/** Where the LinkedIn portal keeps its browser profile (the one the posts run uses), its failure screenshots, and its captures. */
export function linkedInPaths(dataDir: string): { userDataDir: string; screenshotDir: string; captureDir: string } {
  return {
    userDataDir: browserProfileDir(dataDir, 'linkedin'),
    screenshotDir: join(dataDir, 'screenshots'),
    captureDir: join(dataDir, 'linkedin', 'captures'),
  };
}

/** The outcome with `submitAttempted` set when `pressed`: a session lost after Submit may have sent the application. */
function withEarlierAttempt(outcome: ApplyOutcome, pressed: boolean): ApplyOutcome {
  return pressed ? { ...outcome, submitAttempted: true } : outcome;
}

/**
 * LinkedIn as a site the tool applies on: the Easy Apply jobs of its search, each opened, scored, and applied to through the form
 * (docs/superpowers/specs/2026-12-06-linkedin-easy-apply-design.md). It drives the one saved browser profile the posts run uses.
 * It has no status sync, no company-site opens, and no company-site reads: its search asks for Easy Apply only.
 */
export class LinkedInPortal implements Portal {
  readonly id = 'linkedin' as const;
  readonly paths: ReturnType<typeof linkedInPaths>;
  private context?: BrowserContext;
  private page?: Page;
  /** How many checks LinkedIn has shown in this run: a second one ends the run. */
  private readonly checks: CheckCounter = { seen: 0 };
  private readonly counters = { leftOutUntrusted: 0 };

  constructor(private readonly deps: LinkedInPortalDeps) {
    this.paths = linkedInPaths(deps.config.run.dataDir);
  }

  async ensureLoggedIn(): Promise<void> {
    const page = await this.openBrowser();
    await ensureLoggedIn(page, { waitForEnter: this.deps.waitForEnter, log: this.deps.log });
  }

  search(filters: SearchFilters): AsyncIterable<JobRef> {
    const page = this.requirePage();
    const apply = this.deps.config.linkedin.apply;
    return searchLinkedInJobs(page, filters, {
      places: apply.places,
      log: this.deps.log,
      counters: this.counters,
      // A check met by the search is counted here, as the first sighting; a login page asks the owner to log in again.
      onSessionLost: async (lost) => {
        if (lost.kind === 'check') await passCheck(page, { waitForEnter: this.deps.waitForEnter, log: this.deps.log, checks: this.checks });
        else await ensureLoggedIn(page, { waitForEnter: this.deps.waitForEnter, log: this.deps.log });
      },
    });
  }

  async apply(job: JobRef, answer: QuestionAnswerer, run: ApplyRunContext): Promise<ApplyOutcome> {
    const page = this.requirePage();
    const apply = this.deps.config.linkedin.apply;
    const options: ApplyOptions = {
      answer,
      dryRun: siteRunSettings(this.deps.config, 'linkedin').dryRun,
      profile: this.deps.profile,
      resume: this.deps.resume,
      fillProfileSections: apply.fillProfileSections,
      tickRequiredConsents: apply.tickRequiredConsents,
      followCompanies: apply.followCompanies,
      // The pause before each big press on LinkedIn (LINKEDIN_STEP_DELAY_*): Easy Apply, Next, Review, Submit, Discard.
      pace: stepPace(apply),
      screenshotDir: this.paths.screenshotDir,
      captureDir: this.paths.captureDir,
      runId: run.runId,
      waitForEnter: this.deps.waitForEnter,
      checks: this.checks,
      log: this.deps.log,
      shouldStop: run.shouldStop,
      matchJob: this.deps.matchJob,
      // The review page's copy holds the owner's name and place, so it is saved only while debugging.
      captureReview: this.deps.log.level === 'debug',
    };

    let pressedEarlier = false;
    let earlierQa: ApplyOutcome['qa'] = [];
    try {
      return await applyToLinkedInJob(page, job, options);
    } catch (err) {
      if (!(err instanceof SessionLostError)) throw err;
      pressedEarlier = err.submitAttempted;
      earlierQa = err.qa;
      this.deps.log.warn(`linkedin: lost the session on job ${job.id} (${err.kind}), asking you to deal with it`);
      try {
        await this.restoreSession(err);
      } catch (cause) {
        if (cause instanceof FatalPortalError) {
          // No login or retry fixes a fatal error, so it ends the run as it is. After Submit, though, the job is put on record
          // first, as an unknown outcome, counted and never tried again.
          if (!pressedEarlier) throw cause;
          return { status: 'failed', reason: 'no_outcome', qa: earlierQa, job, submitAttempted: true, stopRequested: true, stopReason: describeFailure(cause) };
        }
        this.deps.log.warn(`linkedin: could not restore the session (${describeFailure(cause)}), stopping the run`);
        return withEarlierAttempt({ status: 'failed', reason: 'session_lost', qa: earlierQa, stopRequested: true }, pressedEarlier);
      }
      if (pressedEarlier) {
        // Submit was pressed before the session went: the form is never walked again, so the application cannot be sent twice.
        // Only the job page is read.
        const applied = await confirmAppliedAfterReload(page, job, { log: this.deps.log });
        await page.goto('about:blank').catch(() => {});
        return applied
          ? { status: 'applied', qa: earlierQa, job, submitAttempted: true }
          : { status: 'failed', reason: 'no_outcome', qa: earlierQa, job, submitAttempted: true };
      }
    }

    try {
      return withEarlierAttempt(await applyToLinkedInJob(page, job, options), pressedEarlier);
    } catch (err) {
      if (!(err instanceof SessionLostError)) throw err;
      this.deps.log.warn(`linkedin: lost the session again on job ${job.id} (${err.kind}), giving up on it`);
      return withEarlierAttempt({ status: 'failed', reason: 'session_lost', qa: [] }, pressedEarlier || err.submitAttempted);
    }
  }

  async close(): Promise<void> {
    const context = this.context;
    this.context = undefined;
    this.page = undefined;
    await context?.close().catch(() => {});
  }

  stats(): Record<string, number> {
    return { leftOutCompanySite: 0, leftOutUntrusted: this.counters.leftOutUntrusted };
  }

  /**
   * A check is still in front of the person, so they only need to pass it; a sign-in needs a new login. The check was counted when
   * it was first met, so waiting for the owner here does not count it again (a second, later check still ends the run).
   */
  private async restoreSession(lost: SessionLostError): Promise<void> {
    const page = this.requirePage();
    if (lost.kind === 'check') {
      await waitOutCheck(page, { waitForEnter: this.deps.waitForEnter, log: this.deps.log });
    } else {
      await ensureLoggedIn(page, { waitForEnter: this.deps.waitForEnter, log: this.deps.log });
    }
  }

  private async openBrowser(): Promise<Page> {
    if (this.page) return this.page;
    const launch = this.deps.launch ?? launchLinkedIn;
    // The apply command handles Ctrl+C itself, so Playwright must not close the browser under a job on the first one.
    const { context, page } = await launch({ userDataDir: this.paths.userDataDir, headless: this.deps.config.run.headless, handleSignals: false });
    this.context = context;
    this.page = page;
    return page;
  }

  private requirePage(): Page {
    if (!this.page) throw new Error('LinkedInPortal: call ensureLoggedIn() before search() or apply()');
    return this.page;
  }
}
