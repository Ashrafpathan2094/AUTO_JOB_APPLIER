/**
 * Every address, selector, text marker, and timing the Wellfound portal uses, each marked with what it was seen on
 * (docs/superpowers/specs/2026-11-07-wellfound-facts.md) or as a hypothesis. A hypothesis is replaced from a capture under
 * data/wellfound/captures/, never from a second guess.
 */

export const WELLFOUND_HOST = 'wellfound.com';

export const WELLFOUND_URLS = {
  origin: 'https://wellfound.com',
  /**
   * The jobs list (seen 2026-11-07): it opens on the account's saved search (role, place, skills, experience, as set on the
   * page and kept by Wellfound), lists startups with their jobs, and loads more as the page is scrolled.
   */
  jobs: 'https://wellfound.com/jobs',
  /** The account's applications (seen 2026-11-07: JobApplication entries with their jobListing). */
  applications: 'https://wellfound.com/jobs/applications',
  /** A job's own page (seen 2026-11-07: `/jobs/<id>-<slug>`). */
  job: (id: string, slug: string): string => `https://wellfound.com/jobs/${encodeURIComponent(id)}-${encodeURIComponent(slug)}`,
  /**
   * The jobs list with a job's popup open (seen 2026-11-07: Learn more puts `?job_listing_slug=<id>-<slug>` in the address,
   * and loading that address opens the same popup over the list's first startups).
   */
  jobPopup: (id: string, slug: string): string => `https://wellfound.com/jobs?job_listing_slug=${encodeURIComponent(`${id}-${slug}`)}`,
} as const;

export const SELECTORS = {
  /** The jobs list's results (seen 2026-11-07), with an h4 such as "126 results". */
  jobSearchResults: '[data-test="JobSearchResults"]',
  /**
   * One startup's card in the results (seen 2026-11-07). Each of its jobs is a row: the job's link (`/jobs/<id>-<slug>`, its
   * text the title) and, in the link's parent, the job's Learn more button.
   */
  startupCard: '[data-test="StartupResult"]',
  learnMore: '[data-test="LearnMoreButton"]',
  /**
   * The popup Learn more opens (seen 2026-11-07): a role="dialog" holding div[data-test="DiscoverModal"] and in it the
   * slide-in with the job's title (h1), its description under "About the job", and the application form.
   */
  popup: '[data-test="JobListingSlideIn"]',
  /** The popup's close button, beside the slide-in in the dialog (seen 2026-11-07). Escape closes the popup too. */
  popupClose: '[role="dialog"] [data-test="closeButton"]',
  /** The application form in the popup (seen 2026-11-07: the startup's question in a textarea inside its label). */
  popupForm: '[data-test="JobListingSlideIn"] form',
  /**
   * The form's own submit button, reading "Apply" (seen 2026-11-07). The popup has other "Apply" buttons (type="button", one
   * at its top and one fixed at its foot); the tool never presses those.
   */
  popupSubmit: '[data-test="JobListingSlideIn"] form button[type="submit"][data-test="JobDescriptionSlideIn--SubmitButton"]',
  /** The popup's headings: the job's title is its h1 (seen 2026-11-07). */
  popupTitle: '[data-test="JobListingSlideIn"] h1',
  /**
   * What follows a sent application on the job's own page (seen 2026-11-07 on the first live application): Apply becomes
   * "Undo" with the time left, a five-minute window before Wellfound sends it. Read as sent, never pressed. In the popup the
   * job's record turning `currentUserHeldApplication` is the same sign (hypothesis until the first popup application).
   */
  undoButton: '[data-test="JobApplicationUndoButton"]',
  /** Cloudflare's Turnstile box (hypothesis: Wellfound's settings carry a Turnstile key; none was seen). */
  turnstile: 'iframe[src*="challenges.cloudflare.com"]',
  /** reCAPTCHA's "I'm not a robot" box, as on Indeed (hypothesis on Wellfound). */
  recaptchaBox: 'iframe[src*="/recaptcha/"][src*="/anchor"][src*="size=normal"], iframe[src*="/recaptcha/"][src*="/anchor"][src*="size=compact"]',
} as const;

export const TEXT = {
  /** A job card's button that opens the popup (seen 2026-11-07). */
  learnMore: /^learn more$/i,
  /** The popup form's submit button (seen 2026-11-07). */
  submit: /^apply$/i,
  /** The results count over the list (seen 2026-11-07: "126 results"). */
  results: /^([\d,]+)\s+results?$/i,
  /**
   * The label of the list's sort control (seen 2026-11-08): "Sort by:" beside a button reading the order shown, which opens
   * one `li > button` per order, each its name and a line about it ("Most recentSee most recent jobs first").
   */
  sortLabel: /^\s*Sort by:\s*$/i,
  /** A check page by its title (hypothesis: none was seen on Wellfound). */
  checkTitle: /just a moment|verify you are|attention required|captcha|access denied/i,
  /** A check in the address path. */
  checkPath: /challenge|captcha/i,
  /** A sign-in page by its address path: where Wellfound sends a browser that is logged out. */
  loginPath: /^\/(login|users\/sign_in)/,
  /**
   * A confirmation in a status message after Apply (hypothesis). Read only in live regions, and only in a message new since
   * Apply, never in the page's text, where a job description can say "applied to".
   */
  sent: /application (was |has been )?sent|you('ve| have) applied/i,
  /**
   * An alert in the form that says the application was not taken (hypothesis: none was seen). Only such an alert, with the
   * form's Apply still there, is a refusal; any other alert after Apply ("Sending...") is watched past.
   */
  refusal: /could ?n['o]?t|unable|failed|error|try again|went wrong|required|too (long|short)|limit|no longer|not accepting/i,
  /**
   * The link in the notice beside a form Wellfound has turned off (seen 2026-11-07 on five jobs' own pages, in the old flow:
   * every input and textarea of the form `disabled`, beside a notice linking to "update your profile"). In the popup, a
   * hypothesis.
   */
  updateProfile: /update your profile/i,
} as const;

/** Each WELLFOUND_SORT as the sort control names it (seen 2026-11-08). Wellfound does not keep the choice across loads. */
export const SORT_NAMES = {
  most_recent: 'Most recent',
  recommended: 'Recommended',
  last_active: 'Last Active',
} as const;

/** Live regions, where a status message or a toast shows. */
export const LIVE_REGIONS = '[role="status"], [role="alert"], [aria-live="polite"], [aria-live="assertive"]';

export const BEHAVIOUR = {
  /** How long a page gets to settle after a load before it is read. */
  settleMs: 1500,
  /** How long, after Apply, the page gets to show how the application ended. */
  afterSendMs: 30000,
  /** How long the list gets to add startups after a scroll to its foot (seen 2026-11-07: 14 more within 3.5 seconds). */
  scrollWaitMs: 10000,
  /** How long the list gets to show its first startups after the page loads. */
  listWaitMs: 30000,
  /** How long "0 results" must hold before the list counts as empty: it reads so while its first jobs load (seen 2026-11-07). */
  emptyHoldMs: 10000,
} as const;
