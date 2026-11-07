import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import type { Page } from 'playwright';
import { redactContacts } from '../../core/contacts';
import { describeFailure } from '../../core/failure-text';
import type { Logger } from '../../core/logger';
import { stripHtml } from '../indeed/apply-form';
import { readFormStep, type FormField } from '../indeed/form-read';
import { mainApplyControl } from './job-page';
import { LIVE_REGIONS, SELECTORS, TEXT, WELLFOUND_HOST } from './selectors';

/** How long Apply gets to open the panel, and a click its control. */
const PANEL_WAIT_MS = 10000;
const CLICK_TIMEOUT_MS = 10000;
/** How long Send gets to turn enabled once the panel is filled. */
const SEND_ENABLE_MS = 5000;
const POLL_MS = 250;
const OUTCOME_POLL_MS = 500;

const visibleDialog = (page: Page) => page.locator(SELECTORS.dialog).filter({ visible: true }).first();

/** Presses the job's own Apply (never a control that reads Send or Submit) and waits for the panel. False when it did not open. */
export async function openPanel(page: Page): Promise<boolean> {
  const target = await mainApplyControl(page);
  if (target === undefined) return false;
  const onSite = target.kind === 'button' || (target.kind === 'link' && (target.host === WELLFOUND_HOST || (target.host ?? '').endsWith(`.${WELLFOUND_HOST}`)));
  if (!onSite) return false;
  const control = page.locator('button, a').nth(target.index);
  const text = (await control.innerText({ timeout: CLICK_TIMEOUT_MS }).catch(() => '')).replace(/\s+/g, ' ').trim();
  if (TEXT.forbidden.test(text) || !TEXT.apply.test(text)) return false;
  await control.click({ timeout: CLICK_TIMEOUT_MS });
  const shown = await visibleDialog(page)
    .waitFor({ state: 'visible', timeout: PANEL_WAIT_MS })
    .then(
      () => true,
      () => false,
    );
  if (!shown) return false;
  // The panel shows at once and draws its content (the form, with Send application) a moment later (seen 2026-11-07).
  await page
    .locator(`${SELECTORS.dialog} ${SELECTORS.sendButton}, ${SELECTORS.dialog} form`)
    .filter({ visible: true })
    .first()
    .waitFor({ state: 'visible', timeout: PANEL_WAIT_MS })
    .catch(() => {});
  return true;
}

export interface PanelRead {
  fields: FormField[];
  /** A reCAPTCHA "I'm not a robot" box or a Turnstile box is showing: a check, never ticked. */
  box: boolean;
  heading: string;
  headings: string[];
  alerts: string[];
}

/** The panel's fields (inside the panel only), its headings and alerts, and whether a check's box is showing. */
export async function readPanel(page: Page): Promise<PanelRead> {
  const step = await readFormStep(page, { root: SELECTORS.dialog });
  const box = (await page.locator(`${SELECTORS.recaptchaBox}, ${SELECTORS.turnstile}`).filter({ visible: true }).count().catch(() => 0)) > 0;
  // The panel's own headings run to h6 (the job's title is an h4), past the three levels the form reader reads.
  const headings = (await visibleDialog(page).locator(SELECTORS.panelHeadings).allInnerTexts().catch(() => [] as string[]))
    .map((text) => text.replace(/\s+/g, ' ').trim())
    .filter((text) => text !== '');
  const named = headings.filter((text) => !/^(apply to|your application)$/i.test(text));
  return { fields: step.fields, box, heading: named[0] ?? headings[0] ?? '', headings, alerts: step.alerts };
}

/** Closes the panel with its Cancel, else Escape. Never presses a control that reads Send or Submit. */
export async function closePanel(page: Page): Promise<void> {
  const dialog = visibleDialog(page);
  if ((await dialog.count().catch(() => 0)) === 0) return;
  const cancel = dialog.getByRole('button', { name: TEXT.cancel }).filter({ visible: true }).first();
  const cancelText = (await cancel.innerText({ timeout: 1000 }).catch(() => '')).trim();
  if (cancelText !== '' && !TEXT.forbidden.test(cancelText)) await cancel.click({ timeout: CLICK_TIMEOUT_MS }).catch(() => {});
  else await page.keyboard.press('Escape').catch(() => {});
  if (!(await dialog.waitFor({ state: 'hidden', timeout: 5000 }).then(() => true, () => false))) await page.keyboard.press('Escape').catch(() => {});
}

