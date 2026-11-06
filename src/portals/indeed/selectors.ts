/**
 * Every address, selector, text marker, and timing the Indeed portal uses. Each is marked "seen" with the date the phase 0
 * study (scripts/indeed-spike.ts, 2026-11-06, logged out) saw it, or "hypothesis": the application form, the applied marker,
 * the logged-in header, and My jobs were not seen, since the owner's login had gone into Naukri's profile. A hypothesis is
 * replaced from a capture under data/indeed/captures/, never from a second guess.
 */

export const INDEED_HOSTS = {
  /** The application form (seen 2026-11-06: every Apply now link led there). */
  apply: 'smartapply.indeed.com',
  /** The account's applications, the Applied tab (from Indeed's help pages). */
  myJobs: 'myjobs.indeed.com',
  /** The sign-in pages (hypothesis 2026-11-06; the study saw the title "Sign In | Indeed Accounts", not the host). */
  accounts: 'secure.indeed.com',
} as const;

export interface IndeedUrls {
  /** `https://<domain>`, the origin of the job pages and results pages. */
  origin: string;
  home: string;
  /** A cheap public results page whose embedded job data says whether the browser is logged in (seen 2026-11-06). */
  sessionProbe: string;
  /** The applications the account made. */
  myJobsApplied: string;
  /** The page of one job, by its key (seen 2026-11-06: `/viewjob?jk=<key>`). */
  viewJob(jobKey: string): string;
}

/** The addresses of one Indeed site, such as in.indeed.com (INDEED_DOMAIN). */
export function indeedUrls(domain: string): IndeedUrls {
  const origin = `https://${domain}`;
  return {
    origin,
    home: `${origin}/`,
    sessionProbe: `${origin}/jobs?q=software`,
    myJobsApplied: `https://${INDEED_HOSTS.myJobs}/applied`,
    viewJob: (jobKey) => `${origin}/viewjob?jk=${encodeURIComponent(jobKey)}`,
  };
}

/**
 * Where a results page embeds its job data (seen 2026-11-06): `window.mosaic.providerData[provider].metaData.<model>`. The
 * model holds `results` (15 to a page), `pageNumber`, and `loggedIn`; each result holds `jobkey`, `title`, `company`,
 * `formattedLocation`, `salarySnippet.text`, `pubDate`, `indeedApplyEnabled`, `redirectToThirdPartySite`, `appliedOrGreater`,
 * `expired`, `remoteLocation`, `jobTypes`, and `snippet`, among 120 fields.
 */
export const JOB_DATA = {
  provider: 'mosaic-provider-jobcards',
  model: 'mosaicProviderJobCardsModel',
} as const;

/** Every CSS selector the Indeed portal uses. Comma-separated alternatives are tried together by Playwright. */
export const SELECTORS = {
  // Header
  /** The Sign in link of a logged-out header (seen 2026-11-06). */
  signInLink: '[data-gnav-element-name="SignIn"]',
  /** The account menu of a logged-in header (hypothesis 2026-11-06: the logged-in header was not seen). */
  accountMenu: '[data-gnav-element-name="AccountMenu"], [aria-label*="account" i][aria-haspopup]',

  // Search results
  /** A result card carries the job key in data-jk (seen 2026-11-06: 16 elements on page one, one per job and one more). */
  jobCard: '[data-jk]',
  /** The next-page link (seen 2026-11-06, with start=10). */
  paginationNext: 'a[data-testid="pagination-page-next"]',

  // Job page
  /** The Apply now control of an Easily-apply job: a link to the application form (seen 2026-11-06 on three of three). */
  applyNow: 'a[data-testid="viewjob-indeed-apply"], button[data-testid="viewjob-indeed-apply"]',
  /** The Apply on company site button (seen 2026-11-06 on two of two). */
  companySiteApply: 'button[data-testid="viewjob-apply"], a[data-testid="viewjob-apply"]',
  /** The mark of a job already applied to (hypothesis 2026-11-06: none of the five study jobs was applied to). */
  appliedMarker: '[data-testid="viewjob-applied"], [data-testid*="applied" i]',

  // Application form (every one a hypothesis 2026-11-06: the form needs the login). The text fallbacks in TEXT are tried too.
  continueButton: 'button[data-testid="continue-button"], button[data-testid="ia-continueButton"]',
  submitButton: 'button[data-testid="ia-SubmitButton"], button[data-testid="submit-button"]',
  /** Error messages a step shows after Continue. Only visible matches with text count. */
  formAlert: '[role="alert"], [aria-live="assertive"], [data-testid*="error" i]',
  /** The resume choices of the resume step: a card or a radio per resume. */
  resumeChoice: '[data-testid*="ResumeCard" i], [data-testid*="resume" i] input[type="radio"], input[name*="resume" i]',
  fileInput: 'input[type="file"]',
} as const;

