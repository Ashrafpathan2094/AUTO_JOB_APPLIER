import { join } from 'node:path';

/**
 * The addresses LinkedIn's two uses share. LinkedIn is a source of addresses and links in its posts
 * (docs/superpowers/specs/2026-11-28-linkedin-posts-design.md) and a site the tool applies on through the Easy Apply jobs of its
 * search (docs/superpowers/specs/2026-12-06-linkedin-easy-apply-design.md); what its pages hold is studied with
 * `npm run spike:linkedin` and `npm run spike:linkedin-jobs`.
 */
export const LINKEDIN_URLS = {
  /** The feed: where a logged-in browser lands, and the page `npm run browser:linkedin` opens. */
  home: 'https://www.linkedin.com/feed/',
  login: 'https://www.linkedin.com/login',
  /** The search results of posts ("Posts" under the search box), given its words and filters in the address. */
  postSearch: 'https://www.linkedin.com/search/results/content/',
} as const;

/** Where LinkedIn's saved browser profile is kept: a folder of its own, as every site's after Naukri's is. */
export const LINKEDIN_PROFILE_DIR = (dataDir: string): string => join(dataDir, 'linkedin', 'browser-profile');

/**
 * What the LinkedIn pages are read by. These were confirmed on 2026-11-28 by read-only studies of the owner's own pages and
 * the spike (`npm run spike:linkedin`): LinkedIn serves generated class names, so a post is found by its data attributes.
 * When a site changes its pages the spike shows which of these no longer match.
 */
export const LINKEDIN_SELECTORS = {
  /**
   * The top bar of a logged-in page: its notifications, network, or messaging link (LinkedIn's December 2026 build dropped the
   * messaging link and the data-view-name attributes from the bar; the login page has none of these).
   */
  loggedInMarker: 'a[href*="/notifications/"], a[href*="/mynetwork"], a[href*="/messaging/"], [data-view-name="navigation-messaging"]',
  loginForm: 'form.login__form, #username, input[name="session_key"]',
  postSearch: {
    /**
     * A post is a list item that holds exactly one text box and is not inside another such item. LinkedIn serves two page
     * variants, and only these two attributes are in both; `data-view-name` is an extra fallback, never the only way in.
     */
    item: '[role="listitem"]',
    fallbackItem: '[data-view-name="feed-full-update"]',
    /** The post's text box: clamped to three lines by its style, but its text is the whole post. */
    text: '[data-testid="expandable-text-box"]',
    /** Where the text is read from when the box above is missing: the post's outermost commentary. */
    commentary: 'p[data-view-name="feed-commentary"]',
    /** The "... more" button inside the text box: its label is cut off the text, and it is never pressed. */
    more: '[data-testid="expandable-text-button"]',
    /** The pane the results scroll in: the window itself does not scroll. */
    pane: 'main#workspace',
    /**
     * The comment step, as a read-only study over the owner's own login showed on 2026-12-05 (nothing was posted). The post's own
     * Comment button has this aria-label, and its text is the comment count.
     */
    commentButton: 'button[aria-label="Comment"]',
    /** Opens inside the post's list item when Comment is pressed; its aria-label is "Text editor for creating comment". */
    commentEditor: 'div[role="textbox"][contenteditable="true"]',
    /**
     * The submit button shows once the editor holds text, has no aria-label, and reads "Comment" (see LINKEDIN_TEXT); the post's
     * own Comment button has the aria-label, so this never matches it.
     */
    commentSubmit: 'button:not([aria-label])',
  },
} as const;

/** The words a LinkedIn control is told apart by, where its selector alone is not enough. */
export const LINKEDIN_TEXT = { commentSubmit: /^\s*comment\s*$/i } as const;

/** The paths LinkedIn sends a person to when they are logged out or must prove something; read from the path, never the query. */
const LOGIN_PATHS = /^\/(?:login|uas\/login|authwall|checkpoint\/|signup)/i;

/** True when the address is one of LinkedIn's login, wall, check, or sign-up pages. An address that cannot be read is not one. */
export function isLinkedInLoginUrl(url: string): boolean {
  try {
    return LOGIN_PATHS.test(new URL(url).pathname);
  } catch {
    return false;
  }
}

/** Titles of the pages LinkedIn shows to check that a person is one. */
export const CHECK_TITLE = /verify|verification|security check|let's do a quick security check|challenge/i;

/** The address of a job's own page. The id is LinkedIn's numeric job id, digits only. */
export function linkedInJobUrl(jobId: string): string {
  return `https://www.linkedin.com/jobs/view/${jobId}/`;
}

/** The jobs search. `/jobs/search/` redirects here, so the address is opened directly (facts file, section 1). */
export const LINKEDIN_JOB_SEARCH_URL = 'https://www.linkedin.com/jobs/search-results/';

/**
 * What the jobs search, a job's page, and the Easy Apply form are read by, from the read-only study of 2026-12-06
 * (docs/superpowers/specs/2026-12-06-linkedin-jobs-facts.md). LinkedIn serves generated class names for these pages, so none is
 * used: everything is found by component keys, test ids, aria labels, roles, tags, and position. Where a line says "expected" or
 * "not seen yet", it comes from other tools' reports and the first live run is what confirms it.
 */
