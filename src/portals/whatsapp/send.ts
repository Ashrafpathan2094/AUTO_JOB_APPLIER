import type { Locator, Page } from 'playwright';
import { describeFailure } from '../../core/failure-text';
import type { Logger } from '../../core/logger';
import { withNameHelper } from '../../core/page-callback';
import { plainTyped } from '../../core/typed-text';
import { pause, SMALL_PAUSE, sleep as realSleep, TYPING_PACE, typingDelayMs as realTypingDelayMs } from '../../runner/delays';
import type { WhatsAppMessage, WhatsAppSendResult } from '../../whatsapp/transport';
import { WHATSAPP_SELECTORS as sel, WHATSAPP_STATUS_ICONS, WHATSAPP_TEXT as words, WHATSAPP_URLS } from './selectors';

/** How long each wait gets, in milliseconds. */
export interface SendTimeouts {
  /** The chat's message box (or a dialog, or the linking code) after the page load. */
  open: number;
  /** The new message of the owner's, after the Send press. */
  verify: number;
  /** The attach menu after the Attach press. */
  menu: number;
  /** The preview's caption box after the file is chosen. */
  preview: number;
  /** The send control after the text is typed. */
  sendReady: number;
}

export const SEND_TIMEOUTS: SendTimeouts = { open: 60_000, verify: 30_000, menu: 8_000, preview: 20_000, sendReady: 6_000 };

export interface SendOptions {
  /** The step pause: waited before every press of a button. */
  pace: () => Promise<void>;
  log: Logger;
  shouldStop?: () => boolean;
  sleep?: (ms: number) => Promise<void>;
  typingDelayMs?: () => number;
  timeouts?: Partial<SendTimeouts>;
}

export interface ChatDialog {
  /** The dialog's lines of text, the first few. */
  lines: string[];
  /** The text (or label) of each button in it. */
  buttons: string[];
}

export interface ChatState {
  /** The chat's message box is in the footer. */
  box: boolean;
  /** The document preview's caption box is there. */
  caption: boolean;
  /** An attach menu is open. */
  menu: boolean;
  /** The linking code shows: WhatsApp is not linked. */
  linkCode: boolean;
  dialogs: ChatDialog[];
}

/** In-page reader: what is on the page over or in a chat. Reads controls only, never a message. */
export async function readChatState(page: Page): Promise<ChatState> {
  return page
    .evaluate(
      withNameHelper((arg: { box: string; caption: string; menu: string; code: string; dialog: string; buttons: string }) => {
        const dialogs = Array.from(document.querySelectorAll(arg.dialog)).map((node) => ({
          lines: ((node as HTMLElement).innerText || '')
            .split('\n')
            .map((line) => line.trim())
            .filter((line) => line !== '')
            .slice(0, 4),
          buttons: Array.from(node.querySelectorAll(arg.buttons)).map((button) =>
            (((button as HTMLElement).innerText || '').trim() || button.getAttribute('aria-label') || '').slice(0, 40),
          ),
        }));
        return {
          box: document.querySelector(arg.box) !== null,
          caption: document.querySelector(arg.caption) !== null,
          menu: document.querySelector(arg.menu) !== null,
          linkCode: document.querySelector(arg.code) !== null,
          dialogs,
        };
      }),
      {
        box: sel.box,
        caption: sel.caption,
        menu: sel.menu,
        code: sel.linkCode,
        dialog: sel.dialog,
        buttons: sel.dialogButtons,
      },
    )
    .catch(() => ({ box: false, caption: false, menu: false, linkCode: false, dialogs: [] }));
}

export type MessageStatus = 'pending' | 'sent' | 'delivered' | 'read';

