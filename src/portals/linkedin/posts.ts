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
  ): Omit<RawPost, 'urn'> => {
    const textOf = (selector: string): string => {
      const node = el.querySelector(selector) as HTMLElement | null;
      return node ? (node.innerText ?? node.textContent ?? '').trim() : '';
    };
    const link = el.querySelector(sel.actorLink) as HTMLAnchorElement | null;
    return {
      name: textOf(sel.actorName),
      headline: textOf(sel.actorHeadline),
      link: link ? link.href : '',
      age: textOf(sel.age),
      text: textOf(sel.text),
    };
  },
);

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

  const urnAt = async (index: number): Promise<string | undefined> =>
    page.locator(sel.post).nth(index).getAttribute('data-urn', { timeout: 2_000 }).then((v) => v ?? undefined, () => undefined);

  let index = 0;
  let loadTries = 0;
  let readOne = false;

  for (;;) {
    if (options.shouldStop?.()) return { posts, seen: handled.size, stoppedBy: 'stop' };
    if (posts.length >= options.max) return { posts, seen: handled.size, stoppedBy: 'cap' };

    const count = await page.locator(sel.post).count();
    if (index >= count) {
      if (loadTries >= LOAD_MORE_TRIES) return { posts, seen: handled.size, stoppedBy: 'end' };
      loadTries += 1;
      const grew = await loadMorePosts(page, count);
      await assertSearchPage(page);
      if (!grew) return { posts, seen: handled.size, stoppedBy: 'end' };
      continue;
    }

    const post = page.locator(sel.post).nth(index);
    index += 1;
    const urn = await urnAt(index - 1);
    if (!urn || handled.has(urn)) continue;
    handled.add(urn);
    const digits = urn.startsWith(URN_PREFIX) ? urn.slice(URN_PREFIX.length) : '';
    if (!/^\d+$/.test(digits)) {
      options.log.debug('linkedin: a post had no readable id, skipped');
      continue;
    }
    if (options.skip(digits)) continue;

    if (readOne) await sleep(randomDelayMs(options.minDelayMs, options.maxDelayMs));
    readOne = true;
    if (options.shouldStop?.()) return { posts, seen: handled.size, stoppedBy: 'stop' };

    try {
      await post.scrollIntoViewIfNeeded({ timeout: 5_000 });
      const more = post.locator(sel.more).first();
      if (await more.isVisible().catch(() => false)) {
        // The one press allowed: the post's own "...more", which opens the rest of its text.
        await more.click({ timeout: 5_000 });
        await page.waitForTimeout(MORE_SETTLE_MS);
      }
      const parts = await post.evaluate(readPostParts, {
        text: sel.text,
        actorName: sel.actorName,
        actorHeadline: sel.actorHeadline,
        actorLink: sel.actorLink,
        age: sel.age,
      });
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
      options.log.debug('linkedin: a post could not be read, skipped');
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
