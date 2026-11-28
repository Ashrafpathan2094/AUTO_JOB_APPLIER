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
 * What the LinkedIn pages are read by. Every string here is a guess from how LinkedIn has looked before, not a thing seen on
 * the owner's own pages: `npm run spike:linkedin` studies the posts search page and shows which of them match, and these are
 * corrected from what it shows.
 */
export const LINKEDIN_SELECTORS = {
  /** The top bar a logged-in page has and the login page does not. */
  loggedInMarker: '#global-nav',
  loginForm: 'form.login__form, #username',
  postSearch: {
    list: 'div.search-results-container',
    post: 'div.feed-shared-update-v2[data-urn^="urn:li:activity:"]',
    text: '.update-components-text',
    more: 'button.feed-shared-inline-show-more-text__see-more-less-toggle',
    actorName: '.update-components-actor__title span[aria-hidden="true"]',
    actorHeadline: '.update-components-actor__description',
    actorLink: 'a.update-components-actor__meta-link',
    age: '.update-components-actor__sub-description',
    loadMore: 'button.scaffold-finite-scroll__load-button',
  },
} as const;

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
