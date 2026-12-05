import { join } from 'node:path';

/**
 * The addresses the LinkedIn posts source uses. LinkedIn is a source of addresses and links, not a site the tool applies on
 * (docs/superpowers/specs/2026-11-28-linkedin-posts-design.md); what its pages hold is studied with `npm run spike:linkedin`.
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
