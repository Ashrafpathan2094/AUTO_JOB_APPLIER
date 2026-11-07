import type {
  Answer,
  ApplicationStatus,
  BlockingQuestion,
  JobRef,
  PortalId,
  Question,
  QuestionAnswerer,
  SearchFilters,
} from '../core/types';

/** The outcome reason recorded when a dry run stops before submitting. */
export const DRY_RUN_REASON = 'dry_run';
/** The reason recorded for a job that is applied to on the company's own site, whether the search or the job page says so. */
export const EXTERNAL_APPLY_REASON = 'external_apply';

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
}

export interface ApplyRunContext {
  runId: string;
  /** Whether the run has been asked to stop (Ctrl+C), for a portal that waits on the owner within a job. */
  shouldStop?: () => boolean;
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