export const TEXT = {
  // Buttons of the form (hypotheses 2026-11-06). Matched against the whole button text, trimmed.
  continueButton: /^continue$/i,
  submitButton: /^submit( your)? application$/i,
  reviewButton: /^review( your)? application$/i,
  // Job page controls (the "Apply now" and "Apply on company site" texts were seen 2026-11-06; "Applied" is a hypothesis).
  applied: /^applied\b/i,
  companySite: /apply on company site/i,
  /** The title of a check page (hypothesis: no check appeared on any of the study's page loads). */
  checkTitle: /just a moment|verify you are|attention required|captcha|access denied/i,
  /** A check in the address path. */
  checkPath: /challenge|captcha/i,
  /** The sign-in page's title (seen 2026-11-06: page two of a logged-out search redirected to it). */
  loginTitle: /sign in \| indeed accounts/i,
  /** A sign-in page by its path (hypothesis). */
  loginPath: /\/account\/(login|signin)|\/auth\b/i,
  /** The confirmation after Submit, on the title or a heading (hypothesis). */
  submitted: /application (has been |was )?(submitted|sent)|you('ve| have) applied|applied to this job/i,
  /** The confirmation by its address path (hypothesis). */
  confirmationPath: /post-?apply|confirmation|success/i,
  /** An alert after Submit that says the application was not taken (hypothesis). */
  refusal: /no longer (accepting|available)|already applied|cannot be submitted|could not submit|limit/i,
  /** A label that marks its field required, or optional, in words. */
  requiredMark: /\(required\)|\*\s*$/i,
  optionalMark: /\(optional\)/i,
  /** The status words of My jobs, from Indeed's help pages, plus the plain ones. */
  statusWords: /application viewed|not selected|interviewing|offer received|hired|applied|submitted|draft/i,
} as const;

/** The kinds of step the application form shows (spec section 7.4). */
export type StepKind = 'phone' | 'contact' | 'resume' | 'experience' | 'questions' | 'documents' | 'review' | 'confirmation' | 'unknown';

/**
 * How a step is placed, by its address path first and its headings second; the first rule that matches wins. Every rule is a
 * hypothesis (2026-11-06) except the host of the form.
 */
export const STEP_RULES: ReadonlyArray<{ kind: Exclude<StepKind, 'unknown'>; path?: RegExp; heading?: RegExp }> = [
  { kind: 'phone', path: /phone|verify/i, heading: /verify.*phone|phone (number )?verification|enter the code/i },
  { kind: 'confirmation', path: TEXT.confirmationPath, heading: TEXT.submitted },
  { kind: 'review', path: /review/i, heading: /review your application/i },
  { kind: 'contact', path: /contact/i, heading: /contact information/i },
  { kind: 'resume', path: /resume/i, heading: /\bresume\b|\bcv\b/i },
  { kind: 'experience', path: /experience|work-?history/i, heading: /relevant experience|past job|work experience/i },
  { kind: 'questions', path: /question/i, heading: /question/i },
  { kind: 'documents', path: /document|cover-?letter|supporting/i, heading: /cover letter|supporting document|document/i },
];

export const BEHAVIOUR = {
  /** How long a page gets to settle after a load or a Continue before it is read. */
  settleMs: 1500,
  /** The most steps one application form may show. */
  maxStepsPerJob: 15,
  /** How long to wait, after Continue, for the step to change or an error to show. */
  afterContinueMs: 8000,
  /** What a date input takes from fill(): Playwright fills a date input in ISO form. */
  dateInputFormat: 'YYYY-MM-DD',
  /** The most times My jobs is scrolled for more applications. */
  myJobsMaxPages: 10,
} as const;
