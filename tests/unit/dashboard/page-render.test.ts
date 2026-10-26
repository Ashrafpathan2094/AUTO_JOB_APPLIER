import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { join } from 'node:path';
import { chromium, type Browser, type Page } from 'playwright';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { ApplicationRecord, JobRef, QaRecord } from '../../../src/core/types';
import { createDashboardServer, type DashboardDeps } from '../../../src/dashboard/server';

// Runs the real page in headless Chromium against the real public directory, on 127.0.0.1, with in-memory stores.
// Every request other than the page's own origin is aborted, so nothing outside this machine is contacted.
// The functions passed to page.evaluate are fixed and only read the page. No string is ever evaluated as code.

const PUBLIC_DIR = join(process.cwd(), 'src', 'dashboard', 'public');
const MARKUP_TITLE = '<img src=x onerror="window.__pwned=1">';
const LONG_TITLE = 'T'.repeat(300);
const LONG_COMPANY = `https://example.com/${'c'.repeat(180)}`; // 200 characters, shown as a company name
const LONG_ANSWER = 'z'.repeat(400);
const DENIED = { status: 500, contentType: 'application/json', body: '{"error":"internal error"}' } as const;

function jobRef(id: string, title: string, company: string, url: string): JobRef {
  return { portal: 'naukri', id, title, company, url };
}

function application(overrides: Partial<ApplicationRecord> & Pick<ApplicationRecord, 'id' | 'job'>): ApplicationRecord {
  return {
    runId: 'run-1',
    portal: 'naukri',
    status: 'applied',
    questionsAsked: 1,
    dryRun: false,
    startedAt: '2026-10-24T09:00:00.000Z',
    finishedAt: '2026-10-24T09:05:00.000Z',
    ...overrides,
  };
}

// One job per URL case, plus a title that holds markup. Dates fix the day buckets and the newest-first order.
const records: ApplicationRecord[] = [
  application({ id: 'naukri:1', job: jobRef('1', MARKUP_TITLE, 'Acme', 'javascript:alert(1)') }),
  application({ id: 'naukri:2', job: jobRef('2', 'Analyst', 'Sample Ltd', 'http://example.com/x'), status: 'skipped', reason: 'Location', finishedAt: '2026-10-24T10:00:00.000Z' }),
  application({ id: 'naukri:3', job: jobRef('3', 'Designer', 'Sample Co', 'https://www.naukri.com/job-listings-x-1'), status: 'failed', reason: 'Timed out', finishedAt: '2026-10-25T08:00:00.000Z' }),
];

const qaRecords: QaRecord[] = [
  { applicationId: 'naukri:3', runId: 'run-1', question: { key: 'notice', text: 'Notice period?', type: 'text', required: true }, answer: { text: '30 days', source: 'rule' }, at: '2026-10-25T08:01:00.000Z' },
];

const longRecords: ApplicationRecord[] = [application({ id: 'naukri:9', job: jobRef('9', LONG_TITLE, LONG_COMPANY, 'https://example.com/job/9') })];
const longQa: QaRecord[] = [
  { applicationId: 'naukri:9', runId: 'run-1', question: { key: 'why', text: 'Why '.repeat(100), type: 'text', required: true }, answer: { text: LONG_ANSWER, source: 'ai', provider: 'groq' }, at: '2026-10-24T09:06:00.000Z' },
];

// Forty consecutive days, so the per-day bars overflow their container.
const manyDays: ApplicationRecord[] = Array.from({ length: 40 }, (_, i) => {
  const finishedAt = new Date(Date.UTC(2026, 8, 1 + i, 12)).toISOString();
  return application({ id: `naukri:d${i}`, job: jobRef(`d${i}`, `Role ${i}`, 'Sample', 'https://example.com/d'), finishedAt, startedAt: finishedAt });
});

