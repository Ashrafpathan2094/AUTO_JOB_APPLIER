/**
 * Every address, selector, text marker, and timing the Indeed portal uses. Each is marked "seen" with the date it was seen on
 * Indeed's pages (the study of scripts/indeed-spike.ts and the tool's own dry runs and syncs, 2026-11-06, logged out and then
 * logged in), or "hypothesis". Still hypotheses: the applied mark on a job page, the confirmation after Submit, an alert's
 * markup, and the contact, experience, documents, and phone steps. A hypothesis is replaced from a capture under
 * data/indeed/captures/, never from a second guess.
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
  /** The account menu of a logged-in header (seen 2026-11-06, with Myjobs, Inbox, and Notifications beside it). */
  accountMenu: '[data-gnav-element-name="AccountMenu"], [aria-label*="account" i][aria-haspopup]',

  // Job page
  /** The Apply now control of an Easily-apply job: a link to the application form (seen 2026-11-06 on three of three). */
  applyNow: 'a[data-testid="viewjob-indeed-apply"], button[data-testid="viewjob-indeed-apply"]',
  /** The Apply on company site button (seen 2026-11-06 on two of two). */
  companySiteApply: 'button[data-testid="viewjob-apply"], a[data-testid="viewjob-apply"]',
  /**
   * The mark of a job already applied to (hypothesis 2026-11-06: none of the five study jobs was applied to), named like the
   * job page's seen test ids (viewjob-indeed-apply, viewjob-apply). Only this exact id: any test id holding "applied" (a header
   * count, a filter) would mark a job applied after a reload. An Apply control that reads Applied still counts (TEXT.applied),
   * and the search leaves out the jobs its data marks applied (appliedOrGreater).
   */
  appliedMarker: '[data-testid="viewjob-applied"]',

  // Application form, on smartapply.indeed.com in the same tab (seen 2026-11-06 with the owner logged in). The text fallbacks
  // in TEXT are tried too.
  /**
   * Seen on the resume step (with hidden twins hp-continue-button-0 to 2, which firstVisible passes over). The questions
   * step's Continue carries a hashed test id instead, so it is found by its name.
   */
  continueButton: 'button[data-testid="continue-button"], button[data-testid="ia-continueButton"]',
  /** Seen on the review step, disabled for a moment after the step loads. */
  submitButton: 'button[data-testid="submit-application-button"], button[name="submit-application"]',
  /** Error messages a step shows after Continue. Only visible matches with text count. */
  formAlert: '[role="alert"], [aria-live="assertive"], [data-testid*="error" i]',
  /**
   * The resume choices of the resume step: the owner's Indeed resume is a radio named resume-selection, checked (seen
   * 2026-11-06); the other alternatives are hypotheses.
   */
  resumeChoice: 'input[name="resume-selection"], [data-testid*="ResumeCard" i], [data-testid*="resume" i] input[type="radio"], input[name*="resume" i]',
  /**
   * The headings that carry the job's title on every step of the form (seen 2026-11-06): they say nothing about the step, so
   * the reader leaves them out, and a job called "Phone Verification Executive" cannot pass for a phone step.
   */
  jobTitleHeading: '#ia-JobHeader-title, #ia-JobInfoCard-header-title',
  /** reCAPTCHA's token field and its box, on every step (seen 2026-11-06): never read, filled, or saved. */
  recaptcha: 'textarea[name="g-recaptcha-response"], [data-testid="captcha"]',
  /**
   * reCAPTCHA's "I'm not a robot" box (seen 2026-11-07 on the review step, just above Submit, which stays disabled until a
   * person ticks it). Indeed checks every visitor invisibly (that frame carries size=invisible and is hidden) and adds this
   * box when the check scores the session low. The tool never ticks it, reads it, or works around it.
   */
  recaptchaBox: 'iframe[src*="/recaptcha/"][src*="/anchor"][src*="size=normal"], iframe[src*="/recaptcha/"][src*="/anchor"][src*="size=compact"]',
} as const;

