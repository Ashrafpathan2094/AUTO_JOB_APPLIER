export type PortalId = 'naukri' | 'indeed' | 'wellfound';

export interface JobRef {
  portal: PortalId;
  id: string;
  title: string;
  company: string;
  location?: string;
  url: string;
  postedAt?: string;
  experience?: string;
  salary?: string;
  /** Where the application happens: on the portal itself, or on the company's own site. Unknown when the source does not say. */
  applyType?: 'portal' | 'company_site';
}

export interface SearchFilters {
  keywords: string[];
  locations: string[];
  experienceYears?: number;
  salaryMinLpa?: number;
  jobAgeDays?: number;
  maxPages: number;
}

export type QuestionType = 'single' | 'multi' | 'select' | 'text' | 'number' | 'date';

export const CHOICE_TYPES: ReadonlySet<QuestionType> = new Set<QuestionType>(['single', 'multi', 'select']);

export interface Question {
  key: string;
  text: string;
  type: QuestionType;
  options?: string[];
  required: boolean;
  dateFormat?: string;
}

export type AnswerSource = 'rule' | 'cache' | 'ai' | 'human';

export interface Answer {
  optionIndexes?: number[];
  text?: string;
  source: AnswerSource;
  provider?: string;
  model?: string;
  confidence?: number;
}

export type AnswerResult =
  | { kind: 'answer'; answer: Answer }
  | { kind: 'skip_job' }
  | { kind: 'stop_run' }
  | { kind: 'unanswered' };

export interface AnswerContext {
  job: JobRef;
}

export type QuestionAnswerer = (question: Question, context: AnswerContext) => Promise<AnswerResult>;

export type ApplicationStatus = 'applied' | 'skipped' | 'failed';

export interface ApplicationRecord {
  id: string;
  runId: string;
  portal: PortalId;
  job: JobRef;
  status: ApplicationStatus;
  reason?: string;
  questionsAsked: number;
  dryRun: boolean;
  startedAt: string;
  finishedAt: string;
  screenshot?: string;
  /** True when the Apply button was clicked, so the job may have been submitted even if the outcome is a failure. */
  submitAttempted?: boolean;
}

export interface QaRecord {
  applicationId: string;
  runId: string;
  question: Question;
  answer: Answer;
  at: string;
  /** True when the portal would not take this answer. A rejected answer is never reused from the cache. */
  rejected?: boolean;
}
