import type { Locator, Page } from 'playwright';
import { describeFailure } from '../../core/failure-text';
import type { Logger } from '../../core/logger';
import { pause, SMALL_PAUSE, typingDelayMs as realTypingDelayMs, sleep as realSleep } from '../../runner/delays';
import type { CommentOutcome } from '../../storage/linkedin-comments-store';
import { assertSearchPage, LinkedInStop } from './posts';
import { LINKEDIN_SELECTORS, LINKEDIN_TEXT } from './selectors';

const sel = LINKEDIN_SELECTORS.postSearch;

const POST_WAIT_MS = 15_000;
const CLICK_TIMEOUT_MS = 10_000;
const EDITOR_WAIT_MS = 10_000;
const SUBMIT_WAIT_MS = 5_000;
const RESULT_WAIT_MS = 15_000;
const POLL_MS = 250;
const NAVIGATE_TIMEOUT_MS = 60_000;

/**
 * The longest run of letters, digits, and spaces of 25 characters or more in the text, with white space collapsed and trimmed,
 * cut to 60 characters; the first 30 characters of the text when there is no such run. A run like that survives LinkedIn's
 * emoji, curly quotes, and line breaks, which is what the page's own text and the stored text differ by.
 */
export function plainRun(text: string): string {
  const flat = text.replace(/\s+/g, ' ').trim();
  const runs = flat.match(/[\p{L}\p{N} ]{25,}/gu) ?? [];
  const longest = runs.reduce((best, run) => (run.trim().length > best.length ? run.trim() : best), '');
  return longest !== '' ? longest.slice(0, 60).trim() : flat.slice(0, 30);
}

/**
 * The post's list item, found again by its text each time it is used: LinkedIn re-renders the list, so an element handle would
 * go stale, while a locator looks the item up on every action. An outer list item that holds another item with a text box is
 * left out, so only the post's own item is meant.
 */
export function locatePost(page: Page, text: string): Locator {
  return page
    .locator(sel.item)
    .filter({ has: page.locator(sel.text) })
    .filter({ hasNot: page.locator(`${sel.item} ${sel.text}`) })
    .filter({ hasText: plainRun(text) })
    .first();
}

export interface CommentStepOptions {
  /** The LinkedIn step pace: waited before each press. */
  pace: () => Promise<void>;
  log: Logger;
  shouldStop?: () => boolean;
  sleep?: (ms: number) => Promise<void>;
  typingDelayMs?: () => number;
  /** Replaces the check that the page is LinkedIn's posts search; the real wiring leaves it at the default. */
  assertPage?: (page: Page) => Promise<void>;
}

async function until(check: () => Promise<boolean>, timeoutMs: number, page: Page): Promise<boolean> {
  for (const deadline = Date.now() + timeoutMs; ; ) {
    if (await check().catch(() => false)) return true;
    if (Date.now() >= deadline) return false;
    await page.waitForTimeout(POLL_MS);
  }
}

/**
 * Comments the words on one post of the search page the run left open: finds the post again by its text, presses its Comment
 * button, types the words into the editor that opens inside the post, presses the submit button, and reads from the page whether
 * the comment went. A page problem is a result, never an exception; only a login, check, or off-site page (LinkedInStop) is thrown
 * on, so the run ends as it does when reading. Nothing else on the page is pressed.
 */
