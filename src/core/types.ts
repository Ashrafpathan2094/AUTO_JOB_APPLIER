export type PortalId = 'naukri' | 'indeed' | 'wellfound' | 'linkedin';

/**
 * Where a found link or address came from: one of the sites the tool applies on. LinkedIn is both a site the tool applies on
 * (its Easy Apply jobs) and the place its posts are read from (`npm run posts`), whose addresses and links carry the same id.
 */
export type ContactSite = PortalId;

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

/**
 * Where an answer came from. `guess` is the last resort when no other source could answer (GUESS_UNKNOWN_ANSWERS); `note` is
 * a note written for one job's open question (Wellfound), never cached or handed to another job.
 */
export type AnswerSource = 'rule' | 'cache' | 'ai' | 'human' | 'guess' | 'note';

export interface Answer {
  optionIndexes?: number[];
  text?: string;
  source: AnswerSource;
  provider?: string;
  model?: string;
  confidence?: number;
  /**
   * On a typed answer the AI wrote: the version of the rules for typed answers it was written under (TYPED_ANSWER_STYLE at
   * the time, in src/ai/prompt.ts). An answer saved before those rules has none, and the answer cache asks the AI for it again.
   */
  style?: number;
}

export type AnswerResult =
  | { kind: 'answer'; answer: Answer }
  | { kind: 'skip_job' }
  | { kind: 'stop_run' }
  | { kind: 'unanswered' };

export interface AnswerContext {
  job: JobRef;
  /** On a retry after the site refused an answer: that answer, which the saved-answers tier must not hand back. */
  rejected?: Answer;
}

export type QuestionAnswerer = (question: Question, context: AnswerContext) => Promise<AnswerResult>;

export type ApplicationStatus = 'applied' | 'skipped' | 'failed';

/** The question an application stopped at because no answer tier could answer it. */
export interface BlockingQuestion {
  text: string;
  type: QuestionType;
  options?: string[];
}

/**
 * How a resume fits a job, as the AI judged it from the job's description (AI_MATCH_JOBS). Every text has contact details replaced.
 */
export interface JobMatch {
  /** A whole number from 0 (no fit) to 100 (a full fit). */
  score: number;
  /** One line, at most 300 characters, on how the resume fits the job. */
  summary: string;
  /** What the job asks for that the resume shows: at most 5 items, each at most 120 characters. */
  met?: string[];
  /** What the job asks for that the resume lacks: at most 5 items, each at most 120 characters. */
  gaps?: string[];
  /** The AI provider that scored it. */
  provider: string;
  /** The model that scored it. */
  model: string;
}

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
  /** On a job that failed as `unanswered_question`: the question it stopped at. Earlier records lack it. */
  blockedBy?: BlockingQuestion;
  /** How the resume fits the job, when the run scored it (AI_MATCH_JOBS). Earlier records lack it. */
  match?: JobMatch;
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

/** One step in a site's own timeline for an application, such as Naukri's 4, "Application Viewed", or Indeed's "Interviewing". */
export interface NaukriStatusEntry {
  /** Naukri's status id (1 Applied, 2 Application Sent, 4 Application Viewed, 10 Resume Viewed so far), 0 when the site sent none. */
  id: number;
  /** The status as the site words it. A value not seen before is stored as it comes. */
  value: string;
  /**
   * When it happened, as the site gave it: Naukri's text without a zone is Indian Standard Time; an Indeed status is dated by
   * the sync that first saw it, as ISO text. Empty when the site gave no date.
   */
  at: string;
}

/**
 * A line of a site's status file (`naukri-status.jsonl`, `indeed-status.jsonl`): what the site says about one application
 * at one sync. A sync writes a line for an application only when something changed since its newest line, so each file is a
 * change log. The openness, match, activity, and applicant fields are Naukri's alone.
 */
export interface StatusSnapshot {
  portal: PortalId;
  jobId: string;
  /** When the sync that wrote the line ran, as ISO text. */
  syncedAt: string;
  title: string;
  company: string;
  location?: string;
  /** Whether the job still takes applications. */
  isOpen?: boolean;
  /** Naukri's own match between the profile and the job, 0 to 100. */
  arsScore?: number;
  /** Naukri's note on how active the job is, as it words it. */
  jobActivity?: string;
  logoUrl?: string;
  statuses: NaukriStatusEntry[];
  /** How many people applied to the job. Read for the applications the bot made. */
  totalApplicants?: number;
  /** How well the profile fits the job, as Naukri rates it: LOW, MEDIUM, HIGH, or COMPLETE. */
  matchScore?: string;
  /** Which parts of the profile match the job. A part Naukri does not report is left out. */
  matching?: {
    industry?: boolean;
    experience?: boolean;
    functionalArea?: boolean;
    keySkills?: boolean;
    earlyApplicant?: boolean;
    location?: boolean;
  };
}

