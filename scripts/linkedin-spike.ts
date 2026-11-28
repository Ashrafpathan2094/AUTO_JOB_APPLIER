import { mkdir, rm, stat, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { createInterface } from 'node:readline/promises';
import type { Page } from 'playwright';
import { loadConfig } from '../src/config/env';
import { redact, stripHtml } from '../src/core/captures';
import { redactContacts } from '../src/core/contacts';
import { stripTerminalControls } from '../src/core/terminal-text';
import { postSearchUrl, type PostDate } from '../src/portals/linkedin/posts';
import { LINKEDIN_PROFILE_DIR, LINKEDIN_SELECTORS, LINKEDIN_URLS } from '../src/portals/linkedin/selectors';
import { CHECK_MESSAGE, isCheckPage, isLoggedIn, launchLinkedIn, LOGIN_MESSAGE, probeSession } from '../src/portals/linkedin/session';

/**
 * The study of LinkedIn's posts search page: `npm run spike:linkedin -- login` or
 * `npm run spike:linkedin -- search "<words>" [past-24h|past-week|past-month]`. Each step opens the saved LinkedIn profile,
 * saves a masked copy of the page it visits under data/linkedin/study/<step>-<time>/, and closes the browser. The owner logs
 * in, and passes any check LinkedIn shows, in the window. The only thing the search step does to the page is scroll its results
 * pane twice: nothing is clicked, typed, or sent.
 *
 * What it prints is structure only: counts and lengths, never a post's text, a name, or an address. The saved copy has
 * emails and phone numbers masked, but names and posts stay in it, so it lives under the gitignored data folder and is read
 * for its structure only.
 */
const STEPS = ['login', 'search "<words>" [past-24h|past-week|past-month]'];
const DATES = ['past-24h', 'past-week', 'past-month'];

const config = loadConfig({ requireAi: false, requireKeywords: false });
const STUDY_DIR = join(config.run.dataDir, 'linkedin', 'study');
/** Without a terminal, waitForOwner waits for this file instead of Enter, and deletes it once seen. */
const CONTINUE_FILE = join(STUDY_DIR, 'continue');
const OWNER_WAIT_MS = 15 * 60 * 1000;
const SETTLE_MS = 4000;
const SCROLLS = 2;
const SCROLL_PAUSE_MS = 5000;
const POSTS_SHOWN = 3;

function errorText(err: unknown): string {
  return stripTerminalControls(err instanceof Error ? err.message : String(err));
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/** Local time as YYYYMMDD-HHMMSS, for folder names. */
function stamp(): string {
  const d = new Date();
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}${pad(d.getMonth() + 1)}${pad(d.getDate())}-${pad(d.getHours())}${pad(d.getMinutes())}${pad(d.getSeconds())}`;
}

async function stepDir(step: string): Promise<string> {
  const dir = join(STUDY_DIR, `${step}-${stamp()}`);
  await mkdir(dir, { recursive: true });
  return dir;
}

/** Saves the page as it is now, with emails and phone numbers masked twice over (the capture's masks and the contact masks). */
async function saveHtml(dir: string, name: string, page: Page): Promise<void> {
  const html = redactContacts(redact(stripHtml(await page.content())));
  await writeFile(join(dir, `${name}.html`), html, 'utf8');
  console.log(`[saved] ${join(dir, `${name}.html`)} (${html.length} chars)`);
}

/** Prints the message, then waits for Enter at a terminal, or otherwise for the continue file, up to fifteen minutes. */
async function waitForOwner(message: string): Promise<void> {
  console.log(message);
  if (process.stdin.isTTY) {
    const rl = createInterface({ input: process.stdin, output: process.stdout });
    try {
      await rl.question('Press Enter to continue... ');
    } finally {
      rl.close();
    }
    return;
  }
  console.log(`(no terminal: waiting up to 15 minutes for the file ${CONTINUE_FILE})`);
  const deadline = Date.now() + OWNER_WAIT_MS;
  while (Date.now() < deadline) {
    try {
      await stat(CONTINUE_FILE);
      await rm(CONTINUE_FILE, { force: true });
      return;
    } catch {
      await sleep(1000);
    }
  }
  throw new Error('waited 15 minutes for the owner, giving up');
}

/** A check pauses for the owner; one that is still there afterwards ends the step. */
async function passCheck(page: Page): Promise<void> {
  if (!(await isCheckPage(page))) return;
  await waitForOwner(CHECK_MESSAGE);
  await page.waitForTimeout(SETTLE_MS);
  if (await isCheckPage(page)) throw new Error('the check is still showing');
}

/** Opens an address and prints only its path, as an address can carry the owner's search words. */
async function open(page: Page, url: string): Promise<void> {
  console.log(`[open] ${new URL(url).pathname}`);
  await page.goto(url, { waitUntil: 'domcontentloaded' });
  await page.waitForTimeout(SETTLE_MS);
  await passCheck(page);
}

/** Opens the feed, and when the browser is not logged in, asks the owner to log in and looks again. */
async function ensureLogin(page: Page): Promise<void> {
  if (await probeSession(page)) return;
  await passCheck(page);
  await waitForOwner(LOGIN_MESSAGE);
  await page.waitForTimeout(SETTLE_MS);
  if (!(await probeSession(page))) throw new Error('LinkedIn is still not logged in');
}

async function login(page: Page): Promise<void> {
  const dir = await stepDir('login');
  await open(page, LINKEDIN_URLS.home);
  if (!(await isLoggedIn(page))) await waitForOwner(LOGIN_MESSAGE);
  await passCheck(page);
  await saveHtml(dir, 'home', page);
  console.log(`logged in: ${await isLoggedIn(page)}, landing path: ${new URL(page.url()).pathname}`);
  console.log(`loggedInMarker: ${await page.locator(LINKEDIN_SELECTORS.loggedInMarker).count()} match(es)`);
  console.log(`loggedInMarker visible: ${await page.locator(LINKEDIN_SELECTORS.loggedInMarker).first().isVisible().catch(() => false)}`);
  console.log(`loginForm: ${await page.locator(LINKEDIN_SELECTORS.loginForm).count()} match(es)`);
}

/**
 * Runs in the page: for the first posts, the structure of each as lengths and kinds, never its words. A post's name is the first
 * line of its name link; its headline and age are the text between that link and the text box; the age is shown by its unit only.
 */
const POST_STRUCTURE = `((postSel, textSel, actorSel, shown) => {
  const posts = Array.from(document.querySelectorAll(postSel)).slice(0, shown);
  return posts.map((post) => {
    const links = Array.from(post.querySelectorAll(actorSel));
    const nameLink = links.find((link) => (link.innerText || '').trim() !== '') || null;
    const box = post.querySelector(textSel);
    const pieces = [];
    if (nameLink) {
      const walker = document.createTreeWalker(post, NodeFilter.SHOW_TEXT);
      for (let node = walker.nextNode(); node; node = walker.nextNode()) {
        if (nameLink.contains(node) || !(nameLink.compareDocumentPosition(node) & Node.DOCUMENT_POSITION_FOLLOWING)) continue;
        if (box && (box.contains(node) || !(box.compareDocumentPosition(node) & Node.DOCUMENT_POSITION_PRECEDING))) continue;
        const piece = (node.textContent || '').replace(/\\s+/g, ' ').trim();
        if (piece) pieces.push(piece);
      }
    }
    const AGE = /(\\d+)\\s?(mo|yr|s|m|h|d|w|y)\\b/;
    const ageIndex = pieces.findIndex((piece) => piece.length <= 30 && AGE.test(piece));
    const ageUnit = ageIndex === -1 ? 'none' : AGE.exec(pieces[ageIndex])[2];
    const headline = pieces.find((piece, index) => index !== ageIndex && piece.length >= 15);
    const href = nameLink ? nameLink.getAttribute('href') || '' : '';
    const author = href.indexOf('/in/') !== -1 ? 'person' : href.indexOf('/company/') !== -1 || href.indexOf('/showcase/') !== -1 ? 'company' : href ? 'other' : 'none';
    const style = box ? getComputedStyle(box) : null;
    return {
      name: nameLink ? (nameLink.innerText || '').trim().split('\\n')[0].length : 'none',
      headline: headline ? headline.length : 'none',
      ageUnit,
      text: box ? (box.innerText || '').trim().length : 'none',
      author,
      clamped: box ? { lineClamp: style.webkitLineClamp, overflow: style.overflow, clientHeight: box.clientHeight, scrollHeight: box.scrollHeight } : 'no text box',
    };
  });
})`;

async function search(page: Page, words: string, date: string): Promise<void> {
  const dir = await stepDir('search');
  await ensureLogin(page);
  // The address `npm run posts` opens for the same words and date, so the study shows the page the run will read.
  await open(page, postSearchUrl(words, date as PostDate));
  console.log(`landing path: ${new URL(page.url()).pathname}`);
  const selectors = LINKEDIN_SELECTORS.postSearch;
  console.log(`loggedInMarker visible: ${await page.locator(LINKEDIN_SELECTORS.loggedInMarker).first().isVisible().catch(() => false)}`);
  const posts = page.locator(selectors.post);
  console.log(`posts: ${await posts.count()}`);
  const shown = (await page.evaluate(`(${POST_STRUCTURE})(${JSON.stringify(selectors.post)}, ${JSON.stringify(selectors.text)}, ${JSON.stringify(selectors.actorLink)}, ${POSTS_SHOWN})`)) as Array<Record<string, unknown>>;
  shown.forEach((post, n) => {
    console.log(`post ${n + 1}: name ${post.name}, headline ${post.headline}, age unit ${post.ageUnit}, text ${post.text}, author ${post.author}, text box ${JSON.stringify(post.clamped)}`);
  });
  // The results scroll inside a pane of their own; setting its scroll position is all the study does to the page.
  const paneSize = `(() => { const pane = document.querySelector(${JSON.stringify(selectors.pane)}); return pane ? { clientHeight: pane.clientHeight, scrollHeight: pane.scrollHeight } : null; })()`;
  console.log(`pane ${selectors.pane}: ${JSON.stringify(await page.evaluate(paneSize))}`);
  for (let n = 1; n <= SCROLLS; n += 1) {
    await page.evaluate(
      `(() => { const pane = document.querySelector(${JSON.stringify(selectors.pane)}) || document.scrollingElement; pane.scrollTop = pane.scrollHeight; })()`,
    );
    await page.waitForTimeout(SCROLL_PAUSE_MS);
    console.log(`after scroll ${n}: ${await posts.count()} post(s), pane ${JSON.stringify(await page.evaluate(paneSize))}`);
  }
  await saveHtml(dir, 'search', page);
}

const [step, words, date = 'past-24h'] = process.argv.slice(2);
if (!step || !['login', 'search'].includes(step)) {
  console.error(`Usage: npm run spike:linkedin -- <step> [args]\nSteps: ${STEPS.join(', ')}`);
  process.exit(2);
}
if (step === 'search' && (!words || !DATES.includes(date))) {
  console.error(`Usage: npm run spike:linkedin -- search "<words>" [${DATES.join('|')}]`);
  process.exit(2);
}

await mkdir(STUDY_DIR, { recursive: true });
const { context, page } = await launchLinkedIn({ userDataDir: LINKEDIN_PROFILE_DIR(config.run.dataDir), headless: false });
context.setDefaultTimeout(30000);
try {
  if (step === 'login') await login(page);
  else await search(page, words ?? '', date);
} catch (err) {
  console.error(`error: ${errorText(err)}`);
  process.exitCode = 1;
} finally {
  await context.close();
}
