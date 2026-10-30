import type { Answer, ApplicationStatus, JobRef, PortalId, Question, QuestionAnswerer, SearchFilters } from '../core/types';

/** The outcome reason recorded when a dry run stops before submitting. */
export const DRY_RUN_REASON = 'dry_run';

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
  /**
   * True when the Apply button was clicked for this job. After the click the job may have been submitted whatever the
   * outcome reads, so a failure that carries this flag counts toward the run's cap and is not tried again automatically.
   */
  submitAttempted?: boolean;
  /**
   * The job with what its page said about it (skills, salary, counts), when the page was read. The runner records this in
   * place of the job it handed over; an outcome without it records the job as it was.
   */
  job?: JobRef;
}

export interface ApplyRunContext {
  runId: string;
}

export interface Portal {
  readonly id: PortalId;
  ensureLoggedIn(): Promise<void>;
  search(filters: SearchFilters): AsyncIterable<JobRef>;
  /** An error thrown here becomes a failed record for the job, unless it is a FatalPortalError, which ends the run with no record. */
  apply(job: JobRef, answer: QuestionAnswerer, run: ApplyRunContext): Promise<ApplyOutcome>;
  close(): Promise<void>;
  /**
   * Counts the portal kept while it ran, by name, read when the run ends. The runner records `leftOutCompanySite` (jobs the
   * search found but left out because they are applied to on the company's own site) and `leftOutUntrusted` (jobs left
   * out because their link is not an https address on the portal's own site); a name the portal does not give counts as 0.
   */
  stats?(): Record<string, number>;
}