// Failed after the Apply click, so the job may have been submitted. Plain Role failed before any click.
const unknownOutcome: ApplicationRecord[] = [
  application({ id: 'naukri:20', job: jobRef('20', 'Clicked Role', 'Click Co', 'https://www.naukri.com/job-listings-x-20'), status: 'failed', reason: 'no_outcome', submitAttempted: true, finishedAt: '2026-10-25T09:00:00.000Z' }),
  application({ id: 'naukri:21', job: jobRef('21', 'Plain Role', 'Plain Co', 'https://www.naukri.com/job-listings-x-21'), status: 'failed', reason: 'no_apply_button', finishedAt: '2026-10-25T08:00:00.000Z' }),
  // The reason is optional, and the note stands alone without it.
  application({ id: 'naukri:22', job: jobRef('22', 'Silent Role', 'Silent Co', 'https://www.naukri.com/job-listings-x-22'), status: 'failed', submitAttempted: true, finishedAt: '2026-10-25T07:00:00.000Z' }),
  // The flag is also set on a job that went through. That one needs no check.
  application({ id: 'naukri:23', job: jobRef('23', 'Done Role', 'Done Co', 'https://www.naukri.com/job-listings-x-23'), status: 'applied', submitAttempted: true, finishedAt: '2026-10-25T06:00:00.000Z' }),
];

// One job with an answer the form would not take, and one it took.
const rejectedRecords: ApplicationRecord[] = [
  application({ id: 'naukri:30', job: jobRef('30', 'Rejected Role', 'Reject Co', 'https://www.naukri.com/job-listings-x-30'), questionsAsked: 2 }),
];
const rejectedQa: QaRecord[] = [
  { applicationId: 'naukri:30', runId: 'run-1', question: { key: 'ctc', text: 'Expected CTC?', type: 'text', required: true }, answer: { text: '12', source: 'ai', provider: 'groq' }, at: '2026-10-24T09:01:00.000Z', rejected: true },
  { applicationId: 'naukri:30', runId: 'run-1', question: { key: 'notice', text: 'Notice period?', type: 'text', required: true }, answer: { text: '30 days', source: 'rule' }, at: '2026-10-24T09:02:00.000Z' },
];

// Tried in run-1 and again in run-2: the row is the run-2 record, and the Q&A log holds the answers of both runs.
const retriedRecords: ApplicationRecord[] = [
  application({ id: 'naukri:40', runId: 'run-1', job: jobRef('40', 'Retried Role', 'Retry Co', 'https://www.naukri.com/job-listings-x-40'), status: 'failed', reason: 'Timed out', startedAt: '2026-10-24T09:00:00.000Z', finishedAt: '2026-10-24T09:05:00.000Z' }),
  application({ id: 'naukri:40', runId: 'run-2', job: jobRef('40', 'Retried Role', 'Retry Co', 'https://www.naukri.com/job-listings-x-40'), startedAt: '2026-10-25T09:00:00.000Z', finishedAt: '2026-10-25T09:05:00.000Z' }),
];
const retriedQa: QaRecord[] = [
  { applicationId: 'naukri:40', runId: 'run-1', question: { key: 'old', text: 'Old question?', type: 'text', required: true }, answer: { text: 'old answer', source: 'rule' }, at: '2026-10-24T09:01:00.000Z' },
  { applicationId: 'naukri:40', runId: 'run-2', question: { key: 'new', text: 'New question?', type: 'text', required: true }, answer: { text: 'new answer', source: 'rule' }, at: '2026-10-25T09:01:00.000Z' },
];

// Older data: none of the Q&A records of this job carries the run id of its row, and one carries no run id at all.
const olderRecords: ApplicationRecord[] = [
  application({ id: 'naukri:50', runId: 'run-9', job: jobRef('50', 'Older Role', 'Old Co', 'https://www.naukri.com/job-listings-x-50'), questionsAsked: 3 }),
];
const olderQa: QaRecord[] = [
  { applicationId: 'naukri:50', runId: 'run-7', question: { key: 'one', text: 'First question?', type: 'text', required: true }, answer: { text: 'first answer', source: 'rule' }, at: '2026-10-22T09:01:00.000Z' },
  { applicationId: 'naukri:50', runId: 'run-8', question: { key: 'two', text: 'Second question?', type: 'text', required: true }, answer: { text: 'second answer', source: 'rule' }, at: '2026-10-23T09:01:00.000Z' },
  { applicationId: 'naukri:50', question: { key: 'three', text: 'Third question?', type: 'text', required: true }, answer: { text: 'third answer', source: 'rule' }, at: '2026-10-21T09:01:00.000Z' } as unknown as QaRecord,
];

