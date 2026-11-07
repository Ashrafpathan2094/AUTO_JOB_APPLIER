import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import type { Page } from 'playwright';
import { redactContacts } from '../../core/contacts';
import { describeFailure } from '../../core/failure-text';
import type { Logger } from '../../core/logger';
import type { JobRef } from '../../core/types';
import { stripHtml } from '../indeed/apply-form';
import { readFormStep, type FormField } from '../indeed/form-read';
import { readApollo } from './apollo';
import { LIVE_REGIONS, SELECTORS, TEXT, WELLFOUND_URLS } from './selectors';

/** How long the popup gets to show after Learn more, and its job's record to arrive. */
const POPUP_WAIT_MS = 15000;
const RECORD_WAIT_MS = 8000;
const CLICK_TIMEOUT_MS = 10000;
/** How long the form's Apply gets to turn enabled once the form is filled. */
const SUBMIT_ENABLE_MS = 5000;
const POLL_MS = 250;
const OUTCOME_POLL_MS = 500;

const visiblePopup = (page: Page) => page.locator(SELECTORS.popup).filter({ visible: true }).first();

/** Whether a job's popup is showing. */
export async function isPopupOpen(page: Page): Promise<boolean> {
  return (await visiblePopup(page).count().catch(() => 0)) > 0;
}

/**
 * The place, among the page's Learn more buttons, of the one in the job's own row (seen 2026-11-07: the job's link and its
 * Learn more share the link's parent). -1 when the job has no card on the page, or its row holds another job's link too.
 */
async function learnMoreIndex(page: Page, jobId: string): Promise<number> {
  // Runs in the browser: no named functions here (tsx rewrites them with a helper the page lacks).
  return page
    .evaluate(
      (arg) => {
        const buttons = Array.from(document.querySelectorAll(arg.learnMore));
        const jobLinks = Array.from(document.querySelectorAll(`${arg.card} a[href]`))
          .map((a) => {
            let path = '';
            try {
              path = new URL(a.getAttribute('href') ?? '', location.origin).pathname;
            } catch {
              path = '';
            }
            return { a, path };
          })
          .filter((link) => /^\/jobs\/\d+-/.test(link.path));
        const mine = jobLinks.filter((link) => link.path.startsWith(`/jobs/${arg.id}-`)).map((link) => link.a);
        for (const link of mine) {
          let row: Element | null = link.parentElement;
          for (let depth = 0; row && depth < 4; depth += 1, row = row.parentElement) {
            const current: Element = row;
            const inRow = Array.from(current.querySelectorAll(arg.learnMore));
            if (inRow.length === 0) continue;
            const others = jobLinks.filter((other) => current.contains(other.a) && !mine.includes(other.a));
            if (inRow.length === 1 && others.length === 0) return buttons.indexOf(inRow[0]);
            break;
          }
        }
        return -1;
      },
      { learnMore: SELECTORS.learnMore, card: SELECTORS.startupCard, id: jobId },
    )
    .catch(() => -1);
}

/**
 * Opens the job's popup: its own Learn more on the jobs list, as a person would, else the list's address with the job named
 * (`/jobs?job_listing_slug=<id>-<slug>`, seen 2026-11-07), which opens the same popup. Says how it opened; undefined when no
 * popup showed. Presses nothing but Learn more.
 */
export async function openJobPopup(page: Page, job: JobRef, slug: string, waitMs = POPUP_WAIT_MS): Promise<'card' | 'address' | undefined> {
  await closePopup(page);
  let how: 'card' | 'address' = 'address';
  const index = await learnMoreIndex(page, job.id);
  if (index >= 0) {
    const button = page.locator(SELECTORS.learnMore).nth(index);
    const label = (await button.innerText({ timeout: 2000 }).catch(() => '')).replace(/\s+/g, ' ').trim();
    if (TEXT.learnMore.test(label)) {
      await button.scrollIntoViewIfNeeded({ timeout: CLICK_TIMEOUT_MS }).catch(() => {});
      await button.click({ timeout: CLICK_TIMEOUT_MS });
      how = 'card';
    }
  }
  if (how === 'address') await page.goto(WELLFOUND_URLS.jobPopup(job.id, slug), { waitUntil: 'domcontentloaded' });
  const shown = await visiblePopup(page)
    .waitFor({ state: 'visible', timeout: waitMs })
    .then(
      () => true,
      () => false,
    );
  if (!shown) return undefined;
  // The title shows with the slide-in; the form can draw a moment later.
  await page.locator(SELECTORS.popupTitle).filter({ visible: true }).first().waitFor({ state: 'visible', timeout: waitMs }).catch(() => {});
  await page.locator(SELECTORS.popupForm).filter({ visible: true }).first().waitFor({ state: 'visible', timeout: 3000 }).catch(() => {});
  return how;
}