export interface OwnMessages {
  /**
   * How many rows of the open chat are the owner's own messages. WhatsApp keeps only the newest few messages in the page, so
   * this does not rise with every message sent: a new message is told by its id (`ids`), and by the count only when no id is read.
   */
  count: number;
  /** The ids of the owner's messages that are in the page, oldest first: compared, never logged. */
  ids: string[];
  /** The id the page gives the last of them (or null): compared, never logged. */
  lastId: string | null;
  /** The last one's status: null when no status mark was found (not yet gone). */
  lastStatus: MessageStatus | null;
}

/**
 * In-page reader: the owner's own messages in the open chat. A row is one when it holds a message container and either the
 * `You:` mark or an id starting `true_`. The status is the first aria-label reading as a status word, else the status icon.
 */
export async function readOwnMessages(page: Page): Promise<OwnMessages> {
  return page
    .evaluate(
      withNameHelper(
        (arg: {
          rows: string;
          container: string;
          mark: string;
          ownId: string;
          messageId: string;
          icons: Record<string, string>;
          status: { source: string; flags: string };
        }) => {
          const status = new RegExp(arg.status.source, arg.status.flags);
          const own = Array.from(document.querySelectorAll(arg.rows)).filter(
            (row) => row.querySelector(arg.container) !== null && (row.querySelector(arg.mark) !== null || row.querySelector(arg.ownId) !== null),
          );
          // A message's own id: the `conv-msg-<id>` test id its row carries (seen 2026-12-06), else a `data-id`.
          const idOf = (row: Element): string | null => {
            const named = row.matches(arg.messageId) ? row : row.querySelector(arg.messageId);
            if (named !== null) return named.getAttribute('data-testid');
            const holder = row.matches('[data-id]') ? row : row.querySelector('[data-id]');
            return holder === null ? null : holder.getAttribute('data-id');
          };
          const ids = own.map(idOf).filter((id): id is string => id !== null && id !== '');
          const last = own.length > 0 ? own[own.length - 1] : null;
          if (last === null) return { count: 0, ids, lastId: null, lastStatus: null };
          let lastStatus: string | null = null;
          for (const labelled of Array.from(last.querySelectorAll('[aria-label]'))) {
            const label = (labelled.getAttribute('aria-label') || '').trim().toLowerCase();
            if (status.test(label)) {
              lastStatus = label === 'played' ? 'read' : label;
              break;
            }
          }
          if (lastStatus === null) {
            for (const icon of Array.from(last.querySelectorAll('[data-icon]'))) {
              const found = arg.icons[icon.getAttribute('data-icon') || ''];
              if (found !== undefined) {
                lastStatus = found;
                break;
              }
            }
          }
          return { count: own.length, ids, lastId: idOf(last), lastStatus };
        },
      ),
      {
        rows: sel.messageRow,
        container: sel.messageContainer,
        mark: sel.ownMark,
        ownId: sel.ownId,
        messageId: sel.messageId,
        icons: WHATSAPP_STATUS_ICONS as Record<string, string>,
        status: { source: words.statusWords.source, flags: words.statusWords.flags },
      },
    )
    .then((read) => read as OwnMessages)
    .catch(() => ({ count: 0, ids: [], lastId: null, lastStatus: null }));
}

/** In-page reader: the text of a box (null when it is not there). A Lexical box that is empty holds one line break. */
export async function readBoxText(page: Page, selector: string): Promise<string | null> {
  return page
    .evaluate(
      withNameHelper((arg: { selector: string }) => {
        const node = document.querySelector(arg.selector);
        return node === null ? null : (node as HTMLElement).innerText || node.textContent || '';
      }),
      { selector },
    )
    .catch(() => null);
}

const withoutSpace = (text: string): string => text.replace(/\s+/g, '');

/** Digit runs taken out of a line, so a number in a dialog's text never reaches a result or a log. */
export function maskDigits(text: string): string {
  return text.replace(/\+?\d[\d\s().-]*/g, '[number]');
}

const safeLine = (err: unknown): string => maskDigits(describeFailure(err));

const STOPPED = 'stopped before sending';
const failed = (error: string): WhatsAppSendResult => ({ kind: 'failed', error });

