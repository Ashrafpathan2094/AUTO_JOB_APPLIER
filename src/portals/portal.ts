import type {
  Answer,
  ApplicationStatus,
  BlockingQuestion,
  JobMatch,
  JobRef,
  PortalId,
  Question,
  QuestionAnswerer,
  SearchFilters,
} from '../core/types';
import type { CompanySiteResult } from '../storage/company-site-store';

/** The outcome reason recorded when a dry run stops before submitting. */
export const DRY_RUN_REASON = 'dry_run';
/** The reason recorded for a job that is applied to on the company's own site, whether the search or the job page says so. */
export const EXTERNAL_APPLY_REASON = 'external_apply';
/** The reason recorded for a job whose description scored below AI_MATCH_MIN_SCORE against the resume, as `low_match:<score>`. */
export const LOW_MATCH_REASON = 'low_match';
/** The reason recorded when a run meets a job the owner discarded on the dashboard: it is never applied to or opened. */
export const DISCARDED_REASON = 'discarded';
/** The reason recorded for a job the match gate could not score, as `match_unscored: <why>`; a later run tries it again. */
export const MATCH_UNSCORED_REASON = 'match_unscored';

/** An error no login or retry can fix; the run stops and the message is shown as is. */
export class FatalPortalError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'FatalPortalError';
  }
}

export interface QaPair {
  question: Question;
  answer: Answer;
  /** True when the drawer would not take this answer (the questionnaire ended with fill_not_accepted on it). */
  rejected?: boolean;
}

export interface ApplyOutcome {
  status: ApplicationStatus;
  reason?: string;
  qa: QaPair[];
  screenshot?: string;
  stopRequested?: boolean;
  /** Why the run stops, when `stopRequested` is set for a reason other than the person asking (a fatal error after a submit, say). */
  stopReason?: string;
  /**
   * The job's description as the page or the search gave it, for the links and email addresses it holds (spec section 9). The
   * runner scans it into `jd-contacts.jsonl`; it is never written to the application records.
   */
  description?: { html?: string; text?: string };
  /**
   * True when the Apply button was clicked for this job and the site did not refuse the application. After the click the job
   * may have been submitted whatever the outcome reads, so a failure that carries this flag counts toward the run's cap and
   * is not tried again automatically.
   */
  submitAttempted?: boolean;
  /**
   * The message the site refused the application with, when it did: Naukri shows one on every Apply once the account's
   * applications for the day are used up, those made by hand included. Nothing was submitted, so the job stays open to a later
   * run. A second refusal in a row stops the run, since the site then refuses the rest too.
   */
  refusal?: string;
  /**
   * The job with what its page said about it (skills, salary, counts), when the page was read. The runner records this in
   * place of the job it handed over; an outcome without it records the job as it was.
   */
  job?: JobRef;
  /** Set on a failure that came from a question no tier could answer: the question it stopped at. The runner records it. */
  blockedBy?: BlockingQuestion;
  /** How the resume fits the job, when the gate scored it (AI_MATCH_JOBS); the runner records it. */
  match?: JobMatch;
}

export interface ApplyRunContext {
  runId: string;
  /** Whether the run has been asked to stop (Ctrl+C), for a portal that waits on the owner within a job. */
  shouldStop?: () => boolean;
}

/** What came of opening a company-site job on its own site (see `Portal.openCompanySite`). */
export interface CompanySiteOutcome {
  result: CompanySiteResult;
  /** One line: what went wrong, for `failed`; what the page showed, for `no_button`. */
  detail?: string;
  /**
   * The address of the company's page the press opened, as its tab reported it: an https address off the job site, of at most
   * COMPANY_URL_MAX_CHARS characters (storage/company-site-store). The runner keeps it as the open's `companyUrl`.
   */
  companyUrl?: string;
  /**
   * Set when the site showed something only the owner can deal with, or that every later open would meet too (a check or a
   * sign-in page on Indeed or Wellfound, a Naukri session that could not be put right, Naukri's error message after the press,
   * as once its applications for the day are used up): the runner records this open and opens no more jobs in this run. It comes
   * with `failed`, or with `opened` when the press was made before the page showed.
   */
  stopOpens?: boolean;
}