export const LINKEDIN_JOBS = {
  results: {
    /** A card is the `role="button"` div; an inner div repeats its component key. The key ends with the job's numeric id. */
    card: 'div[role="button"][componentkey^="job-card-component-ref-"]',
    cardKeyPrefix: 'job-card-component-ref-',
    /** The control that names the place the search is in force for: its aria-label reads "Location Mumbai (40 km)". */
    place: '[aria-label^="Location "]',
  },
  page: {
    easyApply: 'button[aria-label="Easy Apply to this job"]',
    /** Expected: a job applied to on the company's site shows this label (reported by other tools, not seen in the study). */
    companyWebsite: '[aria-label="Apply on company website"]',
    /** The description sits in the text box after the h2 that reads "About the job"; a second text box is "About the company". */
    textBox: '[data-testid="expandable-text-box"]',
    heading: 'h2',
  },
  form: {
    dialog: 'dialog[open]',
    /** What tells the form's dialog from any other dialog: the screen it holds. */
    screen: '[data-sdui-screen*="easyapply" i]',
    heading: 'header h2',
    counter: 'p[componentkey="sduiA11y_screenStart"]',
    progress: '[role="progressbar"]',
    footerButton: 'footer button',
    dismiss: 'button[data-dialog-dismiss][aria-label="Dismiss"]',
    /** Every element a field can be, in document order: a field is found again by its place in this list (see form-read.ts). */
    control: 'select, textarea, input:not([type="hidden"]), fieldset',
    /** A visible dialog's own button, pressed by its text, for the "Save this application?" dialog and the closing one. */
    dialogButton: 'dialog[open] button',
  },
} as const;

/**
 * The words the job page and the form are told apart by. The limit message is from LinkedIn's help page and reports (facts file,
 * section 4). The applied and closed wordings, and the sent wording, are EXPECTED: the study never saw a job already applied to,
 * a closed one, or a form submitted. A wording that does not match fails safe: an applied job then reads as no_apply_button (a
 * skip, with a copy of the page saved so the wording can be learned), and an unseen sent word reads as no_outcome, after one
 * look at the job page for an applied mark.
 */
export const LINKEDIN_JOB_TEXT = {
  limit: /easy apply limit|limit (?:of|on) (?:daily )?(?:easy apply )?applications|exceeded the daily application limit/i,
  /**
   * A whole line near the top of a job page that says the account applied: "Applied", "Applied 2 days ago", "Application submitted".
   * Whole lines only, and never the lines that hold the job's title or company ("Applied Scientist", "Applied Materials").
   */
  applied: /^(?:applied|application submitted|applied \d+ \w+ ago)$/i,
  closed: /no longer accepting applications/i,
  /** LinkedIn's own word after a submission: a dialog or toast reading "Your application was sent to ...". */
  sent: /application (?:was )?sent|your application was sent|application submitted/i,
  noResults: /no (?:matching )?(?:jobs|results)/i,
  /** A card's line that says the job was applied to. */
  cardApplied: /^applied$/i,
  verifiedSuffix: /\s*\(Verified job\)\s*$/i,
  workModes: /^(?:on-site|remote|hybrid)$/i,
  jobTypes: /^(?:full-time|part-time|contract|temporary|internship|volunteer|other)$/i,
  applyControl: /^(?:easy )?apply\b/i,
  /** The form's footer buttons, by their texts. */
  submit: /^\s*submit/i,
  review: /^\s*review/i,
  advance: /^\s*(?:next|continue)/i,
  discard: /^\s*discard\s*$/i,
  /** Closing what is left after a submission: Done, Not now, or the dialog's own Dismiss. */
  closing: /^\s*(?:done|not now|close)\s*$/i,
  follow: /follow/i,
  /** The words a contact field's short label holds; the labels seen live are "Email address", "Phone country code", "Mobile phone number". */
  contactWords: /e-?mail|phone|mobile|contact number|country code/i,
  /** Words that make a label a question, not a contact field ("How many years of experience in mobile app development?"). */
  notContactWords: /\b(?:years?|experience|how|do you|have you|marketing|development|app)\b/i,
  /** Words of an eligibility claim, which the tool never makes by ticking a box ("I am authorized to work in India"). */
  eligibilityWords: /authori[sz]ed to work|\beligible\b|\beligibility\b|\bvisa\b|sponsorship|\brelocat(?:e|ion)\b|notice period|\byears?\b|experience|\bsalary\b|\bctc\b/i,
  /** The label of a country-code select, chosen by the dialling prefix of the profile's phone. */
  countryCodeLabel: /^(?:phone country code|country code)$/i,
  /** The helper's error under a text box that took text it cannot use: LinkedIn's short amount boxes take whole numbers only. */
  invalidInput: /invalid input/i,
  /** A whole answer that means none or at once, typed as 0 into a number box: "Immediate", "None", "N/A". */
  zeroAnswer: /^(?:immediate|immediately|none|nil|no|zero|n\/a)\.?$/i,
  saveDialog: /save this application/i,
} as const;