/** What the popup's own data says about the job (seen 2026-11-07: the `JobListing:<id>` entry that arrives with the popup). */
export interface JobRecord {
  title?: string;
  /** The description as Wellfound writes it (markdown), and its rendered markup. */
  description?: string;
  descriptionHtml?: string;
  yearsExperienceMin?: number;
  /** `currentUserApplied`, and `currentUserHeldApplication`: an application in its five-minute Undo window. */
  applied: boolean;
  held: boolean;
  /** A job applied to on another site (`offsiteListingUrl`). */
  offsiteUrl?: string;
  /** Wellfound asks for its own AI assessment first (`aiAssessmentRequired`). */
  aiAssessmentRequired: boolean;
  /**
   * The posting is closed (`live: false`, seen 2026-11-07: its popup then shows neither the description nor a form, only Share
   * and Save). A job still listed can be closed already.
   */
  closed: boolean;
}

const text = (value: unknown): string | undefined => (typeof value === 'string' && value.trim() !== '' ? value : undefined);

/** The job's record from the page's data, waiting a little for it to arrive. Undefined when it never does. */
export async function readJobRecord(page: Page, jobId: string, waitMs = RECORD_WAIT_MS): Promise<JobRecord | undefined> {
  const deadline = Date.now() + waitMs;
  for (;;) {
    const entry = (await readApollo(page))[`JobListing:${jobId}`];
    const arrived = entry !== undefined && (text(entry.descriptionHtml) !== undefined || text(entry.description) !== undefined);
    if (arrived || Date.now() >= deadline || page.isClosed()) {
      if (entry === undefined) return undefined;
      const years = entry.yearsExperienceMin;
      return {
        title: text(entry.title),
        description: text(entry.description),
        descriptionHtml: text(entry.descriptionHtml),
        yearsExperienceMin: typeof years === 'number' && Number.isFinite(years) ? years : undefined,
        applied: entry.currentUserApplied === true,
        held: entry.currentUserHeldApplication === true,
        offsiteUrl: text(entry.offsiteListingUrl),
        aiAssessmentRequired: entry.aiAssessmentRequired === true,
        closed: entry.live === false,
      };
    }
    await page.waitForTimeout(POLL_MS);
  }
}

export interface PopupRead {
  /** The form's fields, inside the popup's form only. */
  fields: FormField[];
  /** A reCAPTCHA "I'm not a robot" box or a Turnstile box is showing: a check, never ticked. */
  box: boolean;
  /** The job's title, the popup's h1. */
  title: string;
  alerts: string[];
  /** Whether the form's own Apply shows. */
  hasSubmit: boolean;
}

/** The popup's form, its title and alerts, and whether a check's box is showing. */
export async function readPopup(page: Page): Promise<PopupRead> {
  const step = await readFormStep(page, { root: SELECTORS.popupForm });
  const box = (await page.locator(`${SELECTORS.recaptchaBox}, ${SELECTORS.turnstile}`).filter({ visible: true }).count().catch(() => 0)) > 0;
  const title = (await page.locator(SELECTORS.popupTitle).filter({ visible: true }).first().innerText({ timeout: 2000 }).catch(() => '')).replace(/\s+/g, ' ').trim();
  const hasSubmit = (await page.locator(SELECTORS.popupSubmit).filter({ visible: true }).count().catch(() => 0)) > 0;
  return { fields: step.fields, box, title, alerts: step.alerts, hasSubmit };
}

/** Closes the popup with Escape, else its close button (seen 2026-11-07: either closes it and leaves the list as it was). */
export async function closePopup(page: Page): Promise<void> {
  if (!(await isPopupOpen(page))) return;
  await page.keyboard.press('Escape').catch(() => {});
  const gone = () =>
    visiblePopup(page)
      .waitFor({ state: 'hidden', timeout: 4000 })
      .then(
        () => true,
        () => false,
      );
  if (await gone()) return;
  const close = page.locator(SELECTORS.popupClose).filter({ visible: true }).first();
  if ((await close.count().catch(() => 0)) > 0) await close.click({ timeout: CLICK_TIMEOUT_MS }).catch(() => {});
  await gone();
}

