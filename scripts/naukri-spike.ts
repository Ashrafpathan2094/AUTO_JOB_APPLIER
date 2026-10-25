import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { createInterface } from 'node:readline/promises';
import { chromium } from 'playwright';
import { loadConfig } from '../src/config/env';
import { NAUKRI_URLS } from '../src/portals/naukri/selectors';

const FIXTURE_DIR = join('tests', 'fixtures', 'naukri');
const config = loadConfig();
await mkdir(FIXTURE_DIR, { recursive: true });

const context = await chromium.launchPersistentContext(join(config.run.dataDir, 'browser-profile'), {
  headless: false,
  viewport: { width: 1280, height: 900 },
});
const page = context.pages()[0] ?? (await context.newPage());

let apiCount = 0;
page.on('response', async (response) => {
  const url = response.url();
  if (!url.includes('/jobapi/')) return;
  console.log(`[api] ${response.status()} ${url}`);
  if (url.includes(NAUKRI_URLS.searchApiPath) && response.status() === 200) {
    apiCount += 1;
    try {
      const body = await response.json();
      await writeFile(join(FIXTURE_DIR, `search-api-${apiCount}.json`), JSON.stringify(body, null, 2), 'utf8');
      console.log(`[saved] search-api-${apiCount}.json`);
    } catch (err) {
      console.log(`[api] could not save body: ${err instanceof Error ? err.message : String(err)}`);
    }
  }
});

await page.goto(NAUKRI_URLS.home);
const rl = createInterface({ input: process.stdin, output: process.stdout });
console.log('Browse in the window. Commands:');
console.log('  save <name> [css selector]   save outerHTML of the first match (default: body) to tests/fixtures/naukri/<name>.html');
console.log('  count <css selector>         print how many elements match');
console.log('  text <css selector>          print the inner text of the first match');
console.log('  url                          print the current URL');
console.log('  quit');

for (;;) {
  const line = (await rl.question('spike> ')).trim();
  const [command, first, ...rest] = line.split(/\s+/);
  const selector = [first, ...rest].join(' ');
  try {
    if (command === 'quit') break;
    if (command === 'url') {
      console.log(page.url());
    } else if (command === 'count' && selector) {
      console.log(await page.locator(selector).count());
    } else if (command === 'text' && selector) {
      console.log(await page.locator(selector).first().innerText());
    } else if (command === 'save' && first) {
      const target = rest.join(' ') || 'body';
      const html = await page.locator(target).first().evaluate((el) => el.outerHTML);
      const clean = html.replace(/<script[\s\S]*?<\/script>/gi, '');
      await writeFile(join(FIXTURE_DIR, `${first}.html`), clean, 'utf8');
      console.log(`[saved] ${first}.html (${clean.length} chars) from "${target}"`);
    } else {
      console.log('unknown command');
    }
  } catch (err) {
    console.log(`error: ${err instanceof Error ? err.message : String(err)}`);
  }
}

rl.close();
await context.close();
