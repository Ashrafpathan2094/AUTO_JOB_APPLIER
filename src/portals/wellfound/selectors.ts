/**
 * Every address, selector, text marker, and timing the Wellfound portal uses, each marked with what it was seen on
 * (docs/superpowers/specs/2026-11-07-wellfound-facts.md) or as a hypothesis. A hypothesis is replaced from a capture under
 * data/wellfound/captures/, never from a second guess.
 */

export const WELLFOUND_HOST = 'wellfound.com';

export const WELLFOUND_URLS = {
  origin: 'https://wellfound.com',
  /** The jobs feed; the home page goes there when logged in (seen 2026-11-06). */
  jobs: 'https://wellfound.com/jobs',
  /** The account's applications (seen 2026-11-07: JobApplication entries with their jobListing). */
  applications: 'https://wellfound.com/jobs/applications',
  /** A job's page (seen 2026-11-07: `/jobs/<id>-<slug>`). */
  job: (id: string, slug: string): string => `https://wellfound.com/jobs/${encodeURIComponent(id)}-${encodeURIComponent(slug)}`,
} as const;

export const SELECTORS = {
  /**
   * The job's own part of its page, holding its title and its Apply buttons (seen 2026-11-07). The left navigation
   * (`nav[data-test="CandidateLeftNav"]`) has an "Applied" link to the applications page, which says nothing about the job.
   */
  jobDetail: '[data-test="JobDetail"]',
  /** Page parts whose links and buttons are never the job's own: navigation, header, side columns. */
  landmarks: 'nav, header, aside, [role="navigation"], [role="banner"]',
  /**
   * The apply panel's content (seen 2026-11-07: a div[data-test="JobApplication-Modal"] inside a role="dialog" aria-modal
   * container). The page has other role="dialog" elements, a hidden help widget's among them, so the role alone is not enough.
   */
  dialog: '[data-test="JobApplication-Modal"]',
  /** The panel's headings: "Apply to", the company (an h3 link), the job's title (an h4), "Your Application" (seen 2026-11-07). */
  panelHeadings: 'h1, h2, h3, h4, h5, h6',
  /** Send application (seen 2026-11-07: enabled with the note box empty). */
  sendButton: 'button[data-test="JobApplicationModal--SubmitButton"]',
  /**
   * What follows Send (seen 2026-11-07 on the first live application): the panel closes and the job's Apply buttons become
   * "Undo" with the time left, a five-minute window before Wellfound sends the application; the applications page lists it only after.
   * The tool reads this as sent and never presses it.
   */
  undoButton: '[data-test="JobApplicationUndoButton"]',
  /** The rendered description (seen 2026-11-07: a div whose class starts styles_description). */
  description: '[class^="styles_description"], [class*=" styles_description"]',
  /** Cloudflare's Turnstile box (hypothesis: Wellfound's settings carry a Turnstile key; none was seen). */
  turnstile: 'iframe[src*="challenges.cloudflare.com"]',
  /** reCAPTCHA's "I'm not a robot" box, as on Indeed (hypothesis on Wellfound). */
  recaptchaBox: 'iframe[src*="/recaptcha/"][src*="/anchor"][src*="size=normal"], iframe[src*="/recaptcha/"][src*="/anchor"][src*="size=compact"]',
} as const;

export const TEXT = {
  /** The job page's apply buttons (seen 2026-11-07: "Apply" and "Apply now"). */
  apply: /^apply( now)?$/i,
  /** A job applied to already (hypothesis). */
  applied: /^applied\b/i,
  /** The panel's own buttons (seen 2026-11-07). */
  send: /^send application$/i,
  cancel: /^cancel$/i,
  /** No control matching this is ever pressed outside the live Send. */
  forbidden: /send|submit/i,
  /** A check page by its title (hypothesis: none was seen on Wellfound). */
  checkTitle: /just a moment|verify you are|attention required|captcha|access denied/i,
  /** A check in the address path. */
  checkPath: /challenge|captcha/i,
  /**
   * A confirmation in a status message after Send (hypothesis: the first live application showed only the Undo button). Read
   * only in live regions, never in the page's text, where a job description can say "applied to".
   */
  sent: /application (was |has been )?sent|you('ve| have) applied|applied to/i,
  /**
   * An alert in the panel that says the application was not taken (hypothesis: none was seen). Only such an alert, with Send
   * still in the panel, is a refusal; any other alert after Send ("Sending...") is watched past.
   */
  refusal: /could ?n['o]?t|unable|failed|error|try again|went wrong|required|too (long|short)|limit|no longer|not accepting/i,
} as const;

/** Live regions, where a status message or a toast shows. */
export const LIVE_REGIONS = '[role="status"], [role="alert"], [aria-live="polite"], [aria-live="assertive"]';

export const BEHAVIOUR = {
  /** How long a page gets to settle after a load before it is read. */
  settleMs: 1500,
  /** How long, after Send, the page gets to show how the application ended. */
  afterSendMs: 30000,
} as const;
