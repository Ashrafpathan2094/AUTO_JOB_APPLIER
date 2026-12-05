import { createHash } from 'node:crypto';
import type { Page } from 'playwright';
import type { Logger } from '../../core/logger';
import { withNameHelper } from '../../core/page-callback';
import { withPlaceholders } from '../../matching/post-placeholders';
import { randomDelayMs, SMALL_PAUSE, sleep as realSleep } from '../../runner/delays';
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
const MAX_TEXT_CHARS = 6_000;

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
export async function assertSearchPage(page: Page): Promise<void> {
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

export interface RawPost {
  name: string;
  headline: string;
  link: string;
  age: string;
  text: string;
}

/** What the in-page read needs to know of LinkedIn's markup. */
export interface PartSelectors {
  item: string;
  fallbackItem: string;
  text: string;
  commentary: string;
  more: string;
}

/**
 * Runs inside the page: finds the posts and reads every one's parts at once, in the order of the page. A post is a list item
 * that holds exactly one text box and is not inside another such item. Its author is the first link to a person's, company's,
 * or showcase page that has text and comes before the text box (a mention inside the text comes after it). The text is the
 * text box's whole text (the page only clips it to three lines for the eye) without the label of its "... more" button. The
 * headline and the age are the text between the author link and the text box: the age is the first piece that is only a token
 * like "17m" or "5d" with an optional bullet and words after it, the headline the first other piece of 15 characters or more.
 * Nothing here clicks or types.
 */
export const readPostParts = withNameHelper((sel: PartSelectors): RawPost[] => {
  const textOf = (node: Element): string => (((node as HTMLElement).innerText ?? node.textContent ?? '') as string).trim();
  const boxOf = (item: Element): Element | null => {
    const boxes = Array.from(item.querySelectorAll(sel.text));
    if (boxes.length === 1) return boxes[0] as Element;
    if (boxes.length > 1) return null;
    const commentaries = Array.from(item.querySelectorAll(sel.commentary));
    const outermost = commentaries.filter((candidate) => !commentaries.some((other) => other !== candidate && other.contains(candidate)));
    return outermost.length === 1 ? (outermost[0] as Element) : null;
  };
  const candidates = Array.from(document.querySelectorAll(`${sel.item}, ${sel.fallbackItem}`)).filter((item) => boxOf(item) !== null);
  const items = candidates.filter((item) => !candidates.some((other) => other !== item && other.contains(item)));
  const AGE = /^\s*(\d+)\s?(mo|yr|s|m|h|d|w|y)\s*(•.*)?$/i;
  const OWN_PAGE = /^\/(?:in|company|showcase)\//i;
  return items.map((item) => {
    const box = boxOf(item) as Element;
    const nameLink =
      (Array.from(item.querySelectorAll('a[href]')) as HTMLAnchorElement[]).find((link) => {
        let path = '';
        try {
          path = new URL(link.getAttribute('href') ?? '', 'https://www.linkedin.com').pathname;
        } catch {
          return false;
        }
        return OWN_PAGE.test(path) && textOf(link) !== '' && !!(box.compareDocumentPosition(link) & Node.DOCUMENT_POSITION_PRECEDING) && !box.contains(link);
      }) ?? null;
    const pieces: string[] = [];
    if (nameLink !== null) {
      const walker = document.createTreeWalker(item, NodeFilter.SHOW_TEXT);
      for (let node = walker.nextNode(); node !== null; node = walker.nextNode()) {
        if (nameLink.contains(node) || !(nameLink.compareDocumentPosition(node) & Node.DOCUMENT_POSITION_FOLLOWING)) continue;
        if (box.contains(node) || !(box.compareDocumentPosition(node) & Node.DOCUMENT_POSITION_PRECEDING)) continue;
        const piece = (node.textContent ?? '').replace(/\s+/g, ' ').trim();
        if (piece !== '') pieces.push(piece);
      }
    }
    const ageIndex = pieces.findIndex((piece) => AGE.test(piece));
    const found = ageIndex === -1 ? null : AGE.exec(pieces[ageIndex] as string);
    const headline = pieces.find((piece, index) => index !== ageIndex && piece.length >= 15) ?? '';
    let text = textOf(box);
    const button = box.querySelector(sel.more);
    const label = button === null ? '' : textOf(button);
    if (label !== '' && text.endsWith(label)) text = text.slice(0, text.length - label.length).trim();
    else text = text.replace(/(?:…|\.\.\.)\s*more\s*$/i, '').trim();
    return {
      name: nameLink === null ? '' : (textOf(nameLink).split('\n').find((line) => line.trim() !== '') ?? '').trim(),
      headline,
      link: nameLink === null ? '' : (nameLink.getAttribute('href') ?? ''),
      age: found === null ? '' : `${found[1]}${found[2]}`.toLowerCase(),
      text,
    };
  });
});

const AGE_UNIT_MS: Record<string, number> = {
  s: 1_000,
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
  const found = /^(\d{1,3})\s*(mo|yr|y|s|m|h|d|w)$/i.exec(age.trim());
  if (!found) return undefined;
  const at = readAt.getTime() - Number(found[1]) * (AGE_UNIT_MS[(found[2] as string).toLowerCase()] as number);
  return Number.isFinite(at) ? new Date(at).toISOString() : undefined;
}

const LINKEDIN_ORIGIN = 'https://www.linkedin.com';

/** The path of an author's page, lower-cased, with no query and no trailing slash; empty when there is no readable link. */
function authorPath(link: string): string {
  try {
    return new URL(link, LINKEDIN_ORIGIN).pathname.toLowerCase().replace(/\/+$/, '');
  } catch {
    return '';
  }
}

/**
 * A post's id, from what it is: `c` and the first 16 hex characters of the SHA-256 of its author's page path and its text with
 * white space collapsed, joined by a line break. LinkedIn's page gives no post id, so the same post reads the same id on every
 * run, and a post edited afterwards reads as a new post.
 */
export function postContentId(link: string, text: string): string {
  const flat = text.replace(/\s+/g, ' ').trim();
  return `c${createHash('sha256').update(`${authorPath(link)}\n${flat}`).digest('hex').slice(0, 16)}`;
}

/** The numbered stand-ins a post's text holds in place of an address, a link, or a phone number. */
const STAND_INS = /\[(?:email(?: \d+)?|link(?: \d+)?|phone|author)\]/gi;
const FIND_WORDS = 8;

/**
 * Where to look for a post, since the page gives no link to it: LinkedIn's posts search for the post's first eight words, in
 * quotes. The words are taken from the text with its addresses, links, and phone numbers left out, so no contact detail enters
 * the address.
 */
export function postFindUrl(text: string): string {
  const tokens = withPlaceholders(text)
    .text.replace(STAND_INS, ' ')
    .replace(/["\u201c\u201d]/g, ' ')
    .split(/\s+/)
    .filter((word) => /[\p{L}\p{N}]/u.test(word));
  // A word that looks like a host or a link, and "a dot b" written out, is a contact detail the placeholders did not catch.
  const dropped = new Set<number>();
  tokens.forEach((token, index) => {
    if (/\.[a-z]{2,}/i.test(token) || token.includes('/')) dropped.add(index);
    if (/^\(?dot\)?$/i.test(token) && index > 0 && index < tokens.length - 1) [index - 1, index, index + 1].forEach((n) => dropped.add(n));
  });
  const words = tokens.filter((_token, index) => !dropped.has(index)).slice(0, FIND_WORDS);
  if (words.length === 0) return LINKEDIN_URLS.postSearch;
  return `${LINKEDIN_URLS.postSearch}?keywords=${encodeURIComponent(`"${words.join(' ')}"`)}`;
}

/** The author's page as an address on linkedin.com without its query string; undefined when the link is not one. */
function authorUrlOf(link: string): string | undefined {
  if (link === '') return undefined;
  try {
    const url = new URL(link, LINKEDIN_ORIGIN);
    return isLinkedInHost(url.href) ? `${LINKEDIN_ORIGIN}${url.pathname}` : undefined;
  } catch {
    return undefined;
  }
}

/**
 * Reads the newest posts of one search, in the order of the page. It only scrolls the results: each post's whole text is
 * already in the page, so nothing is pressed, and no like, comment, follow, connect, message, or form is ever touched.
 */
export async function readPosts(page: Page, options: ReadPostsOptions): Promise<ReadPostsResult> {
  const sleep = options.sleep ?? realSleep;
  const sel = LINKEDIN_SELECTORS.postSearch;
  const posts: PostRead[] = [];
  const handled = new Set<string>();

  if (options.max <= 0) return { posts: [], seen: 0, unreadable: 0, stoppedBy: 'cap' };

  await page.goto(postSearchUrl(options.words, options.date), { waitUntil: 'domcontentloaded', timeout: NAVIGATE_TIMEOUT_MS });
  await assertSearchPage(page);

  const partSelectors: PartSelectors = { item: sel.item, fallbackItem: sel.fallbackItem, text: sel.text, commentary: sel.commentary, more: sel.more };
  const partsOnPage = async (): Promise<RawPost[]> => page.evaluate(readPostParts, partSelectors);
  // The posts are found in the page by what they hold, so the wait polls the same read the loop uses.
  let appeared = false;
  for (const deadline = Date.now() + FIRST_POST_WAIT_MS; !appeared && Date.now() < deadline; ) {
    appeared = (await partsOnPage().catch(() => [])).length > 0;
    if (!appeared) await page.waitForTimeout(MORE_POSTS_POLL_MS);
  }
  // A redirect to a login or check page can land after the first load, so the address is checked again.
  await assertSearchPage(page);
  if (!appeared) return { posts: [], seen: 0, unreadable: 0, stoppedBy: 'end' };


  let loadTries = 0;
  let readOne = false;
  // Posts that could not be read: all of them, and the ones in a row since the last post that could be.
  let unreadable = 0;
  let unreadableInARow = 0;
  const result = (stoppedBy: NonNullable<ReadPostsResult['stoppedBy']>): ReadPostsResult => ({ posts, seen: handled.size, unreadable, stoppedBy });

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

    // The next post is the first one on the page not handled yet, known by its content id (a post with no text, which has none,
    // by its place on the page), so posts added below it while the run waits cannot change which post is meant.
    const parts = await partsOnPage();
    const keyed = parts.map((part, index) => ({ part, key: part.text.trim() ? postContentId(part.link, part.text) : `place:${index}` }));
    const next = keyed.find((candidate) => !handled.has(candidate.key));
    if (next === undefined) {
      if (loadTries >= LOAD_MORE_TRIES) return result('end');
      loadTries += 1;
      // The tries are counted in a row: only a post that was read starts the count again (below), so a page that keeps adding
      // posts already skipped or that cannot be read ends the walk after six scrolls, as a feed with nothing new does.
      await loadMorePosts(page, parts.length, partsOnPage, sleep);
      continue;
    }
    handled.add(next.key);
    const text = next.part.text.trim().slice(0, MAX_TEXT_CHARS).trim();
    if (!text) {
      unreadable += 1;
      unreadableInARow += 1;
      options.log.debug(`linkedin: a post had no readable text, skipped (${unreadable} not read)`);
      continue;
    }
    if (options.skip(next.key)) continue;

    try {
      // The pause comes before each post read after the first; a post passed over or with no text costs none.
      if (readOne) await sleep(randomDelayMs(options.minDelayMs, options.maxDelayMs));
      readOne = true;
      if (options.shouldStop?.()) return result('stop');
      await assertSearchPage(page);
      const authorUrl = authorUrlOf(next.part.link);
      posts.push({
        id: next.key,
        url: postFindUrl(text),
        author: {
          name: next.part.name,
          ...(next.part.headline ? { headline: next.part.headline } : {}),
          ...(authorUrl === undefined ? {} : { url: authorUrl }),
        },
        age: next.part.age,
        text,
      });
      unreadableInARow = 0;
      loadTries = 0;
    } catch (err) {
      // A page that left to a login, check, or off-site address is the run's stop, not a post to skip.
      if (err instanceof LinkedInStop) throw err;
      await assertSearchPage(page);
      unreadable += 1;
      unreadableInARow += 1;
      options.log.debug(`linkedin: a post could not be read, skipped (${unreadable} not read)`);
    }
  }
}

/** Scrolls the results pane to its bottom and waits for LinkedIn to add posts; true when the count grew. */
async function loadMorePosts(page: Page, before: number, partsOnPage: () => Promise<RawPost[]>, sleep: (ms: number) => Promise<void>): Promise<boolean> {
  const sel = LINKEDIN_SELECTORS.postSearch;
  await sleep(randomDelayMs(SMALL_PAUSE.minMs, SMALL_PAUSE.maxMs));
  // The results scroll inside their own pane, not the window; the window is the fallback when the pane is not there.
  await page.evaluate(
    `(() => { const pane = document.querySelector(${JSON.stringify(sel.pane)}); const target = pane || document.scrollingElement || document.documentElement; target.scrollTop = target.scrollHeight; })()`,
  );
  const deadline = Date.now() + MORE_POSTS_WAIT_MS;
  while (Date.now() < deadline) {
    if ((await partsOnPage().catch(() => [])).length > before) return true;
    await page.waitForTimeout(MORE_POSTS_POLL_MS);
  }
  return false;
}
