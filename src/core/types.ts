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

  // Enrichment. Every field is optional: a source that does not say leaves it out. The search reply fills in `tags` and
  // `logoUrl`; the job page's details reply fills in the rest when the job is applied to.
  /** The key skills the job page lists: the ones the poster marked preferred, then the others. */
  skills?: { preferred: string[]; other: string[] };
  /** The tags the search reply attaches to the job. */
  tags?: string[];
  salaryText?: string;
  experienceText?: string;
  /** Openings, as the job page counts them. */
  vacancy?: number;
  /** How many people had applied, and how many had viewed the job, when the page was read. */
  applyCount?: number;
  viewCount?: number;
  employmentType?: string;
  /** Where the work is done (office, home, hybrid), as the job page words it. */
  workMode?: string;
  role?: string;
  industry?: string;
  functionalArea?: string;
  /** The start of the job description as plain text: tags stripped, whitespace collapsed, at most 600 characters. */
  descriptionExcerpt?: string;
  /** The employer's logo, an https address. */
  logoUrl?: string;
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

/** The search and exclusion settings a run used, as they stood when it began. */
export interface RunFilters {
  keywords: string[];
  locations: string[];
  experienceYears?: number;
  jobAgeDays?: number;
  maxPages: number;
  excludeTitleKeywords: string[];
  requireTitleKeywords: string[];
  excludeCompanies: string[];
}

/** The limits a run used: applications in the run and per company, and failures in a row before it stops. */
export interface RunCaps {
  perRun: number;
  perCompany: number;
  consecutiveFailures: number;
}

export interface RunCounts {
  applied: number;
  /** Skipped jobs by reason. The reason is the text before any colon, so `excluded_title:senior` counts as `excluded_title`. */
  skipped: Record<string, number>;
  failed: number;
  /** Jobs the search found that were left out because they are applied to on the company's own site. */
  leftOutCompanySite: number;
  /** Jobs the search found that were left out because their link is not an https naukri.com address. */
  leftOutUntrusted: number;
}

/**
 * A line of `runs.jsonl`: a run writes `started` when it begins and `finished` when it ends. A `started` line with no
 * `finished` line is a run in progress, or one that died; the heartbeat file tells which.
 */
export interface RunEvent {
  runId: string;
  portal: PortalId;
  event: 'started' | 'finished';
  /** When the event happened, as ISO text. */
  at: string;
  dryRun: boolean;
  filters: RunFilters;
  caps: RunCaps;
  /** Only on `finished`. */
  counts?: RunCounts;
  /** Only on `finished`: why the run stopped before it ran out of jobs, when it did. */
  stoppedBecause?: string;
}