// postedAt as a scraped value can be: text, missing, empty, markup, or not a string at all. Newest first by finish time.
const postedRecords: ApplicationRecord[] = [
  application({ id: 'naukri:60', job: { ...jobRef('60', 'Dated Role', 'Date Co', 'https://www.naukri.com/job-listings-x-60'), postedAt: '3 days ago' }, finishedAt: '2026-10-25T12:00:00.000Z' }),
  application({ id: 'naukri:61', job: jobRef('61', 'Undated Role', 'Date Co', 'https://www.naukri.com/job-listings-x-61'), finishedAt: '2026-10-25T11:00:00.000Z' }),
  application({ id: 'naukri:62', job: { ...jobRef('62', 'Blank Role', 'Date Co', 'https://www.naukri.com/job-listings-x-62'), postedAt: '' }, finishedAt: '2026-10-25T10:00:00.000Z' }),
  application({ id: 'naukri:65', job: { ...jobRef('65', 'Spaced Role', 'Date Co', 'https://www.naukri.com/job-listings-x-65'), postedAt: '   ' }, finishedAt: '2026-10-25T09:30:00.000Z' }),
  application({ id: 'naukri:63', job: { ...jobRef('63', 'Markup Role', 'Date Co', 'https://www.naukri.com/job-listings-x-63'), postedAt: MARKUP_TITLE }, finishedAt: '2026-10-25T09:00:00.000Z' }),
  application({ id: 'naukri:64', job: { ...jobRef('64', 'Numeric Role', 'Date Co', 'https://www.naukri.com/job-listings-x-64'), postedAt: 20261025 as unknown as string }, finishedAt: '2026-10-25T08:00:00.000Z' }),
];

function depsFor(applications: ApplicationRecord[], qa: QaRecord[] = qaRecords): DashboardDeps {
  return {
    applications: { readAll: async () => applications },
    qaStore: { readAll: async () => qa },
    providerState: { load: async () => ({ providers: {} }) },
    publicDir: PUBLIC_DIR,
    timeZone: 'UTC',
  };
}

let browser: Browser;
const servers: Server[] = [];

beforeAll(async () => {
  browser = await chromium.launch({ headless: true });
}, 60_000);

// Closes every server that a test started, then the browser.
afterAll(async () => {
  for (const server of servers) await new Promise<void>((resolve) => server.close(() => resolve()));
  await browser?.close();
});

// Serves the page over the given stores on a loopback port, and opens it in a fresh page. A dialog fails the test.
// The page closes after the test; the server closes in afterAll.
async function withPage(deps: DashboardDeps, run: (page: Page, origin: string) => Promise<void>, viewport = { width: 1280, height: 900 }): Promise<void> {
  const server: Server = createDashboardServer(deps);
  servers.push(server);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const page = await browser.newPage({ viewport });
  const dialogs: string[] = [];
  page.on('dialog', (dialog) => {
    dialogs.push(dialog.message());
    dialog.dismiss().catch(() => undefined);
  });
  await page.route('**/*', (route) => (new URL(route.request().url()).origin === origin ? route.continue() : route.abort()));
  try {
    await run(page, origin);
    expect(dialogs).toEqual([]);
  } finally {
    await page.close();
  }
}

// Waits for the applications table, which loads after stats and runs have settled, so their messages are in place.
async function openApp(page: Page, origin: string): Promise<void> {
  await page.goto(`${origin}/`, { waitUntil: 'load' });
  await page.waitForSelector('#applications tbody tr', { timeout: 5000 });
}

// Cell text for each application row, in table order.
function rowTexts(page: Page): Promise<string[][]> {
  return page.$$eval('#applications tbody tr', (rows) => rows.map((row) => Array.from((row as HTMLTableRowElement).cells, (cell) => cell.textContent ?? '')));
}

function messageOf(page: Page, selector: string): Promise<string | null> {
  return page.locator(selector).textContent({ timeout: 3000 });
}

// Applies the filters that are set now, then waits for the applications table to be replaced.
async function applyFiltersAndWait(page: Page): Promise<void> {
  const oldRow = await page.locator('#applications tbody tr').first().elementHandle();
  await page.click('#filters button[type=submit]');
  if (oldRow) await page.waitForFunction((row) => !row.isConnected, oldRow, { timeout: 5000 });
}

