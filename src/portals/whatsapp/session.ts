import { join } from 'node:path';
import type { Page } from 'playwright';
import { withNameHelper } from '../../core/page-callback';
import { pause, SMALL_PAUSE, sleep as realSleep, waitUnlessStopped } from '../../runner/delays';
import { launchNaukri } from '../naukri/session';
import { WHATSAPP_SELECTORS, WHATSAPP_URLS } from './selectors';

/** The same browser as the other sites', opened the same way (visible, as installed Chrome); the saved profile folder tells them apart. */
export const launchWhatsApp = launchNaukri;

/** Where WhatsApp Web's saved login lives. The link lasts across launches, as a site's login does. */
export const WHATSAPP_PROFILE_DIR = (dataDir: string): string => join(dataDir, 'whatsapp', 'browser-profile');

/** What the owner is told to do when WhatsApp Web shows its linking code. */
export const LINK_MESSAGE =
  'On your phone open WhatsApp > Linked devices > Link a device, and scan the code in the browser window.';

/** How long the page gets to show either the chat list or the linking code before it is taken as not linked. */
const LOAD_WAIT_MS = 60_000;
/** How long the dialog that follows a first link gets to go. */
const FIRST_LINK_WAIT_MS = 60_000;
const POLL_MS = 2000;

export interface LinkState {
  /** One of the marks of a linked, loaded page shows and no linking code does. */
  linked: boolean;
  /** The linking code is on the page (it is never read, only noticed). */
  linkCode: boolean;
  /** A dialog is open. */
  dialog: boolean;
  /** The bar over the chat list has buttons and none is disabled. */
  barEnabled: boolean;
}

/** In-page reader of the marks of facts section 1. The callback holds no named inner functions. */
export async function readLinkState(page: Page): Promise<LinkState> {
  return page
    .evaluate(
      withNameHelper((arg: { marks: string[]; code: string; bar: string; dialog: string }) => {
        const linkCode = document.querySelector(arg.code) !== null;
        const marked = arg.marks.some((mark) => document.querySelector(mark) !== null);
        const buttons = Array.from(document.querySelectorAll(arg.bar));
        const barEnabled =
          buttons.length > 0 && buttons.every((button) => !(button as HTMLButtonElement).disabled && button.getAttribute('aria-disabled') !== 'true');
        return { linked: marked && !linkCode, linkCode, dialog: document.querySelector(arg.dialog) !== null, barEnabled };
      }),
      {
        marks: WHATSAPP_SELECTORS.linkedMarks,
        code: WHATSAPP_SELECTORS.linkCode,
        bar: WHATSAPP_SELECTORS.sideBarButtons,
        dialog: WHATSAPP_SELECTORS.dialog,
      },
    )
    .catch(() => ({ linked: false, linkCode: false, dialog: false, barEnabled: false }));
}

/** True when the page shows the chat list and no linking code. */
export async function isLinked(page: Page): Promise<boolean> {
  return (await readLinkState(page)).linked;
}

export interface WaitUntilLinkedOptions {
  /** How long to wait for the owner to link, counted from the start; zero only looks. */
  timeoutMs: number;
  shouldStop?: () => boolean;
  /** Called once, with a line that says what to do on the phone, when the page shows it is not linked. */
  onWaiting?: (message: string) => void;
  /** True when this is not the first page load of the browser: a short pause comes before it. */
  pauseBeforeLoad?: boolean;
  sleep?: (ms: number) => Promise<void>;
}

/**
 * Opens WhatsApp Web and waits until it is linked: true when it is, false when the owner did not link in time or a stop came.
 * The page is first given up to a minute to show either the chat list or the linking code. When it is the code, `onWaiting` is
 * told once and the page is looked at every two seconds. A first link shows a dialog for a while with the bar's buttons
 * disabled; the wait goes on until it is gone (or a minute has passed). The linking code is never read.
 */
export async function waitUntilLinked(page: Page, options: WaitUntilLinkedOptions): Promise<boolean> {
  const sleepFn = options.sleep ?? realSleep;
  const shouldStop = options.shouldStop ?? (() => false);
  if (options.pauseBeforeLoad === true) await pause(SMALL_PAUSE, sleepFn);
  await page.goto(WHATSAPP_URLS.home, { waitUntil: 'domcontentloaded', timeout: 60_000 });
  const started = Date.now();
  let told = false;
  for (;;) {
    const state = await readLinkState(page);
    if (state.linked) {
      await waitForFirstLinkDialog(page, sleepFn, shouldStop);
      return true;
    }
    if (shouldStop()) return false;
    const elapsed = Date.now() - started;
    const settled = state.linkCode || elapsed >= LOAD_WAIT_MS;
    if (settled && elapsed >= options.timeoutMs) return false;
    if (settled && !told && options.timeoutMs > 0) {
      told = true;
      options.onWaiting?.(LINK_MESSAGE);
    }
    await waitUnlessStopped(POLL_MS, shouldStop, sleepFn);
  }
}

/** After a link the page shows a dialog for a while: waits until it is gone or the bar's buttons are enabled, up to a minute. */
async function waitForFirstLinkDialog(page: Page, sleepFn: (ms: number) => Promise<void>, shouldStop: () => boolean): Promise<void> {
  const started = Date.now();
  while (Date.now() - started < FIRST_LINK_WAIT_MS && !shouldStop()) {
    const state = await readLinkState(page);
    if (state.barEnabled || !state.dialog) return;
    await waitUnlessStopped(1000, shouldStop, sleepFn);
  }
}
