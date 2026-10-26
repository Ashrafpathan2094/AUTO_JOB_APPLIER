import { existsSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { chromium, type Browser, type Page } from 'playwright';
import { afterAll, afterEach, beforeAll, beforeEach } from 'vitest';

export const FIXTURE_DIR = join(process.cwd(), 'tests', 'fixtures', 'naukri');

export function fixturePath(name: string): string {
  return join(FIXTURE_DIR, name);
}

export function hasFixture(name: string): boolean {
  return existsSync(fixturePath(name));
}

export function fixtureFileUrl(name: string): string {
  return pathToFileURL(fixturePath(name)).toString();
}

export async function loadFixture(page: Page, name: string): Promise<void> {
  await page.setContent(await readFile(fixturePath(name), 'utf8'));
}

export function useBrowser(): () => Page {
  let browser: Browser | undefined;
  let page: Page | undefined;
  beforeAll(async () => {
    browser = await chromium.launch();
  });
  afterAll(async () => {
    await browser?.close();
  });
  beforeEach(async () => {
    page = await browser!.newPage();
  });
  afterEach(async () => {
    await page?.close();
  });
  return () => {
    if (!page) throw new Error('page is only available inside a test');
    return page;
  };
}