// Opens the Q&A panel of the row that holds the given title, and returns what the panel lists: each question with the
// answer cell and the source label beside it.
async function openQa(page: Page, title: string): Promise<Array<{ question: string; answer: string; source: string }>> {
  await page.locator('#applications tbody tr', { hasText: title }).locator('button.link').click();
  await page.waitForSelector('#applications tr.qa dl', { timeout: 5000 });
  return page.$$eval('#applications tr.qa dt', (terms) =>
    terms.map((term) => {
      const answer = term.nextElementSibling;
      return { question: term.textContent ?? '', answer: answer?.textContent ?? '', source: answer?.querySelector('.src')?.textContent ?? '' };
    }),
  );
}

// Parses the colors that getComputedStyle returns: rgb(...) and color(srgb ...) with channels from 0 to 1.
function parseColor(value: string): [number, number, number] {
  const rgb = value.match(/^rgba?\(([^)]+)\)$/);
  if (rgb) {
    const [r, g, b] = rgb[1].split(',').map((part) => Number.parseFloat(part));
    return [r, g, b];
  }
  const srgb = value.match(/^color\(srgb\s+([^)]+)\)$/);
  if (srgb) {
    const [r, g, b] = srgb[1]
      .split(/[\s/]+/)
      .filter(Boolean)
      .slice(0, 3)
      .map((part) => Number.parseFloat(part) * 255);
    return [r, g, b];
  }
  throw new Error(`unsupported color: ${value}`);
}

