import { mkdir, rm, stat, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { createInterface } from 'node:readline/promises';
import type { Locator, Page } from 'playwright';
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
 * in, and passes any check LinkedIn shows, in the window. The only thing the search step does to the page is scroll it twice:
 * nothing is clicked, typed, or sent.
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
  console.log(`loginForm: ${await page.locator(LINKEDIN_SELECTORS.loginForm).count()} match(es)`);
}

/** The length of an element's text inside a post, or `none` when the selector finds nothing there. */
async function lengthOf(post: Locator, selector: string): Promise<string> {
  const part = post.locator(selector).first();
  if ((await part.count()) === 0) return 'none';
  return String((await part.innerText().catch(() => '')).trim().length);
}

async function search(page: Page, words: string, date: string): Promise<void> {
  const dir = await stepDir('search');
  await ensureLogin(page);
  // The address `npm run posts` opens for the same words and date, so the study shows the page the run will read.
  await open(page, postSearchUrl(words, date as PostDate));
  console.log(`landing path: ${new URL(page.url()).pathname}`);
  const selectors = LINKEDIN_SELECTORS.postSearch;
  for (const [name, selector] of Object.entries(selectors)) {
    console.log(`${name}: ${await page.locator(selector).count()} match(es)`);
  }
  const posts = page.locator(selectors.post);
  const shown = Math.min(await posts.count(), POSTS_SHOWN);
  for (let n = 0; n < shown; n += 1) {
    const post = posts.nth(n);
    const text = await lengthOf(post, selectors.text);
    const name = await lengthOf(post, selectors.actorName);
    const headline = await lengthOf(post, selectors.actorHeadline);
    const age = await lengthOf(post, selectors.age);
    const more = (await post.locator(selectors.more).count()) > 0;
    console.log(`post ${n + 1}: text ${text}, name ${name}, headline ${headline}, age ${age}, more found: ${more}`);
  }
  for (let n = 1; n <= SCROLLS; n += 1) {
    await page.mouse.wheel(0, 4000);
    await page.waitForTimeout(SCROLL_PAUSE_MS);
    console.log(`after scroll ${n}: ${await posts.count()} post(s)`);
  }
  console.log(`load more button: ${(await page.locator(selectors.loadMore).count()) > 0 ? 'exists' : 'none'}`);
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
