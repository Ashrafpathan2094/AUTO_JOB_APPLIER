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
  /** The apply panel (seen 2026-11-07). */
  dialog: '[role="dialog"]',
  /** Send application (seen 2026-11-07: enabled with the note box empty). */
  sendButton: 'button[data-test="JobApplicationModal--SubmitButton"]',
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
  /** The page after Send (hypothesis until the first live application). */
  sent: /application (was |has been )?sent|you('ve| have) applied|applied to/i,
} as const;

export const BEHAVIOUR = {
  /** How long a page gets to settle after a load before it is read. */
  settleMs: 1500,
  /** How long, after Send, the page gets to show how the application ended. */
  afterSendMs: 30000,
} as const;
