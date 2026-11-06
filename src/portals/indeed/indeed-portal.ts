import { join } from 'node:path';
import type { BrowserContext, Page } from 'playwright';
import type { Config } from '../../config/env';
import type { Logger } from '../../core/logger';
import type { JobRef, QuestionAnswerer, SearchFilters } from '../../core/types';
import type { ApplyOutcome, ApplyRunContext, Portal } from '../portal';
import { browserProfileDir } from '../sites';
import { isIndeedUrl, SessionLostError } from './page-state';
import { searchJobs } from './search';
import { ensureLoggedIn, launchIndeed, passCheck, type CheckCounter } from './session';

export interface IndeedPortalDeps {
  config: Config;
  log: Logger;
  waitForEnter: (message: string) => Promise<void>;
  /** Opens the browser. Defaults to launchIndeed; tests replace it. */
  launch?: typeof launchIndeed;
  /** Overrides the session check, as the session's LoginOptions.probe does. Tests use it; production leaves it undefined. */
  probe?: () => Promise<boolean>;
}

/** Where the Indeed portal keeps its browser profile, its failure screenshots (shared with Naukri's), and its captures. */
export function indeedPaths(dataDir: string): { userDataDir: string; screenshotDir: string; captureDir: string } {
  return {
    userDataDir: browserProfileDir(dataDir, 'indeed'),
    screenshotDir: join(dataDir, 'screenshots'),
    captureDir: join(dataDir, 'indeed', 'captures'),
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

  async apply(job: JobRef, _answer: QuestionAnswerer, _run: ApplyRunContext): Promise<ApplyOutcome> {
    // The link came from a results page, so it is checked before the browser is pointed at it.
    if (!isIndeedUrl(job.url, this.domain)) {
      this.deps.log.warn(`indeed: skipping job ${job.id}, its link is not an https Indeed address`);
      return { status: 'skipped', reason: 'untrusted_job_url', qa: [] };
    }
    throw new Error('IndeedPortal.apply arrives with the application form (Task 4.4)');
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
}