export const TEXT = {
  // Buttons of the form, matched against the whole button text, trimmed. Continue, Submit your application, and Apply anyway
  // were seen 2026-11-06; Review your application is a hypothesis. "Continue applying" is the button of the step after Apply
  // anyway (seen 2026-11-08: .../questions-module/supporting-info, "Help Indeed learn more about why you're applying", with an
  // optional "Reason for applying" box), which the walker could not move past, so those jobs ended with no outcome.
  continueButton: /^continue( applying)?$/i,
  submitButton: /^submit( your)? application$/i,
  reviewButton: /^review( your)? application$/i,
  applyAnyway: /^apply anyway$/i,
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
  /**
   * The page Apply now opens first, with a loading indicator and no field, which goes on to the first step by itself within
   * a few seconds (seen 2026-11-06).
   */
  loadingPath: /applybyapplyablejobid/i,
  /**
   * An alert after Submit that says the application was not taken (hypothesis). Narrow on purpose: an alert that only
   * mentions a limit ("Answer exceeds the character limit") or says the job is already applied to is no refusal.
   */
  refusal: /no longer (accepting|available)|cannot be submitted|could not (be )?submit|unable to submit|daily (application )?limit|application limit|limit (has been |was )?reached/i,
  /** An alert after Submit that says the job is applied to: the application is in, whoever sent it (hypothesis). */
  alreadyAppliedNotice: /already applied/i,
  /** A label marked required: "(required)", a trailing asterisk, or "*required" (seen 2026-11-06 in an employer's own question). */
  requiredMark: /\(required\)|\*\s*required\s*$|\*\s*$/i,
  /** A label marked optional in words. */
  optionalMark: /\(optional\)/i,
} as const;

/**
 * The kinds of step the application form shows (spec section 7.4), plus Indeed's warning that the answers do not meet the
 * employer's requirements (`requirements`), after which the owner always applies anyway (owner's decision, 2026-11-06).
 */
export type StepKind =
  | 'phone'
  | 'contact'
  | 'resume'
  | 'experience'
  | 'questions'
  | 'requirements'
  | 'documents'
  | 'review'
  | 'confirmation'
  | 'unknown';

/**
 * How a step is placed, by its address path first and its headings second; the first rule that matches wins. Seen
 * 2026-11-06: /beta/indeedapply/form/resume-selection-module/resume-selection, .../questions-module/questions/1 (with an h1
 * "Answer these questions from the employer"), and .../review-module; the page's first h1 is always the job's title, so
 * the address decides. The other rules are hypotheses.
 */
export const STEP_RULES: ReadonlyArray<{ kind: Exclude<StepKind, 'unknown'>; path?: RegExp; heading?: RegExp }> = [
  { kind: 'phone', path: /phone|verify/i, heading: /verify.*phone|phone (number )?verification|enter the code/i },
  { kind: 'confirmation', path: TEXT.confirmationPath, heading: TEXT.submitted },
  { kind: 'review', path: /review/i, heading: /review your application/i },
  { kind: 'contact', path: /contact/i, heading: /contact information/i },
  { kind: 'resume', path: /resume/i, heading: /\bresume\b|\bcv\b/i },
  { kind: 'experience', path: /experience|work-?history/i, heading: /relevant experience|past job|work experience/i },
  // Seen 2026-11-06 after the questions: .../questions-module/intervention, "It looks like you don't meet these employer
  // requirements", with Go back, Return to job search, and Apply anyway. Before `questions`, whose path it also matches.
  { kind: 'requirements', path: /intervention/i, heading: /meet these employer requirements/i },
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
  /**
   * How long Submit gets, once it shows, to turn enabled by itself: it is disabled for a moment after the review step loads
   * (seen 2026-11-06), and for good while reCAPTCHA's box waits for a person (seen 2026-11-07).
   */
  submitEnableMs: 10000,
  /** What a date input takes from fill(): Playwright fills a date input in ISO form. */
  dateInputFormat: 'YYYY-MM-DD',
  /** The most times My jobs is scrolled for more applications. */
  myJobsMaxPages: 10,
} as const;