/**
 * Sends one message through the open WhatsApp Web page and says what came of it. Never throws: a problem before a Send press
 * is `failed` (nothing was sent), one after it is `unknown` (it may have gone). Nothing here presses a Send control twice for
 * one message, and the number and the text are never logged (only that a number is meant, and the text's length).
 *
 * With a resume asked for, the message goes as ONE message, the file with the text as its caption, or not at all: the text says
 * the resume is attached, so it never goes alone. When the file's way fails before the Send press (the menu, the chooser, the
 * preview, the caption), the preview is discarded and the result is `failed`, saying at which step. A text typed into a box
 * and not sent is taken out again.
 */
export async function sendMessage(page: Page, message: WhatsAppMessage, options: SendOptions): Promise<WhatsAppSendResult> {
  const state = { pressed: false, typed: false };
  let result: WhatsAppSendResult;
  try {
    result = await run(page, message, options, state);
  } catch (err) {
    options.log.warn(`whatsapp: sending ended on an error (${safeLine(err)})`);
    result = state.pressed
      ? { kind: 'unknown', error: `A send was pressed and then something failed: ${safeLine(err)}` }
      : failed(safeLine(err));
  }
  if (!state.pressed && result.kind === 'failed' && state.typed) await emptyBoxQuietly(page);
  return result;
}

/** Best effort, never throwing: empties the chat's message box when it holds text we typed and did not send. */
async function emptyBoxQuietly(page: Page): Promise<void> {
  try {
    if (((await readBoxText(page, sel.box)) ?? '').trim() === '') return;
    await page.locator(sel.box).first().click({ timeout: 5_000 });
    await page.keyboard.press('Control+A');
    await page.keyboard.press('Backspace');
  } catch {
    // Nothing more can be done for a box that cannot be reached.
  }
}