/**
 * Presses the form's own Apply (its submit button, reading "Apply") once it is enabled. Never one of the popup's other Apply
 * buttons. False when it does not show, reads otherwise, or stays disabled.
 */
export async function pressSubmit(page: Page): Promise<boolean> {
  const button = page.locator(SELECTORS.popupSubmit).filter({ visible: true }).first();
  if (!(await button.isVisible().catch(() => false))) return false;
  const label = (await button.innerText({ timeout: 2000 }).catch(() => '')).replace(/\s+/g, ' ').trim();
  if (!TEXT.submit.test(label)) return false;
  const deadline = Date.now() + SUBMIT_ENABLE_MS;
  while (!(await button.isEnabled({ timeout: 1000 }).catch(() => false))) {
    if (Date.now() >= deadline) return false;
    await page.waitForTimeout(POLL_MS);
  }
  await button.click({ timeout: CLICK_TIMEOUT_MS });
  return true;
}

export type SendOutcome = { outcome: 'sent' } | { outcome: 'refused'; refusal: string } | { outcome: 'timeout' };

/**
 * After the form's Apply, only reads (spec section 6). `sent`: the job's record now holds the application
 * (`currentUserHeldApplication`, the five-minute Undo window, or `currentUserApplied`), an Undo button shows (seen 2026-11-07
 * on the job's own page), or a status message confirms it. `refused`: only an alert in the form that is new since Apply, reads
 * as a refusal, and shows with the form's Apply still there; any other alert ("Sending...") is watched past. Anything else
 * when `ms` runs out, a closed page included, is `timeout`.
 */
export async function awaitSubmitOutcome(page: Page, jobId: string, ms: number, alertsBefore: readonly string[]): Promise<SendOutcome> {
  const deadline = Date.now() + ms;
  for (;;) {
    if (page.isClosed()) return { outcome: 'timeout' };
    const entry = (await readApollo(page))[`JobListing:${jobId}`];
    if (entry?.currentUserHeldApplication === true || entry?.currentUserApplied === true) return { outcome: 'sent' };
    if ((await page.locator(SELECTORS.undoButton).filter({ visible: true }).count().catch(() => 0)) > 0) return { outcome: 'sent' };
    const status = await page.locator(LIVE_REGIONS).filter({ visible: true }).allInnerTexts().catch(() => [] as string[]);
    if (status.some((line) => TEXT.sent.test(line))) return { outcome: 'sent' };
    if (await isPopupOpen(page)) {
      const fresh = (await readPopup(page).catch(() => undefined))?.alerts.find((alert) => !alertsBefore.includes(alert) && TEXT.refusal.test(alert));
      const submitStillThere = (await page.locator(SELECTORS.popupSubmit).filter({ visible: true }).count().catch(() => 0)) > 0;
      if (fresh !== undefined && submitStillThere) return { outcome: 'refused', refusal: fresh };
    }
    if (Date.now() >= deadline) return { outcome: 'timeout' };
    await page.waitForTimeout(OUTCOME_POLL_MS).catch(() => {});
  }
}

/** Anything outside letters, digits, underscore, and hyphen becomes an underscore, so a job id cannot add a path segment. */
const safeFilePart = (value: string): string => value.replace(/[^A-Za-z0-9_-]/g, '_');

/**
 * Saves the page (scripts, hidden inputs, and tokens stripped; contact details masked) to `<captureDir>/<job>-<tag>.html`, so
 * a popup the tool could not place can be studied. Never throws.
 */
export async function capturePopup(page: Page, captureDir: string, jobId: string, tag: string, log?: Logger): Promise<void> {
  try {
    const html = await page.evaluate(() => document.body?.outerHTML ?? '').catch(() => '');
    await mkdir(captureDir, { recursive: true });
    const file = join(captureDir, `${safeFilePart(jobId)}-${safeFilePart(tag)}.html`);
    await writeFile(file, redactContacts(stripHtml(html)), 'utf8');
    log?.info(`wellfound: saved the ${tag} of job ${jobId} to ${file} for inspection`);
  } catch (err) {
    log?.debug(`wellfound: could not save the ${tag} (${describeFailure(err)})`);
  }
}
