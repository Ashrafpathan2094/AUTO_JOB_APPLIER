import type { Page } from 'playwright';
import type { Logger } from '../../core/logger';
import { withNameHelper } from '../../core/page-callback';
import { randomDelayMs, sleep as realSleep } from '../../runner/delays';
import { isCheckPage } from './session';
import { isLinkedInLoginUrl, LINKEDIN_SELECTORS, LINKEDIN_URLS } from './selectors';

export { randomDelayMs };

export type PostDate = 'past-24h' | 'past-week' | 'past-month';

export interface PostRead {
  id: string;
  url: string;
  author: { name: string; headline?: string; url?: string };
  age: string;
  text: string;
}

/** The run's stop: a login page, a check page, or a navigation off linkedin.com. */
export class LinkedInStop extends Error {
  constructor(readonly kind: 'login' | 'check' | 'off_site', message: string) {
    super(message);
    this.name = 'LinkedInStop';
  }
}

export interface ReadPostsOptions {
  words: string;
  date: PostDate;
  max: number;
  minDelayMs: number;
  maxDelayMs: number;
  skip: (id: string) => boolean;
  shouldStop?: () => boolean;
  log: Logger;
  sleep?: (ms: number) => Promise<void>;
}

export interface ReadPostsResult {
  posts: PostRead[];
  seen: number;
  stoppedBy?: 'cap' | 'end' | 'stop';
}

const NAVIGATE_TIMEOUT_MS = 60_000;
const FIRST_POST_WAIT_MS = 15_000;
const MORE_POSTS_WAIT_MS = 10_000;
const MORE_POSTS_POLL_MS = 500;
const LOAD_MORE_TRIES = 6;
const MORE_SETTLE_MS = 300;
const MAX_TEXT_CHARS = 6_000;
const URN_PREFIX = 'urn:li:activity:';

/** The posts search address for the words, newest first, within the date. */
export function postSearchUrl(words: string, date: PostDate): string {
  const query = [
    `keywords=${encodeURIComponent(words)}`,
    'sortBy=%22date_posted%22',
    `datePosted=%22${date}%22`,
    'origin=GLOBAL_SEARCH_HEADER',
  ].join('&');
  return `${LINKEDIN_URLS.postSearch}?${query}`;
}

function isLinkedInHost(url: string): boolean {
  try {
    const host = new URL(url).hostname.toLowerCase();
    return host === 'linkedin.com' || host.endsWith('.linkedin.com');
  } catch {
    return false;
  }
}

/** Stops the run when the page is not a LinkedIn page, or is a login or check page. */
async function assertSearchPage(page: Page): Promise<void> {
  const url = page.url();
  if (!isLinkedInHost(url)) throw new LinkedInStop('off_site', 'The page left linkedin.com, so the run stopped.');
  if (isLinkedInLoginUrl(url)) {
    // A /checkpoint/ address is a login-style path too; the check page is told apart so the message can say what to do.
    if (await isCheckPage(page)) throw new LinkedInStop('check', 'LinkedIn is showing a check.');
    throw new LinkedInStop('login', 'LinkedIn is showing its login page.');
  }
  if (await isCheckPage(page)) throw new LinkedInStop('check', 'LinkedIn is showing a check.');
}

interface RawPost {
  urn: string;
  name: string;
  headline: string;
  link: string;
  age: string;
  text: string;
}

/** Runs inside the page: reads one post's parts. Nothing here clicks or types. */
const readPostParts = withNameHelper(
  (
    el: Element,
    sel: { text: string; actorName: string; actorHeadline: string; actorLink: string; age: string },
  ): RawPost => {
    const textOf = (selector: string): string => {
      const node = el.querySelector(selector) as HTMLElement | null;
      return node ? (node.innerText ?? node.textContent ?? '').trim() : '';
    };
    const link = el.querySelector(sel.actorLink) as HTMLAnchorElement | null;
    return {
      urn: el.getAttribute('data-urn') || '',
      name: textOf(sel.actorName),
      headline: textOf(sel.actorHeadline),
      link: link ? link.href : '',
      age: textOf(sel.age),
      text: textOf(sel.text),
    };
  },
);

/** Runs inside the page: the id of every post element, in order of the page. */
const readUrns = withNameHelper((els: Element[]): string[] => els.map((e) => e.getAttribute('data-urn') || ''));

/** The first token of the age line, before the dot: "2h", "1d", "3w". */
function ageToken(raw: string): string {
  const first = raw.split('\n')[0] ?? '';
  return (first.split('•')[0] ?? '').trim().split(/\s+/)[0] ?? '';
}

/**
 * Reads the newest posts of one search, in the order of the page. It scrolls and presses each post's own "...more" and
 * nothing else: no like, comment, follow, connect, message, or form is ever touched.
 */