/** Naukri's snapshots are status snapshots like any site's; the name stays for the code that handles Naukri's alone. */
export type NaukriStatusSnapshot = StatusSnapshot;

/**
 * A line of `naukri-performance.jsonl`, one per sync: how the profile is doing on Naukri. A part of Naukri's reply the sync
 * could not read is left out rather than written as zero.
 */
export interface PerformanceSnapshot {
  /** When the sync ran, as ISO text. */
  syncedAt: string;
  /**
   * `refresh` when the daily profile refresh (npm run refresh) wrote the line rather than a sync: the figures are the same, but
   * no application's status was read, so the dashboard does not count the line as a sync. Absent on a sync's line.
   */
  source?: 'refresh';
  /**
   * Times the profile came up in recruiters' searches over the last 7 days, and per day (the days sum to the total). Days are
   * labelled as Naukri gives them. `changePercent` is Naukri's percentageChange, one figure whatever `days` says (172 for 7, 30
   * and 90 days alike on 2026-10-31, with or without totalAppearances), kept as changePercent for the record and never shown as
   * a comparison of periods.
   */
  searchAppearances7d: { total: number; changePercent?: number; byDay: Array<{ day: string; count: number }> };
  /**
   * The same over the last 90 days, per month. Its `changePercent` is the same one figure as the 7 days', kept for the record
   * and never shown as a comparison of periods.
   */
  searchAppearances90d: { total: number; changePercent?: number; byMonth: Array<{ month: string; count: number }> };
  /** What recruiters did with the profile over the last 90 days (views, downloads, and the like), in all. */
  recruiterActions90d?: number;
  /** The words recruiters searched when they found the profile, most searched first. */
  searchedKeywords: Array<{ keyword: string; count: number }>;
  /**
   * How the applications of the last 90 days match their jobs, by Naukri's rating, and which parts of the profile matched.
   * Every figure but `total` is a percentage of `total`, as Naukri gives it; the numbers of applications behind them are kept
   * in `counts` and `fieldCounts` when Naukri sends them.
   */
  matchScore90d?: {
    /** How many applications the percentages are of. */
    total: number;
    complete: number;
    high: number;
    medium: number;
    low: number;
    /** Percentage of the applications whose job matched each part of the profile: industry, experience, functionalArea, keySkills, earlyApplicant, location. */
    fields: Record<string, number>;
    counts?: { complete: number; high: number; medium: number; low: number };
    fieldCounts?: Record<string, number>;
  };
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

/** The limits a run used: applications in the run, per company, and per day, and failures in a row before it stops. */
export interface RunCaps {
  perRun: number;
  perCompany: number;
  /** Applications on the site in one day. Runs from before the daily limit (2026-11-01) have none. */
  perDay?: number;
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

/** The stages the owner can put an application in by hand. */
export const ANNOTATION_STAGES = ['applied', 'viewed', 'shortlisted', 'interview', 'offer', 'rejected', 'withdrawn'] as const;

export type AnnotationStage = (typeof ANNOTATION_STAGES)[number];

/**
 * A line of `annotations.jsonl`, written by the dashboard: the owner's own stage, note, tags, and follow-up for one
 * application. A field a line leaves out keeps its earlier value, and a field set to null clears it.
 */
export interface Annotation {
  portal: PortalId;
  jobId: string;
  /** When the line was written, as ISO text. */
  at: string;
  stage?: AnnotationStage | null;
  note?: string | null;
  tags?: string[] | null;
  /** A calendar day, YYYY-MM-DD. */
  followUpAt?: string | null;
  starred?: boolean | null;
  /** When the owner marked on the dashboard that they applied to this job by hand (a job the tool skipped), as ISO text. */
  appliedByHandAt?: string | null;
  /** When the owner discarded this skipped job on the dashboard (never to be applied to), as ISO text. A job is discarded or applied by hand, never both. */
  discardedAt?: string | null;
  /** The keys of the questions whose answers the owner marked as wrong. */
  wrongQa?: string[] | null;
}

/** An application's annotation once its lines are merged: the newest value of each field, with cleared fields absent. */
export type MergedAnnotation = { [K in keyof Annotation]: Exclude<Annotation[K], null> };