// WCAG 2.x relative luminance of an sRGB color.
function relativeLuminance([r, g, b]: [number, number, number]): number {
  const [R, G, B] = [r, g, b].map((channel) => {
    const s = channel / 255;
    return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * R + 0.7152 * G + 0.0722 * B;
}

// WCAG 2.x contrast ratio between two sRGB colors.
function contrastRatio(a: [number, number, number], b: [number, number, number]): number {
  const [hi, lo] = [relativeLuminance(a), relativeLuminance(b)].sort((x, y) => y - x);
  return (hi + 0.05) / (lo + 0.05);
}

describe('dashboard page renders job data as text', () => {
  it('shows only the https job as a link, and no markup from job data runs', () =>
    withPage(depsFor(records), async (page, origin) => {
      await openApp(page, origin);
      const links = await page.$$eval('#applications a', (anchors) => anchors.map((a) => ({ href: a.getAttribute('href'), rel: a.getAttribute('rel') })));
      expect(links).toHaveLength(1);
      expect(links[0].href).toBe('https://www.naukri.com/job-listings-x-1');
      expect(links[0].rel).toContain('noopener');
      const linkCells = (await rowTexts(page)).map((row) => row[6]);
      expect(linkCells.filter((text) => text === '-')).toHaveLength(2);
      expect((await rowTexts(page)).some((row) => row[3] === MARKUP_TITLE)).toBe(true);
      expect(await page.locator('#applications img').count()).toBe(0);
      expect(await page.evaluate(() => (window as Window & { __pwned?: unknown }).__pwned)).toBeUndefined();
    }));
});

describe('dashboard page wording and layout', () => {
  it('labels the first card Jobs and keeps data paths out of the header', () =>
    withPage(depsFor(records), async (page, origin) => {
      await openApp(page, origin);
      expect(await page.locator('#stats .label').first().textContent()).toBe('Jobs');
      const header = (await page.locator('header p').textContent()) ?? '';
      expect(header).toContain('configured data folder');
      expect(header).not.toContain('data/');
    }));

  it('keeps long text inside the page width at 1280px, including after a Q&A row opens', () =>
    withPage(depsFor(longRecords, longQa), async (page, origin) => {
      await openApp(page, origin);
      const fits = () => page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth);
      expect(await fits()).toBe(true);
      await page.locator('#applications button.link').click();
      await page.waitForSelector('#applications tr.qa dl', { timeout: 5000 });
      expect(await fits()).toBe(true);
    }));

  it('starts the per-day bars at the newest day', () =>
    withPage(depsFor(manyDays), async (page, origin) => {
      await openApp(page, origin);
      const bars = await page.$eval('#bars', (root) => ({
        overflows: root.scrollWidth > root.clientWidth,
        atEnd: Math.abs(root.scrollLeft - (root.scrollWidth - root.clientWidth)) <= 1,
      }));
      expect(bars).toEqual({ overflows: true, atEnd: true });
    }));
});

describe('dashboard page accessibility', () => {
  it('summarizes the per-day bars for assistive technology', () =>
    withPage(depsFor(records), async (page, origin) => {
      await openApp(page, origin);
      expect(await page.getAttribute('#bars', 'aria-label')).toBe(
        'Applications per day: 2026-10-24 1 applied 1 skipped 0 failed; 2026-10-25 0 applied 0 skipped 1 failed',
      );
    }));

  // A display:none region is left out of the accessibility tree, so a message written into it later is not announced.
  it('keeps the empty alert regions laid out, so a message that arrives later is announced', () =>
    withPage(depsFor(records), async (page, origin) => {
      await openApp(page, origin);
      for (const selector of ['#stats-error', '#runs-error', '#applications-error']) {
        expect(await page.locator(selector).evaluate((el) => getComputedStyle(el).display), selector).not.toBe('none');
      }
    }));

  it('says there are no applications when the bars are empty', () =>
    withPage(depsFor([]), async (page, origin) => {
      await page.goto(`${origin}/`, { waitUntil: 'load' });
      await page.waitForSelector('#stats .stat', { timeout: 5000 });
      expect(await page.getAttribute('#bars', 'aria-label')).toBe('No applications yet');
    }));

  it('names each Q&A button after its job and reports whether its panel is open', () =>
    withPage(depsFor(records), async (page, origin) => {
      await openApp(page, origin);
      const button = page.locator('#applications tbody tr', { hasText: 'Designer' }).locator('button.link');
      expect(await button.getAttribute('aria-label')).toBe('Questions for Designer at Sample Co: 1 shown');
      expect(await button.getAttribute('aria-expanded')).toBe('false');
      await button.click();
      await page.waitForSelector('#applications tr.qa dl', { timeout: 5000 });
      expect(await button.getAttribute('aria-expanded')).toBe('true');
      await button.click();
      expect(await button.getAttribute('aria-expanded')).toBe('false');
    }));

  for (const scheme of ['light', 'dark'] as const) {
    it(`meets 4.5:1 contrast for text, links, and badges in ${scheme} mode`, () =>
      withPage(depsFor(records), async (page, origin) => {
        await page.emulateMedia({ colorScheme: scheme });
        await openApp(page, origin);
        const colors = await page.evaluate(() => {
          const style = (selector: string) => {
            const node = document.querySelector(selector);
            if (!node) throw new Error(`missing ${selector}`);
            return getComputedStyle(node);
          };
          return {
            page: getComputedStyle(document.body).backgroundColor,
            error: style('#applications-error').color,
            link: style('#applications a').color,
            button: style('#applications button.link').color,
            muted: style('header .muted').color,
            appliedText: style('#applications .status.applied').color,
            appliedBg: style('#applications .status.applied').backgroundColor,
            skippedText: style('#applications .status.skipped').color,
            skippedBg: style('#applications .status.skipped').backgroundColor,
            failedText: style('#applications .status.failed').color,
            failedBg: style('#applications .status.failed').backgroundColor,
          };
        });
        const pairs: Array<[string, string, string]> = [
          ['error text', colors.error, colors.page],
          ['link', colors.link, colors.page],
          ['Q&A button', colors.button, colors.page],
          ['muted text', colors.muted, colors.page],
          ['applied badge', colors.appliedText, colors.appliedBg],
          ['skipped badge', colors.skippedText, colors.skippedBg],
          ['failed badge', colors.failedText, colors.failedBg],
        ];
        for (const [name, foreground, background] of pairs) {
          expect(contrastRatio(parseColor(foreground), parseColor(background)), `${scheme} ${name}`).toBeGreaterThanOrEqual(4.5);
        }
      }));
  }
});

describe('dashboard page loads each section on its own', () => {
  it('keeps runs and applications when stats fail, and a good filter keeps the stats message', () =>
    withPage(depsFor(records), async (page, origin) => {
      await page.route((url) => url.pathname === '/api/stats', (route) => route.fulfill(DENIED));
      await openApp(page, origin);
      expect(await page.locator('#stats .stat').count()).toBe(0);
      expect(await messageOf(page, '#stats-error')).toContain('Could not load statistics: /api/stats: HTTP 500');
      expect(await rowTexts(page)).toHaveLength(3);
      await applyFiltersAndWait(page);
      expect(await messageOf(page, '#stats-error')).toContain('Could not load statistics');
    }));

  it('keeps stats and applications when runs fail, and a good filter keeps the runs message', () =>
    withPage(depsFor(records), async (page, origin) => {
      await page.route((url) => url.pathname === '/api/runs', (route) => route.fulfill(DENIED));
      await openApp(page, origin);
      expect(await page.locator('#stats .stat').count()).toBe(5);
      expect(await messageOf(page, '#runs-error')).toContain('Could not load runs: /api/runs: HTTP 500');
      expect(await rowTexts(page)).toHaveLength(3);
      await applyFiltersAndWait(page);
      expect(await messageOf(page, '#runs-error')).toContain('Could not load runs');
    }));

  it('clears an applications failure only when a filter succeeds, and leaves the other messages alone', () =>
    withPage(depsFor(records), async (page, origin) => {
      await page.route((url) => url.pathname === '/api/stats', (route) => route.fulfill(DENIED));
      await page.route((url) => url.pathname === '/api/applications' && url.searchParams.get('status') === 'skipped', (route) => route.fulfill(DENIED));
      await openApp(page, origin);
      await page.selectOption('select[name=status]', 'skipped');
      await page.click('#filters button[type=submit]');
      await page.waitForFunction(() => (document.querySelector('#applications-error')?.textContent ?? '') !== '', null, { timeout: 5000 });
      expect(await messageOf(page, '#applications-error')).toContain('Could not load applications: /api/applications?status=skipped: HTTP 500');
      expect(await messageOf(page, '#stats-error')).toContain('Could not load statistics');
      expect(await rowTexts(page)).toHaveLength(3);
      await page.selectOption('select[name=status]', '');
      await applyFiltersAndWait(page);
      expect(await messageOf(page, '#applications-error')).toBe('');
      expect(await messageOf(page, '#stats-error')).toContain('Could not load statistics');
    }));
});

describe('dashboard page Q&A panels', () => {
  it('retries a failed Q&A load on the next single click, without a stale error row', () => {
    let attempts = 0;
    return withPage(depsFor(records), async (page, origin) => {
      await page.route('**/api/applications/naukri%3A3/qa', (route) => {
        attempts += 1;
        return attempts === 1 ? route.fulfill(DENIED) : route.continue();
      });
      await openApp(page, origin);
      const button = page.locator('#applications tbody tr', { hasText: 'Designer' }).locator('button.link');
      await button.click();
      await page.waitForSelector('#applications tr.qa-error', { timeout: 5000 });
      expect(await page.locator('#applications tr.qa').count()).toBe(0);
      expect(await button.getAttribute('aria-expanded')).toBe('false');
      await button.click();
      await page.waitForSelector('#applications tr.qa dl', { timeout: 5000 });
      expect(await page.locator('#applications tr.qa-error').count()).toBe(0);
      expect(await page.locator('#applications tr.qa').count()).toBe(1);
      expect(attempts).toBe(2);
      expect(await button.getAttribute('aria-expanded')).toBe('true');
      await button.click();
      expect(await page.locator('#applications tr.qa').count()).toBe(0);
      expect(await button.getAttribute('aria-expanded')).toBe('false');
    });
  });
});

describe('dashboard page unknown outcomes', () => {
  it('flags a failed job whose Apply button was clicked, and no other row', () =>
    withPage(depsFor(unknownOutcome), async (page, origin) => {
      await openApp(page, origin);
      const byTitle = Object.fromEntries((await rowTexts(page)).map((cells) => [cells[3], { badge: cells[1], reason: cells[4] }]));
      expect(byTitle).toEqual({
        'Clicked Role': { badge: 'failed (outcome unknown)', reason: 'no_outcome check on Naukri' },
        'Plain Role': { badge: 'failed', reason: 'no_apply_button' },
        'Silent Role': { badge: 'failed (outcome unknown)', reason: 'check on Naukri' },
        'Done Role': { badge: 'applied', reason: '' },
      });
      expect(await page.locator('#applications .note').allTextContents()).toEqual(['check on Naukri', 'check on Naukri']);
    }));

  it('keeps the failed badge style on an unknown outcome, and the page inside its width', () =>
    withPage(depsFor(unknownOutcome), async (page, origin) => {
      await openApp(page, origin);
      const badge = page.locator('#applications tbody tr', { hasText: 'Clicked Role' }).locator('.status');
      expect(await badge.getAttribute('class')).toBe('status failed');
      expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
    }));
});

describe('dashboard page Q&A panel contents', () => {
  it('marks a rejected answer in its source label, and leaves an accepted one alone', () =>
    withPage(depsFor(rejectedRecords, rejectedQa), async (page, origin) => {
      await openApp(page, origin);
      const shown = await openQa(page, 'Rejected Role');
      expect(shown.map((q) => [q.question, q.source])).toEqual([
        ['Expected CTC?', 'ai (groq) (rejected)'],
        ['Notice period?', 'rule'],
      ]);
    }));

  it('lists only the answers of the latest run for a job that was tried in two runs', () =>
    withPage(depsFor(retriedRecords, retriedQa), async (page, origin) => {
      await openApp(page, origin);
      expect(await page.locator('#applications tbody tr', { hasText: 'Retried Role' }).locator('button.link').textContent()).toBe('1 shown');
      expect((await openQa(page, 'Retried Role')).map((q) => q.question)).toEqual(['New question?']);
    }));

  it('lists every answer of a job when none of them belongs to the run of its row', () =>
    withPage(depsFor(olderRecords, olderQa), async (page, origin) => {
      await openApp(page, origin);
      expect(await page.locator('#applications tbody tr', { hasText: 'Older Role' }).locator('button.link').textContent()).toBe('3 shown');
      expect((await openQa(page, 'Older Role')).map((q) => q.question)).toEqual(['First question?', 'Second question?', 'Third question?']);
    }));
});

describe('dashboard page runs table', () => {
  it('says there are no runs yet when there are no records', () =>
    withPage(depsFor([]), async (page, origin) => {
      await openApp(page, origin);
      expect(await page.locator('#runs tbody tr').allTextContents()).toEqual(['No runs yet.']);
      expect(await page.getAttribute('#runs tbody td', 'colspan')).toBe('6');
    }));

  it('lists the runs without an empty-state row when there are some', () =>
    withPage(depsFor(records), async (page, origin) => {
      await openApp(page, origin);
      const rows = await page.locator('#runs tbody tr').allTextContents();
      expect(rows).toHaveLength(1);
      expect(rows[0]).toContain('run-1');
      expect(rows[0]).not.toContain('No runs yet.');
    }));
});

describe('dashboard page posted tooltip', () => {
  it('puts the posted text in a tooltip on the title, only for a non-blank string, and never as markup', () =>
    withPage(depsFor(postedRecords), async (page, origin) => {
      await openApp(page, origin);
      const cells = await page.$$eval('#applications tbody tr', (rows) =>
        rows.map((row) => {
          const cell = (row as HTMLTableRowElement).cells[3];
          return { text: cell.textContent ?? '', title: cell.getAttribute('title') };
        }),
      );
      expect(cells).toEqual([
        { text: 'Dated Role', title: 'Posted 3 days ago' },
        { text: 'Undated Role', title: null },
        { text: 'Blank Role', title: null },
        { text: 'Spaced Role', title: null },
        { text: 'Markup Role', title: `Posted ${MARKUP_TITLE}` },
        { text: 'Numeric Role', title: null },
      ]);
      expect(await page.locator('#applications img').count()).toBe(0);
      expect(await page.evaluate(() => (window as Window & { __pwned?: unknown }).__pwned)).toBeUndefined();
    }));
});

describe('dashboard page under its content security policy', () => {
  it('is sent the policy, and loads, draws the bars, and opens a Q&A panel without a violation', () =>
    withPage(depsFor(records), async (page, origin) => {
      await page.addInitScript(() => {
        const seen: string[] = [];
        (window as Window & { __violations?: string[] }).__violations = seen;
        document.addEventListener('securitypolicyviolation', (event) => seen.push(`${event.violatedDirective} ${event.blockedURI}`));
      });
      const response = await page.goto(`${origin}/`, { waitUntil: 'load' });
      expect(response?.headers()['content-security-policy']).toBe("default-src 'self'");
      await page.waitForSelector('#applications tbody tr', { timeout: 5000 });
      await page.locator('#applications tbody tr', { hasText: 'Designer' }).locator('button.link').click();
      await page.waitForSelector('#applications tr.qa dl', { timeout: 5000 });
      expect(await page.evaluate(() => (window as Window & { __violations?: string[] }).__violations)).toEqual([]);
      // The segment heights are set through the CSSOM, which the policy allows.
      const heights = await page.$$eval('#bars .seg', (segs) => segs.map((seg) => (seg as HTMLElement).offsetHeight));
      expect(heights.length).toBeGreaterThan(0);
      expect(heights.every((height) => height > 0)).toBe(true);
    }));
});
