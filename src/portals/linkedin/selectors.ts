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