export async function commentOnPost(
  page: Page,
  input: { text: string; findUrl: string; comment: string },
  options: CommentStepOptions,
): Promise<CommentOutcome> {
  const sleepFn = options.sleep ?? realSleep;
  const assertPage = options.assertPage ?? assertSearchPage;
  const wait = (): Promise<void> => pause(SMALL_PAUSE, sleepFn);
  const item = (): Locator => locatePost(page, input.text);
  const editor = (): Locator => item().locator(sel.commentEditor).first();
  const submit = (): Locator => item().locator(sel.commentSubmit).filter({ hasText: LINKEDIN_TEXT.commentSubmit }).first();
  const editorEmpty = async (): Promise<boolean> => {
    const box = editor();
    if ((await box.count()) === 0) return true;
    return ((await box.innerText()) ?? '').trim() === '';
  };
  // How many times the words are in the item's text with the editor taken out, case aside and without overlaps. The editor is cut
  // out of a copy, not its text from the item's, so a post's own copy of the words is still counted. The arrow runs in the page and
  // holds no named inner function, as the stealth browser has no `__name` global.
  const wordsCount = (): Promise<number> =>
    item().evaluate(
      (node, args) => {
        const words = args.words.toLowerCase();
        if (words === '') return 0;
        const copy = node.cloneNode(true) as Element;
        for (const box of Array.from(copy.querySelectorAll(args.editor))) box.remove();
        return (copy.textContent || '').toLowerCase().split(words).length - 1;
      },
      { words: input.comment, editor: sel.commentEditor },
      { timeout: 2_000 },
    );
  let typed = false;
  // Words left in the editor would be sent by a later press of the owner's, so a step that gives up empties it.
  const emptyEditor = async (): Promise<void> => {
    if (!typed) return;
    try {
      const box = editor();
      await box.press('Control+A', { timeout: 5_000 });
      await box.press('Backspace', { timeout: 5_000 });
    } catch (err) {
      options.log.warn(
        `linkedin: the comment box could not be emptied, so the comment's words may still be in the box on the page (${describeFailure(err)})`,
      );
    }
  };

  try {
    await assertPage(page);
    if ((await item().count()) === 0) {
      await page.goto(input.findUrl, { waitUntil: 'domcontentloaded', timeout: NAVIGATE_TIMEOUT_MS });
      await item().waitFor({ state: 'attached', timeout: POST_WAIT_MS }).catch(() => undefined);
      await assertPage(page);
      if ((await item().count()) === 0) {
        return { result: 'not_found', detail: 'the post is not on the search page or at its find address' };
      }
    }

    // First press: the post's own Comment button.
    await item().locator(sel.commentButton).first().scrollIntoViewIfNeeded({ timeout: CLICK_TIMEOUT_MS });
    await options.pace();
    if (options.shouldStop?.() === true) return { result: 'stopped' };
    await item().locator(sel.commentButton).first().click({ timeout: CLICK_TIMEOUT_MS });

    try {
      await editor().waitFor({ state: 'visible', timeout: EDITOR_WAIT_MS });
    } catch {
      return { result: 'no_box', detail: 'no comment box opened' };
    }

    // Second press: the editor, then the words.
    await wait();
    if (options.shouldStop?.() === true) return { result: 'stopped' };
    await editor().click({ timeout: CLICK_TIMEOUT_MS });
    typed = true;
    await editor().pressSequentially(input.comment, {
      delay: (options.typingDelayMs ?? realTypingDelayMs)(),
      timeout: 5_000 + input.comment.length * 100,
    });

    const ready = await until(async () => (await submit().isVisible()) && (await submit().isEnabled()), SUBMIT_WAIT_MS, page);
    if (!ready) {
      await emptyEditor();
      return { result: 'no_box', detail: 'no submit button showed' };
    }
    // Third press: submit. A stop asked for after the pause is the last chance to send nothing.
    const before = await wordsCount();
    await options.pace();
    if (options.shouldStop?.() === true) {
      await emptyEditor();
      return { result: 'stopped' };
    }
    await submit().click({ timeout: CLICK_TIMEOUT_MS });

    const seen = await until(async () => (await editorEmpty()) && (await wordsCount()) > before, RESULT_WAIT_MS, page);
    if (seen) return { result: 'commented' };
    if (await editorEmpty().catch(() => false)) {
      return { result: 'unverified', detail: 'the comment was sent but not seen under the post' };
    }
    await emptyEditor();
    return { result: 'failed', detail: 'the comment did not go' };
  } catch (err) {
    if (err instanceof LinkedInStop) {
      await emptyEditor();
      throw err;
    }
    await emptyEditor();
    return { result: 'failed', detail: describeFailure(err) };
  }
}
