import type { Answer, ApplicationStatus, JobRef, PortalId, Question, QuestionAnswerer, SearchFilters } from '../core/types';

/** The outcome reason recorded when a dry run stops before submitting. */
export const DRY_RUN_REASON = 'dry_run';

export interface QaPair {
  question: Question;
  answer: Answer;
}

export interface ApplyOutcome {
  status: ApplicationStatus;
  reason?: string;
  qa: QaPair[];
  screenshot?: string;
  stopRequested?: boolean;
}

export interface ApplyRunContext {
  runId: string;
}

export interface Portal {
  readonly id: PortalId;
  ensureLoggedIn(): Promise<void>;
  search(filters: SearchFilters): AsyncIterable<JobRef>;
  apply(job: JobRef, answer: QuestionAnswerer, run: ApplyRunContext): Promise<ApplyOutcome>;
  close(): Promise<void>;
}
