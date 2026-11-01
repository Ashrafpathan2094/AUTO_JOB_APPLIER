import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { createInterface } from 'node:readline/promises';
import { config as loadDotenv } from 'dotenv';
import { BrowserContext, chromium } from 'playwright';
import { stripTerminalControls } from '../src/core/terminal-text';
import { NAUKRI_URLS } from '../src/portals/naukri/selectors';

loadDotenv({ quiet: true });
const dataDir = process.env.DATA_DIR?.trim() || './data';
// Raw captures can contain personal data, so they go to the gitignored data folder.
const RAW_DIR = join(dataDir, 'fixtures-raw');
const FIXTURE_NAME = /^[A-Za-z0-9_-]+$/;
await mkdir(RAW_DIR, { recursive: true });

/** Masks email addresses and Indian mobile numbers. Applied to every capture before it is written. */
function redact(text: string): string {
  return text
    .replace(/[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/g, 'candidate@example.com')
    .replace(/(?<!\d)(?:\+?91[-\s]?)?[6-9]\d{9}(?!\d)/g, '9999999999');
}

/** Drops script blocks and hidden inputs (which can carry tokens) from an HTML capture. */
function stripHtml(html: string): string {
  return html
    .replace(/<script[\s\S]*?<\/script>/gi, '')
    .replace(/<input\b[^>]*type=["']?hidden["']?[^>]*>/gi, '');
}

/**
 * An error's message without terminal controls. Page text, URLs, and error messages can carry escape sequences, so every
 * one of them is printed through stripTerminalControls.
 */
function errorText(err: unknown): string {
  return stripTerminalControls(err instanceof Error ? err.message : String(err));
}

const browser = await chromium.launch({
  headless: false,
  channel: 'chrome', // Use installed Google Chrome
  args: ['--start-maximized'],
});
// A null viewport lets pages see the maximized window's real size. Playwright refuses deviceScaleFactor alongside it.
const context: BrowserContext = await browser.newContext({
  viewport: null,
  locale: 'en-IN',
  timezoneId: 'Asia/Kolkata',
  colorScheme: 'light',
});
const page = context.pages()[0] ?? (await context.newPage());

let apiCount = 0;
page.on('response', async (response) => {
  const url = response.url();
  if (!url.includes(NAUKRI_URLS.apiPathPrefix)) return;
  console.log(`[api] ${response.status()} ${stripTerminalControls(url)}`);
  if (url.includes(NAUKRI_URLS.searchApiPath) && response.status() === 200) {
    apiCount += 1;
    try {
      const body = await response.json();
      const path = join(RAW_DIR, `search-api-${apiCount}.json`);
      await writeFile(path, redact(JSON.stringify(body, null, 2)), 'utf8');
      console.log(`[saved] ${path}`);
    } catch (err) {
      console.log(`[api] could not save body: ${errorText(err)}`);
    }
  }
});

await page.goto(NAUKRI_URLS.home);
const rl = createInterface({ input: process.stdin, output: process.stdout });
console.log('Browse in the window. Commands:');
console.log('  save <name> [css selector]   save outerHTML of the first match (default: body) to data/fixtures-raw/<name>.html');
console.log('  count <css selector>         print how many elements match');
console.log('  text <css selector>          print the inner text of the first match');
console.log('  url                          print the current URL');
console.log('  quit');

/**
 * Reads one command line. Rejects with 'input closed' once stdin has ended, whether it ended
 * during this read or before it started.
 */
function readCommand(): Promise<string> {
  return new Promise<string>((resolve, reject) => {
    const onClose = () => reject(new Error('input closed'));
    rl.once('close', onClose);
    rl.question('spike> ').then(
      (answer) => {
        rl.off('close', onClose);
        resolve(answer);
      },
      (err: unknown) => {
        rl.off('close', onClose);
        // Asking a closed interface rejects with ERR_USE_AFTER_CLOSE: the same end of input.
        const closedEarly = err instanceof Error && 'code' in err && err.code === 'ERR_USE_AFTER_CLOSE';
        reject(closedEarly ? new Error('input closed') : err);
      },
    );
  });
}

try {
  for (;;) {
    let input: string;
    try {
      input = await readCommand();
    } catch (err) {
      if (err instanceof Error && err.message === 'input closed') break;
      throw err;
    }
    const line = input.trim();
    const [command, first, ...rest] = line.split(/\s+/);
    const selector = [first, ...rest].join(' ');
    try {
      if (command === 'quit') break;
      if (command === 'url') {
        console.log(stripTerminalControls(page.url()));
      } else if (command === 'count' && selector) {
        console.log(await page.locator(selector).count());
      } else if (command === 'text' && selector) {
        console.log(stripTerminalControls(await page.locator(selector).first().innerText()));
      } else if (command === 'save' && first) {
        if (!FIXTURE_NAME.test(first)) {
          console.log('invalid fixture name (letters, digits, - and _ only)');
        } else {
          const target = rest.join(' ') || 'body';
          const html = await page.locator(target).first().evaluate((el) => el.outerHTML);
          const clean = redact(stripHtml(html));
          const path = join(RAW_DIR, `${first}.html`);
          await writeFile(path, clean, 'utf8');
          console.log(`[saved] ${path} (${clean.length} chars) from "${target}"`);
        }
      } else {
        console.log('unknown command');
      }
    } catch (err) {
      console.log(`error: ${errorText(err)}`);
    }
  }
} finally {
  rl.close();
  // Closing the browser closes its context too. Closing only the context would leave Chrome running and the script waiting.
  await browser.close();
}