/** Presses Send application once it is enabled. False when it does not show, or stays disabled. */
export async function pressSend(page: Page): Promise<boolean> {
  const byTestId = page.locator(SELECTORS.sendButton).filter({ visible: true }).first();
  const byName = visibleDialog(page).getByRole('button', { name: TEXT.send }).filter({ visible: true }).first();
  const button = (await byTestId.count().catch(() => 0)) > 0 ? byTestId : byName;
  if (!(await button.isVisible().catch(() => false))) return false;
  const deadline = Date.now() + SEND_ENABLE_MS;
  while (!(await button.isEnabled({ timeout: 1000 }).catch(() => false))) {
    if (Date.now() >= deadline) return false;
    await page.waitForTimeout(POLL_MS);
  }
  await button.click({ timeout: CLICK_TIMEOUT_MS });
  return true;
}

export type SendOutcome = { outcome: 'sent' } | { outcome: 'refused'; refusal: string } | { outcome: 'timeout' };

/**
 * After Send, only reads (spec section 6). `sent`: the panel gone with the job's Undo showing (seen 2026-11-07), the job's own
 * control reading Applied, or a confirmation in a status message. `refused`: only an alert in the panel that is new since Send,
 * reads as a refusal (TEXT.refusal), and shows with Send still in the panel; any other alert ("Sending...") is watched past,
 * since the application may be going in. Anything else when `ms` runs out, the page closed included, is `timeout`.
 */
export async function awaitSendOutcome(page: Page, ms: number, alertsBefore: readonly string[]): Promise<SendOutcome> {
  const deadline = Date.now() + ms;
  for (;;) {
    if (page.isClosed()) return { outcome: 'timeout' };
    const open = (await page.locator(SELECTORS.dialog).filter({ visible: true }).count().catch(() => 0)) > 0;
    if (!open) {
      // Wellfound's own word: the job's Apply has become a five-minute Undo (seen 2026-11-07). Read, never pressed.
      if ((await page.locator(SELECTORS.undoButton).filter({ visible: true }).count().catch(() => 0)) > 0) return { outcome: 'sent' };
      if ((await mainApplyControl(page))?.kind === 'applied') return { outcome: 'sent' };
      const status = await page.locator(LIVE_REGIONS).filter({ visible: true }).allInnerTexts().catch(() => [] as string[]);
      if (status.some((text) => TEXT.sent.test(text))) return { outcome: 'sent' };
    } else {
      const fresh = (await readPanel(page).catch(() => undefined))?.alerts.find((alert) => !alertsBefore.includes(alert) && TEXT.refusal.test(alert));
      const sendStillThere = (await page.locator(`${SELECTORS.dialog} ${SELECTORS.sendButton}`).filter({ visible: true }).count().catch(() => 0)) > 0;
      if (fresh !== undefined && sendStillThere) return { outcome: 'refused', refusal: fresh };
    }
    if (Date.now() >= deadline) return { outcome: 'timeout' };
    await page.waitForTimeout(OUTCOME_POLL_MS).catch(() => {});
  }
}

/** Anything outside letters, digits, underscore, and hyphen becomes an underscore, so a job id cannot add a path segment. */
const safeFilePart = (value: string): string => value.replace(/[^A-Za-z0-9_-]/g, '_');

/**
 * Saves the page (scripts, hidden inputs, and tokens stripped; contact details masked) to `<captureDir>/<job>-<tag>.html`, so
 * a panel the tool could not place can be studied. Never throws.
 */
export async function capturePanel(page: Page, captureDir: string, jobId: string, tag: string, log?: Logger): Promise<void> {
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