/** What came of reading a company-site job's page for its description (see `Portal.readCompanySiteJob`). */
export interface CompanySiteRead {
  /** The job with what its page said about it (skills, salary, counts) when the page was read, or as it was given. */
  job: JobRef;
  /** The job's description as its page gave it; left out when none was read. */
  description?: { html?: string; text?: string };
  /** One line on why nothing was read: the link, the page, or the session. */
  detail?: string;
  /**
   * Set when the site showed something only the owner can deal with (a sign-in page or a check on Indeed, a Naukri session that
   * could not be put right): the runner reads no more jobs in this run, since every later read would meet it too.
   */
  stop?: boolean;
}

/** What a status sync found, for the line its caller prints. */
export interface SyncSummary {
  /** Applications the portal lists for the account. */
  applications: number;
  /** Applications a recruiter has acted on (viewed, shortlisted, and so on), by the portal's own count when it gives one. */
  recruiterActions: number;
  /**
   * Applications whose newest status differs from the one the last sync stored. One the sync sees for the first time is not
   * here, since nothing earlier is known to compare with.
   */
  changed: Array<{ jobId: string; title: string; company: string; from?: string; to?: string }>;
  /** Whether a snapshot of how the profile is doing was recorded. */
  performance: boolean;
}

export interface Portal {
  readonly id: PortalId;
  ensureLoggedIn(): Promise<void>;
  search(filters: SearchFilters): AsyncIterable<JobRef>;
  /** An error thrown here becomes a failed record for the job, unless it is a FatalPortalError, which ends the run with no record. */
  apply(job: JobRef, answer: QuestionAnswerer, run: ApplyRunContext): Promise<ApplyOutcome>;
  /**
   * The jobs the search has left out since the last call because they are applied to on the company's own site, so the
   * runner can record them for the dashboard's Skipped page. Each job is handed over once.
   */
  takeLeftOut?(): JobRef[];
  /**
   * Opens a job that is applied to on the company's own site the way the site offers it (spec 2026-11-08, section 2.3): goes to
   * the job, presses only the site's own company-site control, closes the company's page as soon as it has loaded (nothing in
   * it is read, typed, or pressed; only its tab's address is kept), and says what came of it. It never applies to anything. An
   * ordinary failure comes back as `failed` with a one-line detail and is never thrown; a FatalPortalError (the site refusing
   * the browser) is thrown and ends the run. `stopOpens` asks the runner to open no more jobs in this run.
   */
  openCompanySite?(job: JobRef, run: ApplyRunContext): Promise<CompanySiteOutcome>;
  /**
   * Reads a company-site job's own page on the job site for its description, so the job can be scored
   * (AI_MATCH_COMPANY_SITE_JOBS): goes to the job's page and reads it, and presses nothing there (no Apply, no company-site
   * control, no Save). It never applies to anything. An ordinary failure (a page that will not load, a job that has gone, a
   * link that leaves the site, no description) comes back as `detail` and is never thrown; a FatalPortalError is thrown and
   * ends the run. `stop` asks the runner to read no more jobs in this run.
   */
  readCompanySiteJob?(job: JobRef, run: ApplyRunContext): Promise<CompanySiteRead>;
  close(): Promise<void>;
  /**
   * Counts the portal kept while it ran, by name, read when the run ends. The runner records `leftOutCompanySite` (jobs the
   * search found but left out because they are applied to on the company's own site) and `leftOutUntrusted` (jobs left
   * out because their link is not an https address on the portal's own site); a name the portal does not give counts as 0.
   */
  stats?(): Record<string, number>;
  /**
   * Pulls what the portal itself says about the applications made (viewed, shortlisted, and so on) and about how the profile
   * is doing, and records it. It needs the portal's browser, so it is called while the portal is open. An error thrown here
   * means the sync did not complete; whatever it had read by then is kept.
   */
  syncStatuses?(): Promise<SyncSummary>;
}
