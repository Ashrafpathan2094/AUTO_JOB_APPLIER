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
  /** How many posts of this search could not be read (no text, or the post changed while it was read). */
  unreadable: number;
  stoppedBy?: 'cap' | 'end' | 'stop' | 'unreadable';
}

const NAVIGATE_TIMEOUT_MS = 60_000;
const FIRST_POST_WAIT_MS = 15_000;
const MORE_POSTS_WAIT_MS = 10_000;
const MORE_POSTS_POLL_MS = 500;
const LOAD_MORE_TRIES = 6;
/** Posts in a row that cannot be read before the search ends: the page is probably not what the reader expects. */
const UNREADABLE_IN_A_ROW = 3;
/** The path every posts search page starts with. */
const SEARCH_PATH = '/search/results/content';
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

/** Stops the run when the page is not a LinkedIn page, is a login or check page, or is no longer the posts search. */
async function assertSearchPage(page: Page): Promise<void> {
  const url = page.url();
  if (!isLinkedInHost(url)) throw new LinkedInStop('off_site', 'The page left linkedin.com, so the run stopped.');
  if (isLinkedInLoginUrl(url)) {
    // A /checkpoint/ address is a login-style path too; the check page is told apart so the message can say what to do.
    if (await isCheckPage(page)) throw new LinkedInStop('check', 'LinkedIn is showing a check.');
    throw new LinkedInStop('login', 'LinkedIn is showing its login page.');
  }
  if (await isCheckPage(page)) throw new LinkedInStop('check', 'LinkedIn is showing a check.');
  // The feed or a post's own page uses the same markup, and reading it would scan more than the search the owner asked for.
  let path = '';
  try {
    path = new URL(url).pathname;
  } catch {
    path = '';
  }
  if (!path.startsWith(SEARCH_PATH)) throw new LinkedInStop('off_site', 'LinkedIn left the posts search, so the run stopped.');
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

const AGE_UNIT_MS: Record<string, number> = {
  m: 60_000,
  h: 3_600_000,
  d: 86_400_000,
  w: 604_800_000,
  mo: 30 * 86_400_000,
  yr: 365 * 86_400_000,
  y: 365 * 86_400_000,
};

/**
 * When a post was made, worked out from the age LinkedIn shows ("5m", "2h", "3d", "1w", "2mo", "1yr") and the time it was read:
 * an estimate, since the age is rounded down to its unit. Undefined when the age is not in that form.
 */
export function postedAtFrom(age: string, readAt: Date): string | undefined {
  const found = /^(\d{1,3})\s*(mo|yr|y|m|h|d|w)$/i.exec(age.trim());
  if (!found) return undefined;
  const at = readAt.getTime() - Number(found[1]) * (AGE_UNIT_MS[(found[2] as string).toLowerCase()] as number);
  return Number.isFinite(at) ? new Date(at).toISOString() : undefined;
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

  if (options.max <= 0) return { posts: [], seen: 0, unreadable: 0, stoppedBy: 'cap' };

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
  if (!appeared) return { posts: [], seen: 0, unreadable: 0, stoppedBy: 'end' };

  const urnsOnPage = async (): Promise<string[]> =>
    page.locator(sel.post).evaluateAll(readUrns);

  let loadTries = 0;
  let readOne = false;
  // Posts that could not be read: all of them, and the ones in a row since the last post that could be.
  let unreadable = 0;
  let unreadableInARow = 0;
  const result = (stoppedBy: NonNullable<ReadPostsResult['stoppedBy']>): ReadPostsResult => ({ posts, seen: handled.size, unreadable, stoppedBy });
  const partSelectors = { text: sel.text, actorName: sel.actorName, actorHeadline: sel.actorHeadline, actorLink: sel.actorLink, age: sel.age };

  for (;;) {
    if (options.shouldStop?.()) return result('stop');
    if (posts.length >= options.max) return result('cap');
    if (unreadableInARow >= UNREADABLE_IN_A_ROW) {
      options.log.warn(
        `linkedin: ${unreadableInARow} posts in a row could not be read, so this search ended: LinkedIn's page may have changed; run npm run spike:linkedin`,
      );
      return result('unreadable');
    }
    // A login, check, or off-site page that lands between two posts stops the run here, not after the posts left are skipped.
    await assertSearchPage(page);

    // The next post is the first one on the page not handled yet, found by its own id, so an element inserted or removed
    // above it while the run waits cannot change which post is meant.
    const urns = await urnsOnPage();
    const urn = urns.find((candidate) => !handled.has(candidate));
    if (urn === undefined) {
      if (loadTries >= LOAD_MORE_TRIES) return result('end');
      loadTries += 1;
      // The tries are counted in a row: only a post that was read starts the count again (below), so a page that keeps adding
      // posts already skipped or that cannot be read ends the walk after six scrolls, as a feed with nothing new does.
      await loadMorePosts(page, urns.length);
      continue;
    }
    handled.add(urn);
    const digits = urn.startsWith(URN_PREFIX) ? urn.slice(URN_PREFIX.length) : '';
    if (!/^\d+$/.test(digits)) {
      unreadable += 1;
      unreadableInARow += 1;
      options.log.debug(`linkedin: a post had no readable id, skipped (${unreadable} not read)`);
      continue;
    }
    if (options.skip(digits)) continue;

    try {
      await assertSearchPage(page);
      const post = page.locator(`${sel.post}[data-urn="${URN_PREFIX}${digits}"]`).first();
      // A look at the post before the pause, pressing nothing: a post with no text costs no pause.
      const peek = await post.evaluate(readPostParts, partSelectors);
      if (peek.urn !== urn || !peek.text.trim()) {
        unreadable += 1;
        unreadableInARow += 1;
        options.log.debug(`linkedin: a post had no readable text, skipped (${unreadable} not read)`);
        continue;
      }
      if (readOne) await sleep(randomDelayMs(options.minDelayMs, options.maxDelayMs));
      readOne = true;
      if (options.shouldStop?.()) return result('stop');
      await assertSearchPage(page);
      // Found again by its id after the pause: a position on the page may be another post by now.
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
      const parts = await post.evaluate(readPostParts, partSelectors);
      const text = parts.text.slice(0, MAX_TEXT_CHARS).trim();
      if (parts.urn !== urn || !text) {
        unreadable += 1;
        unreadableInARow += 1;
        options.log.debug(`linkedin: a post changed or had no text while it was read, skipped (${unreadable} not read)`);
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
      unreadableInARow = 0;
      loadTries = 0;
    } catch {
      // A page that left to a login, check, or off-site address is the run's stop, not a post to skip.
      await assertSearchPage(page);
      unreadable += 1;
      unreadableInARow += 1;
      options.log.debug(`linkedin: a post could not be read, skipped (${unreadable} not read)`);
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
