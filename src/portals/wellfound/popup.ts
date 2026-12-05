import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import type { Page } from 'playwright';
import { safeFilePart, stripHtml } from '../../core/captures';
import { redactContacts } from '../../core/contacts';
import { describeFailure } from '../../core/failure-text';
import type { Logger } from '../../core/logger';
import type { JobRef } from '../../core/types';
import { pause, SMALL_PAUSE } from '../../runner/delays';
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

/** The job a popup is open for, by the id its address names (`job_listing_slug=<id>-<slug>`, seen 2026-11-07). */
export function popupJobId(page: Page): string | undefined {
  try {
    const slug = new URL(page.url()).searchParams.get('job_listing_slug') ?? '';
    return /^(\d+)-/.exec(slug)?.[1];
  } catch {
    return undefined;
  }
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

/**
 * Whether the page has turned a box off. A group of choices is disabled when every one of its options is: the group is found
 * by its fieldset (or first input), and Playwright reads a fieldset as disabled only through aria-disabled, so its inputs are
 * asked instead. A box that is gone counts as not disabled, and filling it then fails as it always did.
 */
async function isFieldDisabled(page: Page, field: FormField): Promise<boolean> {
  const disabled = (selector: string) => page.locator(selector).first().isDisabled({ timeout: 2000 }).catch(() => false);
  if ((field.kind === 'radio' || field.kind === 'checkbox') && field.options !== undefined && field.options.length > 0) {
    for (const option of field.options) if (!(await disabled(option.selector))) return false;
    return true;
  }
  return disabled(field.selector);
}

/**
 * The boxes among `fields` that the page has disabled, as Wellfound does to every box of a form it turns off (TEXT.updateProfile).
 * Only each box's state is read, never its value.
 */
export async function disabledFields(page: Page, fields: readonly FormField[]): Promise<FormField[]> {
  const found: FormField[] = [];
  for (const field of fields) if (await isFieldDisabled(page, field)) found.push(field);
  return found;
}

/** Whether the popup shows a link reading "update your profile" (TEXT.updateProfile), the notice beside a form Wellfound turned off. */
export async function showsProfileNotice(page: Page): Promise<boolean> {
  const links = page.locator(`${SELECTORS.popup} a, ${SELECTORS.popup} [role="link"]`).filter({ hasText: TEXT.updateProfile, visible: true });
  return (await links.count().catch(() => 0)) > 0;
}

/**
 * Closes the popup: the focus taken out of its form first (a key pressed in a box can stay in the box), then Escape, then its
 * close button (seen 2026-11-07: either closes it and leaves the list as it was), and as a last resort the jobs list loaded
 * again, which the search then scrolls back through. True when it closed without that reload.
 */
export async function closePopup(page: Page, log?: Logger): Promise<boolean> {
  if (!(await isPopupOpen(page))) return true;
  const gone = () =>
    visiblePopup(page)
      .waitFor({ state: 'hidden', timeout: 4000 })
      .then(
        () => true,
        () => false,
      );
  await page.evaluate('document.activeElement && document.activeElement.blur && document.activeElement.blur()').catch(() => {});
  await pause(SMALL_PAUSE);
  await page.keyboard.press('Escape').catch(() => {});
  if (await gone()) return true;
  const close = page.locator(SELECTORS.popupClose).filter({ visible: true }).first();
  if ((await close.count().catch(() => 0)) > 0) {
    await pause(SMALL_PAUSE);
    await close.click({ timeout: CLICK_TIMEOUT_MS }).catch(() => {});
  }
  if (await gone()) return true;
  log?.warn('wellfound: the popup would not close, so the jobs list is loaded again');
  await page.goto(WELLFOUND_URLS.jobs, { waitUntil: 'domcontentloaded' }).catch(() => {});
  await gone();
  return false;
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

/** What the page shows before Apply: Undo buttons, status messages, and the form's alerts already there, so only new ones count. */
export interface OutcomeBefore {
  undo: number;
  status: string[];
  alerts: string[];
}

const liveTexts = (page: Page) =>
  page
    .locator(LIVE_REGIONS)
    .filter({ visible: true })
    .allInnerTexts()
    .then((texts) => texts.map((text) => text.replace(/\s+/g, ' ').trim()).filter((text) => text !== ''))
    .catch(() => [] as string[]);

/** Reads what the page shows just before Apply (see OutcomeBefore). */
export async function outcomeBefore(page: Page): Promise<OutcomeBefore> {
  return {
    undo: await page.locator(SELECTORS.undoButton).filter({ visible: true }).count().catch(() => 0),
    status: await liveTexts(page),
    alerts: (await readPopup(page).catch(() => undefined))?.alerts ?? [],
  };
}

/**
 * After the form's Apply, only reads (spec section 6), and only what is new since `before`, so another job's Undo or an old
 * message never reads as this job. `sent`: this job's record now holds the application (`currentUserHeldApplication`, the
 * five-minute Undo window, or `currentUserApplied`), one more Undo button shows than before (seen 2026-11-07 on the job's own
 * page), or a new status message confirms it. `refused`: a new alert, in the form or anywhere on the page, that reads as a
 * refusal while the form's Apply is still there; any other alert ("Sending...") is watched past. Anything else when `ms` runs
 * out, a closed page included, is `timeout`.
 */
export async function awaitSubmitOutcome(page: Page, jobId: string, ms: number, before: OutcomeBefore): Promise<SendOutcome> {
  const deadline = Date.now() + ms;
  for (;;) {
    if (page.isClosed()) return { outcome: 'timeout' };
    const entry = (await readApollo(page))[`JobListing:${jobId}`];
    if (entry?.currentUserHeldApplication === true || entry?.currentUserApplied === true) return { outcome: 'sent' };
    if ((await page.locator(SELECTORS.undoButton).filter({ visible: true }).count().catch(() => 0)) > before.undo) return { outcome: 'sent' };
    const freshStatus = (await liveTexts(page)).filter((text) => !before.status.includes(text));
    if (freshStatus.some((text) => TEXT.sent.test(text))) return { outcome: 'sent' };
    const submitStillThere = (await page.locator(SELECTORS.popupSubmit).filter({ visible: true }).count().catch(() => 0)) > 0;
    if (submitStillThere) {
      const formAlerts = ((await readPopup(page).catch(() => undefined))?.alerts ?? []).filter((alert) => !before.alerts.includes(alert));
      const refusal = [...formAlerts, ...freshStatus].find((text) => TEXT.refusal.test(text) && !TEXT.sent.test(text));
      if (refusal !== undefined) return { outcome: 'refused', refusal };
    }
    if (Date.now() >= deadline) return { outcome: 'timeout' };
    await page.waitForTimeout(OUTCOME_POLL_MS).catch(() => {});
  }
}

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