async function run(
  page: Page,
  message: WhatsAppMessage,
  o: SendOptions,
  state: { pressed: boolean; typed: boolean },
): Promise<WhatsAppSendResult> {
  const t = { ...SEND_TIMEOUTS, ...o.timeouts };
  const sleepFn = o.sleep ?? realSleep;
  const delay = o.typingDelayMs ?? realTypingDelayMs;
  const stopped = (): boolean => o.shouldStop?.() === true;
  const small = (): Promise<void> => pause(SMALL_PAUSE, sleepFn);
  const settle = (ms: number): Promise<void> => page.waitForTimeout(ms);
  const text = plainTyped(message.text).replace(/\r\n?/g, '\n');
  const digits = message.number.replace(/\D/g, '');
  if (digits.length < 8 || digits.length > 15) return failed('The number is not one WhatsApp can be opened with.');
  if (text.trim() === '') return failed('There is no text to send.');
  const box = (): Locator => page.locator(sel.box).first();
  const caption = (): Locator => page.locator(sel.caption).first();

  const pressDialogButton = async (name: RegExp): Promise<void> => {
    await page.locator(sel.dialog).locator(sel.dialogButtons).filter({ hasText: name }).first().click({ timeout: 10_000 });
  };

  /** Types text into a box at a person's pace: a character at a time, a line break as Shift+Enter (Enter alone would send). */
  const typeInto = async (target: Locator, inBox: boolean): Promise<void> => {
    await target.click({ timeout: 10_000 });
    if (inBox) state.typed = true;
    const deadline = Date.now() + 10_000 + text.length * TYPING_PACE.maxMs * 2;
    const lines = text.split('\n');
    for (const [index, line] of lines.entries()) {
      for (const character of line) {
        if (Date.now() > deadline) throw new Error('typing the message took too long');
        await page.keyboard.type(character);
        await sleepFn(delay());
      }
      if (index < lines.length - 1) {
        await page.keyboard.press('Shift+Enter');
        await sleepFn(delay());
      }
    }
  };

  const holds = async (selector: string): Promise<boolean> => withoutSpace((await readBoxText(page, selector)) ?? '') === withoutSpace(text);
  const boxIsEmpty = async (): Promise<boolean> => ((await readBoxText(page, sel.box)) ?? '').trim() === '';

  /** Empties the message box (Ctrl+A, Backspace): a draft is never left to go with, or after, a message of ours. */
  const clearBox = async (): Promise<void> => {
    await box().click({ timeout: 10_000 });
    await page.keyboard.press('Control+A');
    await page.keyboard.press('Backspace');
    await settle(300);
  };

  /** Closes an attach menu or a preview left open, discarding the file, and checks the chat's message box is back and empty. */
  const resetToChat = async (): Promise<boolean> => {
    try {
      for (let attempt = 0; attempt < 4; attempt += 1) {
        const now = await readChatState(page);
        const asking = now.dialogs.some((dialog) => dialog.lines.some((line) => words.discardQuestion.test(line)));
        if (!now.caption && !now.menu && !asking) break;
        await small();
        if (asking) await pressDialogButton(words.discardButton);
        else await page.keyboard.press('Escape');
        await settle(800);
      }
      const after = await readChatState(page);
      if (after.caption || after.menu || after.dialogs.length > 0 || !after.box) return false;
      if (!(await boxIsEmpty())) {
        await clearBox();
        return await boxIsEmpty();
      }
      return true;
    } catch (err) {
      o.log.warn(`whatsapp: the chat could not be put back as it was (${safeLine(err)})`);
      return false;
    }
  };

  // ---- a. open the chat ----
  if (stopped()) return failed(STOPPED);
  o.log.info('whatsapp: opening the chat of a number');
  await small();
  await page.goto(WHATSAPP_URLS.send(digits), { waitUntil: 'domcontentloaded', timeout: 60_000 });
  const opened = await waitForChat();
  if (opened !== 'ready') return opened;

  // ---- b. the owner's own messages before ----
  const before = await settledOwnMessages();
  /**
   * True when the chat's last message of the owner's was not there before the send: by its id, since WhatsApp keeps only the
   * newest few messages in the page and their count does not rise; by the count only when the page gives no id.
   */
  const isNew = (own: OwnMessages): boolean => (own.lastId !== null ? !before.ids.includes(own.lastId) : own.count > before.count);

  // ---- c / d. send ----
  const attachWanted = message.resumePath !== undefined && message.resumePath !== '';
  o.log.info(`whatsapp: sending ${text.length} characters${attachWanted ? ' with the resume' : ''}`);
  if (attachWanted) {
    return sendWithFile(message.resumePath as string);
  }
  return sendText();

  // ---- the pieces ----

  /**
   * Waits for the chat's message box, the "not on WhatsApp" notice, the linking code, or a dialog. The chat that shows is tied to
   * the number: this load was seen without the box before it appeared (a page left on another chat would show it at once), and
   * either the "Starting chat" notice was seen or the address still carries the number.
   */
  async function waitForChat(): Promise<'ready' | WhatsAppSendResult> {
    const deadline = Date.now() + t.open;
    let dismissed = false;
    let sawNoBox = false;
    let sawStarting = false;
    while (Date.now() < deadline) {
      const now = await readChatState(page);
      if (!now.box) sawNoBox = true;
      const notOn = now.dialogs.find((dialog) =>
        dialog.lines.some((line) => words.notOnWhatsApp.test(line) || words.invalidNumber.test(line)),
      );
      if (notOn !== undefined) {
        await small();
        // The notice has one button (OK, as seen; the wording of a bad number is expected to be the same): it is pressed whatever it reads.
        await pressDialogButton(/\S/).catch((err: unknown) => o.log.debug(`whatsapp: the notice's button was not pressed (${safeLine(err)})`));
        return { kind: 'not_on_whatsapp' };
      }
      if (now.linkCode) return failed('WhatsApp is no longer linked.');
      // "Starting chat" (with its Cancel) shows while WhatsApp looks the number up: waited out, its button never pressed.
      if (now.dialogs.some((shown) => shown.lines.some((line) => words.startingChat.test(line)))) {
        sawStarting = true;
        await settle(500);
        continue;
      }
      const dialog = now.dialogs[0];
      if (dialog !== undefined && dialog.buttons.length > 0) {
        const single = dialog.buttons.length === 1 && words.dismissButton.test(dialog.buttons[0] ?? '');
        if (!single || dismissed) return failed(`WhatsApp showed a notice: ${maskDigits(dialog.lines[0] ?? 'no text').slice(0, 120)}`);
        dismissed = true;
        await small();
        await pressDialogButton(words.dismissButton).catch((err: unknown) => o.log.debug(`whatsapp: a notice was not dismissed (${safeLine(err)})`));
        await settle(1000);
        continue;
      }
      // A dialog with no button is taken as a loading screen and waited out.
      if (dialog === undefined && now.box) {
        const urlHolds = page.url().includes(`phone=${digits}`);
        o.log.debug(
          `whatsapp: the chat is tied to the number by: seen without the box ${sawNoBox}, "Starting chat" seen ${sawStarting}, address carries the number ${urlHolds}`,
        );
        if (sawNoBox && (sawStarting || urlHolds)) return 'ready';
        return failed('The chat that opened could not be tied to the number; nothing was sent.');
      }
      await settle(500);
    }
    return failed('The chat did not open in time.');
  }

  /** The count of the owner's messages once it has held still for a second (older messages load in after the chat opens). */
  async function settledOwnMessages(): Promise<OwnMessages> {
    let last = await readOwnMessages(page);
    for (let attempt = 0; attempt < 6; attempt += 1) {
      await settle(1000);
      const next = await readOwnMessages(page);
      const same = next.count === last.count && next.lastId === last.lastId;
      last = next;
      if (same) break;
    }
    return last;
  }

  /** After a Send press: waits for one more message of the owner's, not pending, and for the box (or preview) to be done with. */
  async function verify(kind: 'text' | 'file'): Promise<WhatsAppSendResult> {
    const deadline = Date.now() + t.verify;
    let seen = '';
    while (Date.now() < deadline) {
      const own = await readOwnMessages(page);
      const now = await readChatState(page);
      // What the chat shows while the message is on its way, as counts and marks only, each time it changes.
      const shows = `the owner's last message is ${isNew(own) ? 'a new one' : 'the one from before'}, ${own.lastStatus ?? 'with no status'}, preview ${now.caption ? 'open' : 'closed'}, ${now.dialogs.length} dialog(s)`;
      if (shows !== seen) {
        seen = shows;
        o.log.debug(`whatsapp: after the send press: ${shows}`);
      }
      const arrived = isNew(own) && own.lastStatus !== null && own.lastStatus !== 'pending';
      // A text send is done when the message box is empty; a file send, when the preview is gone.
      const done = !now.caption && (kind === 'file' || (await boxIsEmpty()));
      if (arrived && done) return { kind: 'sent', resume: kind === 'file' ? 'sent' : 'off' };
      await settle(500);
    }
    return { kind: 'unknown', error: 'The message did not show as sent in the chat in time; it may or may not have gone.' };
  }

  /** The one place a Send control is pressed. `undo` puts the page back when the press itself did not happen. */
  async function press(button: Locator, kind: 'text' | 'file', undo: () => Promise<unknown>): Promise<WhatsAppSendResult> {
    state.pressed = true;
    try {
      await button.click({ timeout: 10_000 });
    } catch (err) {
      // A click that threw may still have landed, and a message can leave a little after. A message called failed is tried again
      // by the next Send, while one called unknown never is, so doubt goes to unknown: the page is read over about five seconds,
      // and only when at the end of them the text is still where it was typed, with no new message of the owner's and no change
      // in the box or the preview, was nothing sent. Any other sight goes on to verify, which says unknown if it cannot confirm.
      let unchanged = true;
      for (let look = 0; look < 5 && unchanged; look += 1) {
        await settle(1000);
        const own = await readOwnMessages(page);
        const now = await readChatState(page);
        const stillThere = kind === 'file' ? now.caption && (await holds(sel.caption)) : await holds(sel.box);
        unchanged = stillThere && !isNew(own);
      }
      if (unchanged) {
        state.pressed = false;
        await undo().catch(() => undefined);
        return failed(`The Send control could not be pressed (${safeLine(err)})`);
      }
    }
    return verify(kind);
  }

  async function sendText(): Promise<WhatsAppSendResult> {
    if (stopped()) return failed(STOPPED);
    await small();
    await box().click({ timeout: 10_000 });
    if (!(await boxIsEmpty())) {
      await clearBox();
      if (!(await boxIsEmpty())) return failed('The message box held a draft that could not be cleared.');
    }
    await small();
    await typeInto(box(), true);
    if (!(await holds(sel.box))) {
      await clearBox().catch(() => undefined);
      return failed('The message box did not hold the text as it was typed.');
    }
    const send = page.locator(sel.send).first();
    try {
      await send.waitFor({ state: 'visible', timeout: t.sendReady });
    } catch {
      await clearBox().catch(() => undefined);
      return failed('The Send button did not show.');
    }
    await o.pace();
    if (stopped()) {
      await clearBox().catch(() => undefined);
      return failed(STOPPED);
    }
    return press(send, 'text', clearBox);
  }

  /** The resume's way: one message, the file with the text as its caption. Failing before the press, it sends nothing at all. */
  async function sendWithFile(path: string): Promise<WhatsAppSendResult> {
    let step = 'the message box';
    try {
      await o.pace();
      if (stopped()) return failed(STOPPED);
      // As the text's way does: a draft the chat's box holds is cleared before anything is attached.
      await small();
      await box().click({ timeout: 10_000 });
      if (!(await boxIsEmpty())) {
        await clearBox();
        if (!(await boxIsEmpty())) throw new Error('the box held a draft that could not be cleared');
      }
      step = 'the Attach button';
      await page.locator(sel.attach).first().click({ timeout: 10_000 });
      step = 'the attach menu';
      await page.locator(sel.menu).first().waitFor({ state: 'visible', timeout: t.menu });
      step = 'the Document item';
      const item = page.locator(sel.menuDocument).first();
      await item.waitFor({ state: 'visible', timeout: t.menu });
      step = 'the file chooser';
      const chooser = page.waitForEvent('filechooser', { timeout: 10_000 });
      chooser.catch(() => undefined);
      await o.pace();
      await item.click({ timeout: 10_000 });
      await (await chooser).setFiles(path);
      step = 'the preview';
      await caption().waitFor({ state: 'visible', timeout: t.preview });
      await small();
      step = 'the caption box';
      await typeInto(caption(), false);
      if (!(await holds(sel.caption))) throw new Error('the caption box did not hold the text as it was typed');
      step = "the preview's send control";
      const send = page.locator(sel.previewSend).filter({ visible: true });
      await send.first().waitFor({ state: 'visible', timeout: t.sendReady });
      if ((await send.count()) !== 1) throw new Error('the preview does not show exactly one send control');
      await o.pace();
      if (stopped()) {
        await resetToChat();
        return failed(STOPPED);
      }
      return await press(send.first(), 'file', resetToChat);
    } catch (err) {
      // Past the press the send is seen through, never retried: the outer handler says unknown.
      if (state.pressed) throw err;
      // The text says the resume is attached, so it never goes without the file: the preview is closed and nothing is sent.
      const closed = await resetToChat();
      return failed(
        `The resume could not be attached (${step}: ${safeLine(err)})${closed ? '' : '; the preview could not be closed either'}. Nothing was sent.`,
      );
    }
  }
}
