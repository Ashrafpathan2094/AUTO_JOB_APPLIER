import { mkdir, rm, stat, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { createInterface } from 'node:readline/promises';
import type { BrowserContext, Page } from 'playwright';
import { loadConfig } from '../src/config/env';
import { describeShape } from '../src/core/json-fields';
import { stripTerminalControls } from '../src/core/terminal-text';
import { launchNaukri } from '../src/portals/naukri/session';

/**
 * The phase 0 study of Indeed's pages: `npm run spike:indeed -- <step> [args]`. Each step opens the saved Indeed profile,
 * saves copies of the pages it visits under data/indeed/study/<step>-<time>/, and closes the browser. Nothing is submitted
 * and nothing is typed into any field. The owner logs in, and passes any check Indeed shows, in the window.
 *
 * The captures are the pages as the logged-in owner sees them: emails and phone numbers are masked, but the owner's name,
 * resume text, and answers stay in them. They live under the gitignored data folder and are read for their structure only.
 */
const STEPS = ['login', 'search <keyword> [location]', 'job <jobKey>', 'form <jobKey>', 'record', 'myjobs'];

const config = loadConfig({ requireAi: false, requireKeywords: false });
const DOMAIN = config.indeed.domain;
const STUDY_DIR = join(config.run.dataDir, 'indeed', 'study');
const PROFILE_DIR = join(config.run.dataDir, 'indeed', 'browser-profile');
/** Without a terminal, waitForOwner waits for this file instead of Enter, and deletes it once seen. */
const CONTINUE_FILE = join(STUDY_DIR, 'continue');
const OWNER_WAIT_MS = 15 * 60 * 1000;
const CHECK_TITLE = /just a moment|verify|attention required|captcha/i;
const SETTLE_MS = 3000;
const MAX_FORM_STEPS = 12;
/** The status words Indeed's help pages list for My jobs, plus the plain ones. */
const STATUS_WORDS = /application viewed|not selected|interviewing|offer received|hired|applied|submitted|draft/i;

/** Masks email addresses and Indian mobile numbers. Applied to every capture before it is written. */
function redact(text: string): string {
  return text
    .replace(/[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/g, 'candidate@example.com')
    .replace(/(?<!\d)(?:\+?91[-\s]?)?[6-9]\d{9}(?!\d)/g, '9999999999');
}

/** Drops script blocks, hidden inputs, and reCAPTCHA's token field (each can carry a token) from an HTML capture. */
function stripHtml(html: string): string {
  return html
    .replace(/<script[\s\S]*?<\/script>/gi, '')
    .replace(/<input\b[^>]*type=["']?hidden["']?[^>]*>/gi, '')
    .replace(/<textarea\b[^>]*g-recaptcha-response[^>]*>[\s\S]*?<\/textarea>/gi, '');
}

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

async function saveHtml(dir: string, name: string, page: Page): Promise<void> {
  const html = redact(stripHtml(await page.content()));
  await writeFile(join(dir, `${name}.html`), html, 'utf8');
  console.log(`[saved] ${join(dir, `${name}.html`)} (${html.length} chars)`);
}

async function saveJson(dir: string, name: string, value: unknown): Promise<void> {
  await writeFile(join(dir, `${name}.json`), redact(JSON.stringify(value, null, 2)), 'utf8');
  console.log(`[saved] ${join(dir, `${name}.json`)}`);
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

async function isCheck(page: Page): Promise<boolean> {
  return CHECK_TITLE.test(await page.title()) || page.url().includes('challenge');
}

/** A check pauses for the owner; one that is still there afterwards ends the step. */
async function passCheck(page: Page): Promise<void> {
  if (!(await isCheck(page))) return;
  await waitForOwner('Indeed is showing a check. Pass it in the browser window.');
  await page.waitForTimeout(SETTLE_MS);
  if (await isCheck(page)) throw new Error('the check is still showing');
}

async function open(page: Page, url: string): Promise<void> {
  console.log(`[open] ${url}`);
  await page.goto(url, { waitUntil: 'domcontentloaded' });
  await page.waitForTimeout(SETTLE_MS);
  await passCheck(page);
}

type Mosaic = { mosaic?: { providerData?: Record<string, unknown> } };

/** What a result page holds: card counts under a few selectors, the job keys, the Easily-apply marks, and the next-page link. */
async function searchSummary(page: Page): Promise<Record<string, unknown>> {
  const inPage = await page.evaluate(() => {
    const classesOf = (el: Element) => el.getAttribute('class') ?? '';
    const leaf = (el: Element) => el.children.length === 0;
    const all = Array.from(document.querySelectorAll('*'));
    const counts: Record<string, number> = {};
    for (const sel of ['[data-jk]', 'a[data-jk]', '.job_seen_beacon', 'li .result', 'h2.jobTitle', '.cardOutline', '[data-testid="slider_item"]']) {
      counts[sel] = document.querySelectorAll(sel).length;
    }
    const jobKeys = Array.from(new Set(Array.from(document.querySelectorAll('[data-jk]')).map((el) => el.getAttribute('data-jk') ?? '')));
    const easilyApplyLabels = all
      .filter((el) => leaf(el) && /easily apply/i.test(el.textContent ?? ''))
      .map((el) => ({ tag: el.tagName.toLowerCase(), classes: classesOf(el), testId: el.getAttribute('data-testid'), text: (el.textContent ?? '').trim() }));
    const easilyApplyLinks = Array.from(document.querySelectorAll('a'))
      .filter((a) => /easily apply/i.test(a.textContent ?? ''))
      .map((a) => a.getAttribute('href'));
    const nextCandidates = ['a[data-testid="pagination-page-next"]', 'a[aria-label="Next Page"]', 'a[aria-label="Next"]', 'nav[aria-label*="agination" i] a:last-of-type'];
    let next: { selector: string; href: string | null } | null = null;
    for (const sel of nextCandidates) {
      const el = document.querySelector(sel);
      if (el) {
        next = { selector: sel, href: el.getAttribute('href') };
        break;
      }
    }
    const inlineScripts = Array.from(document.querySelectorAll('script'))
      .filter((s) => !s.src && (s.textContent ?? '').length > 2000)
      .map((s) => ({ id: s.id, type: s.type, length: (s.textContent ?? '').length }));
    const mosaic = (window as unknown as Mosaic).mosaic;
    return {
      title: document.title,
      counts,
      jobKeys,
      easilyApplyLabels: easilyApplyLabels.slice(0, 40),
      easilyApplyLinks: easilyApplyLinks.slice(0, 40),
      next,
      inlineScripts: inlineScripts.slice(0, 15),
      mosaicProviders: Object.keys(mosaic?.providerData ?? {}),
    };
  });
  const jobcards = await page.evaluate(() => (window as unknown as Mosaic).mosaic?.providerData?.['mosaic-provider-jobcards']);
  return { url: page.url(), ...inPage, jobcardsShape: describeShape(jobcards, 5) };
}

/** The apply buttons and links of a job page, and any "applied" marker. Links keep their host only. */
async function jobSummary(page: Page): Promise<Record<string, unknown>> {
  const inPage = await page.evaluate(() => {
    const classesOf = (el: Element) => el.getAttribute('class') ?? '';
    const text = (el: Element) => (el.textContent ?? '').trim().replace(/\s+/g, ' ').slice(0, 80);
    const hostOf = (el: Element) => {
      const href = el.getAttribute('href');
      if (!href) return null;
      try {
        return new URL(href, location.href).host;
      } catch {
        return 'invalid';
      }
    };
    const applyControls = Array.from(document.querySelectorAll('button, a, [role="button"]'))
      .filter((el) => /apply/i.test(el.textContent ?? ''))
      .map((el) => ({ tag: el.tagName.toLowerCase(), id: el.id, classes: classesOf(el), testId: el.getAttribute('data-testid'), text: text(el), host: hostOf(el) }));
    const appliedMarks = Array.from(document.querySelectorAll('*'))
      .filter((el) => el.children.length === 0 && /\bapplied\b/i.test(el.textContent ?? ''))
      .map((el) => ({ tag: el.tagName.toLowerCase(), classes: classesOf(el), testId: el.getAttribute('data-testid'), text: text(el) }));
    return { title: document.title, h1: Array.from(document.querySelectorAll('h1')).map(text), applyControls: applyControls.slice(0, 30), appliedMarks: appliedMarks.slice(0, 30) };
  });
  return { url: page.url(), ...inPage };
}

interface FormInput {
  tag: string;
  type: string;
  name: string;
  id: string;
  ariaLabel: string | null;
  label: string;
  required: boolean;
  empty: boolean;
  options?: number;
}

interface FormStep {
  path: string;
  headings: string[];
  inputs: FormInput[];
  buttons: string[];
  errors: string[];
}

/** One form step: its address path, headings, every input with its label and required mark, every button, and any error texts. */
async function formStepSummary(page: Page): Promise<FormStep> {
  return page.evaluate(() => {
    const text = (el: Element | null) => (el?.textContent ?? '').trim().replace(/\s+/g, ' ').slice(0, 160);
    const labelOf = (el: HTMLInputElement | HTMLSelectElement | HTMLTextAreaElement) => {
      const byFor = el.id ? document.querySelector(`label[for="${CSS.escape(el.id)}"]`) : null;
      if (byFor) return text(byFor);
      const wrapping = el.closest('label');
      if (wrapping) return text(wrapping);
      const labelledBy = el.getAttribute('aria-labelledby');
      if (labelledBy) return labelledBy.split(/\s+/).map((id) => text(document.getElementById(id))).join(' ');
      const legend = el.closest('fieldset')?.querySelector('legend');
      return legend ? text(legend) : '';
    };
    const inputs = Array.from(document.querySelectorAll<HTMLInputElement | HTMLSelectElement | HTMLTextAreaElement>('input, select, textarea')).map((el) => {
      const type = el instanceof HTMLInputElement ? el.type : el.tagName.toLowerCase();
      let empty: boolean;
      if (type === 'radio' || type === 'checkbox') {
        const group = el.getAttribute('name') ? document.querySelectorAll<HTMLInputElement>(`input[name="${CSS.escape(el.getAttribute('name') ?? '')}"]`) : [el as HTMLInputElement];
        empty = !Array.from(group).some((g) => g.checked);
      } else {
        empty = el.value.trim() === '';
      }
      const entry: FormInput = {
        tag: el.tagName.toLowerCase(),
        type,
        name: el.getAttribute('name') ?? '',
        id: el.id,
        ariaLabel: el.getAttribute('aria-label'),
        label: labelOf(el),
        required: el.required || el.getAttribute('aria-required') === 'true',
        empty,
      };
      if (el instanceof HTMLSelectElement) entry.options = el.options.length;
      return entry;
    });
    const buttons = Array.from(document.querySelectorAll('button, [role="button"], input[type="submit"]')).map((el) =>
      el instanceof HTMLInputElement ? el.value : text(el),
    );
    const errors = Array.from(document.querySelectorAll('[role="alert"], [aria-live="assertive"], [class*="error" i], [id*="error" i]'))
      .map((el) => text(el))
      .filter((t) => t.length > 0);
    const step: FormStep = {
      path: location.pathname,
      headings: Array.from(document.querySelectorAll('h1, h2, h3')).map((el) => text(el)).filter((t) => t.length > 0).slice(0, 12),
      inputs,
      buttons: buttons.filter((t) => t.length > 0).slice(0, 30),
      errors: Array.from(new Set(errors)).slice(0, 12),
    };
    return step;
  });
}

function stepKey(step: FormStep): string {
  return `${step.path}|${step.headings[0] ?? ''}`;
}

async function login(context: BrowserContext, page: Page): Promise<void> {
  const dir = await stepDir('login');
  await open(page, `https://${DOMAIN}/`);
  await waitForOwner('Log in to Indeed in the browser window.');
  await passCheck(page);
  await saveHtml(dir, 'home', page);
  const header = await page.evaluate(() => ({
    title: document.title,
    signInLinks: Array.from(document.querySelectorAll('a')).filter((a) => /sign in/i.test(a.textContent ?? '')).length,
    headerLinks: Array.from(document.querySelectorAll('header a, nav a'))
      .map((a) => (a.textContent ?? '').trim().replace(/\s+/g, ' '))
      .filter((t) => t.length > 0 && t.length < 40)
      .slice(0, 30),
    accountCandidates: Array.from(document.querySelectorAll('[data-gnav-element-name], [aria-label*="account" i], [id*="AccountMenu" i]'))
      .map((el) => ({ tag: el.tagName.toLowerCase(), id: el.id, gnav: el.getAttribute('data-gnav-element-name'), ariaLabel: el.getAttribute('aria-label') }))
      .slice(0, 20),
  }));
  await saveJson(dir, 'home', { url: page.url(), pages: context.pages().length, ...header });
}

async function search(page: Page, keyword: string, location: string): Promise<void> {
  const dir = await stepDir('search');
  const first = `https://${DOMAIN}/jobs?q=${encodeURIComponent(keyword)}&l=${encodeURIComponent(location)}&sort=date&fromage=7`;
  await open(page, first);
  const page1 = await searchSummary(page);
  await saveHtml(dir, 'page-1', page);
  await saveJson(dir, 'page-1', page1);
  const next = page1.next as { href: string | null } | null;
  if (!next?.href) {
    console.log('no next-page link found on page 1');
    return;
  }
  await open(page, new URL(next.href, page.url()).toString());
  await saveHtml(dir, 'page-2', page);
  await saveJson(dir, 'page-2', await searchSummary(page));
}

async function job(page: Page, jobKey: string): Promise<void> {
  const dir = await stepDir('job');
  await open(page, `https://${DOMAIN}/viewjob?jk=${encodeURIComponent(jobKey)}`);
  await saveHtml(dir, 'job', page);
  await saveJson(dir, 'job', { jobKey, ...(await jobSummary(page)) });
}

/**
 * Opens the form behind Apply now and walks its steps, pressing only a button whose text is exactly Continue, and only when
 * the step has no empty required input. It stops at the first step with one, at a review or submit step, at a step that
 * does not change, and after MAX_FORM_STEPS. It never types.
 */
async function form(context: BrowserContext, page: Page, jobKey: string): Promise<void> {
  const dir = await stepDir('form');
  await open(page, `https://${DOMAIN}/viewjob?jk=${encodeURIComponent(jobKey)}`);
  await saveHtml(dir, 'job', page);
  await saveJson(dir, 'job', { jobKey, ...(await jobSummary(page)) });
  const applyNow = page.locator('button, a, [role="button"]').filter({ hasText: /apply now/i }).first();
  if ((await applyNow.count()) === 0) {
    console.log('no Apply now button on this job');
    return;
  }
  // A link that leaves Indeed is a company-site job however it is labelled; those are not walked.
  const href = await applyNow.getAttribute('href');
  if (href !== null) {
    let host = '';
    try {
      host = new URL(href, page.url()).host;
    } catch {
      host = 'invalid';
    }
    if (!(host === 'indeed.com' || host.endsWith('.indeed.com'))) {
      console.log(`Apply now leads to ${host}, outside Indeed: not walked`);
      return;
    }
  }
  // The form may open in a new tab; whichever it is becomes the form page.
  const popup = context.waitForEvent('page', { timeout: 8000 }).catch(() => null);
  await applyNow.click();
  const opened = await popup;
  const formPage = opened ?? page;
  if (opened) await opened.waitForLoadState('domcontentloaded').catch(() => undefined);
  await formPage.waitForTimeout(SETTLE_MS);
  let previous = '';
  for (let n = 1; n <= MAX_FORM_STEPS; n += 1) {
    await passCheck(formPage);
    const step = await formStepSummary(formPage);
    await saveHtml(dir, `step-${n}`, formPage);
    await saveJson(dir, `step-${n}`, { url: formPage.url(), newTab: opened !== null, ...step });
    console.log(`[step ${n}] ${step.path} | ${step.headings[0] ?? '(no heading)'} | ${step.inputs.length} inputs | buttons: ${step.buttons.join(' / ')}`);
    const key = stepKey(step);
    if (key === previous) {
      console.log('stopping: the step did not change after Continue');
      break;
    }
    previous = key;
    const requiredEmpty = step.inputs.filter((i) => i.required && i.empty && i.type !== 'hidden');
    if (requiredEmpty.length > 0) {
      console.log(`stopping: ${requiredEmpty.length} required input(s) are empty (${requiredEmpty.map((i) => i.type).join(', ')})`);
      break;
    }
    if (step.buttons.some((b) => /review|submit/i.test(b))) {
      console.log('stopping: a review or submit button is on this step');
      break;
    }
    const next = formPage.getByRole('button', { name: 'Continue', exact: true }).first();
    if ((await next.count()) === 0) {
      console.log('stopping: no Continue button');
      break;
    }
    await next.click();
    await formPage.waitForTimeout(SETTLE_MS);
  }
  if (opened) await opened.close();
}

/** Snapshots the newest tab whenever its address or main heading changes, while the owner applies by hand. */
async function record(context: BrowserContext, page: Page): Promise<void> {
  const dir = await stepDir('record');
  await open(page, `https://${DOMAIN}/`);
  let current = page;
  context.on('page', (opened) => {
    current = opened;
  });
  let stopped = false;
  let last = '';
  let n = 0;
  const poll = (async () => {
    while (!stopped) {
      try {
        if (!current.isClosed()) {
          const step = await formStepSummary(current);
          const key = `${current.url()}|${step.headings[0] ?? ''}`;
          if (key !== last) {
            last = key;
            n += 1;
            await saveHtml(dir, `snapshot-${n}`, current);
            await saveJson(dir, `snapshot-${n}`, { url: current.url(), at: new Date().toISOString(), ...step });
          }
        }
      } catch (err) {
        console.log(`[record] skipped a snapshot: ${errorText(err)}`);
      }
      await sleep(1000);
    }
  })();
  await waitForOwner('Apply to one job by hand in the window. Press Enter when you have finished.');
  stopped = true;
  await poll;
  console.log(`[record] ${n} snapshots`);
}

async function myjobs(page: Page): Promise<void> {
  const dir = await stepDir('myjobs');
  await open(page, 'https://myjobs.indeed.com/applied');
  await saveHtml(dir, 'applied', page);
  const statuses = await page.evaluate((words: string) => {
    const re = new RegExp(words, 'i');
    const texts = Array.from(document.querySelectorAll('*'))
      .filter((el) => el.children.length === 0 && re.test(el.textContent ?? ''))
      .map((el) => ({ tag: el.tagName.toLowerCase(), classes: el.getAttribute('class') ?? '', testId: el.getAttribute('data-testid'), text: (el.textContent ?? '').trim().slice(0, 80) }));
    return { title: document.title, statusTexts: texts.slice(0, 60), tabs: Array.from(document.querySelectorAll('[role="tab"], a[href*="myjobs"]')).map((el) => (el.textContent ?? '').trim()).filter((t) => t.length > 0 && t.length < 40).slice(0, 20) };
  }, STATUS_WORDS.source);
  await saveJson(dir, 'applied', { url: page.url(), ...statuses });
}

const [step, first, ...rest] = process.argv.slice(2);
if (!step || !['login', 'search', 'job', 'form', 'record', 'myjobs'].includes(step)) {
  console.error(`Usage: npm run spike:indeed -- <step> [args]\nSteps: ${STEPS.join(', ')}`);
  process.exit(2);
}
if ((step === 'job' || step === 'form') && !first) {
  console.error(`Usage: npm run spike:indeed -- ${step} <jobKey>`);
  process.exit(2);
}

await mkdir(STUDY_DIR, { recursive: true });
const { context, page } = await launchNaukri({ userDataDir: PROFILE_DIR, headless: false });
context.setDefaultTimeout(30000);
try {
  if (step === 'login') await login(context, page);
  else if (step === 'search') {
    // Without arguments, the first of the owner's Indeed keywords and places (which fall back to Naukri's).
    const keyword = first ?? config.indeed.filters.keywords[0];
    if (!keyword) throw new Error('give a keyword, or set INDEED_KEYWORDS or NAUKRI_KEYWORDS');
    await search(page, keyword, rest.join(' ') || config.indeed.filters.locations[0] || '');
  } else if (step === 'job') await job(page, first);
  else if (step === 'form') await form(context, page, first);
  else if (step === 'record') await record(context, page);
  else if (step === 'myjobs') await myjobs(page);
} catch (err) {
  console.error(`error: ${errorText(err)}`);
  process.exitCode = 1;
} finally {
  await context.close();
}