export async function readPosts(page: Page, options: ReadPostsOptions): Promise<ReadPostsResult> {
  const sleep = options.sleep ?? realSleep;
  const sel = LINKEDIN_SELECTORS.postSearch;
  const posts: PostRead[] = [];
  const handled = new Set<string>();

  if (options.max <= 0) return { posts: [], seen: 0, stoppedBy: 'cap' };

  await page.goto(postSearchUrl(options.words, options.date), { waitUntil: 'domcontentloaded', timeout: NAVIGATE_TIMEOUT_MS });
  await assertSearchPage(page);

  const appeared = await page
    .locator(sel.post)
    .first()
    .waitFor({ state: 'attached', timeout: FIRST_POST_WAIT_MS })
    .then(() => true)
    .catch(() => false);
  // A redirect to a login or check page can land after the first load, so the address is checked again.
  await assertSearchPage(page);
  if (!appeared) return { posts: [], seen: 0, stoppedBy: 'end' };

  const urnsOnPage = async (): Promise<string[]> =>
    page.locator(sel.post).evaluateAll(readUrns);

  let loadTries = 0;
  let readOne = false;
  let failed = 0;

  for (;;) {
    if (options.shouldStop?.()) return { posts, seen: handled.size, stoppedBy: 'stop' };
    if (posts.length >= options.max) return { posts, seen: handled.size, stoppedBy: 'cap' };
    // A login, check, or off-site page that lands between two posts stops the run here, not after the posts left are skipped.
    await assertSearchPage(page);

    // The next post is the first one on the page not handled yet, found by its own id, so an element inserted or removed
    // above it while the run waits cannot change which post is meant.
    const urns = await urnsOnPage();
    const urn = urns.find((candidate) => !handled.has(candidate));
    if (urn === undefined) {
      if (loadTries >= LOAD_MORE_TRIES) return { posts, seen: handled.size, stoppedBy: 'end' };
      loadTries += 1;
      // The tries are counted in a row: only a post the run will use starts the count again (below), so a page that keeps
      // adding posts already read or skipped ends the walk after six scrolls, as a feed with nothing new does.
      await loadMorePosts(page, urns.length);
      continue;
    }
    handled.add(urn);
    const digits = urn.startsWith(URN_PREFIX) ? urn.slice(URN_PREFIX.length) : '';
    if (!/^\d+$/.test(digits)) {
      options.log.debug('linkedin: a post had no readable id, skipped');
      continue;
    }
    if (options.skip(digits)) continue;
    loadTries = 0;

    if (readOne) await sleep(randomDelayMs(options.minDelayMs, options.maxDelayMs));
    readOne = true;
    if (options.shouldStop?.()) return { posts, seen: handled.size, stoppedBy: 'stop' };

    try {
      await assertSearchPage(page);
      // Found again by its id after the pause: a position on the page may be another post by now.
      const post = page.locator(`${sel.post}[data-urn="${URN_PREFIX}${digits}"]`).first();
      await post.scrollIntoViewIfNeeded({ timeout: 5_000 });
      const more = post.locator(sel.more).first();
      if (await more.isVisible().catch(() => false)) {
        // The toggle is "see more" and "see less" in one class, so a post that came open is left as it is.
        const label = ((await more.innerText().catch(() => '')) || '').toLowerCase();
        const expanded = await more.getAttribute('aria-expanded').catch(() => null);
        if (expanded !== 'true' && !label.includes('less')) {
          // The one press allowed: the post's own "...more", which opens the rest of its text.
          await more.click({ timeout: 5_000 });
          await page.waitForTimeout(MORE_SETTLE_MS);
        }
      }
      const parts = await post.evaluate(readPostParts, {
        text: sel.text,
        actorName: sel.actorName,
        actorHeadline: sel.actorHeadline,
        actorLink: sel.actorLink,
        age: sel.age,
      });
      if (parts.urn !== urn) {
        failed += 1;
        options.log.debug(`linkedin: a post changed while it was read, skipped (${failed} not read)`);
        continue;
      }
      const text = parts.text.slice(0, MAX_TEXT_CHARS).trim();
      if (!text) {
        options.log.debug('linkedin: a post had no readable text, skipped');
        continue;
      }
      posts.push({
        id: digits,
        url: `https://www.linkedin.com/feed/update/${URN_PREFIX}${digits}/`,
        author: {
          name: parts.name,
          ...(parts.headline ? { headline: parts.headline } : {}),
          ...(parts.link ? { url: parts.link } : {}),
        },
        age: ageToken(parts.age),
        text,
      });
    } catch {
      // A page that left to a login, check, or off-site address is the run's stop, not a post to skip.
      await assertSearchPage(page);
      failed += 1;
      options.log.debug(`linkedin: a post could not be read, skipped (${failed} not read)`);
    }
  }
}

/** Scrolls to the bottom (or presses the page's own load button) and waits for more posts; true when the count grew. */
async function loadMorePosts(page: Page, before: number): Promise<boolean> {
  const sel = LINKEDIN_SELECTORS.postSearch;
  const button = page.locator(sel.loadMore).first();
  if (await button.isVisible().catch(() => false)) {
    await button.click({ timeout: 5_000 }).catch(() => undefined);
  } else {
    await page.evaluate('window.scrollTo(0, document.body.scrollHeight)');
  }
  const deadline = Date.now() + MORE_POSTS_WAIT_MS;
  while (Date.now() < deadline) {
    if ((await page.locator(sel.post).count()) > before) return true;
    await page.waitForTimeout(MORE_POSTS_POLL_MS);
  }
  return false;
}
