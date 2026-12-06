/**
 * What sends a WhatsApp message for the Phones page's messaging (docs/superpowers/specs/2026-12-06-whatsapp-messages-design.md).
 * The messaging (src/whatsapp/outreach.ts) decides who gets which text and keeps the outbox; a transport only carries one
 * message to one number and says what came of it. The one real transport drives WhatsApp Web in the tool's own Chrome
 * (src/portals/whatsapp/); checks use a made-up one.
 */

/** What came of opening WhatsApp: linked and ready, or not, with one plain line of why (not linked in time, the browser would not open). */
export type WhatsAppOpen = { linked: true } | { linked: false; reason: string };

/**
 * What came of sending one message.
 * - `sent`: the message showed in the chat as the owner's, not pending. `resume` says whether the resume PDF went with it:
 *   `sent`, `failed` (the text went alone; `resumeError` says why the file did not), or `off` (none was asked for).
 * - `not_on_whatsapp`: WhatsApp said the number is not on WhatsApp. Nothing was sent, and nothing ever will be to it.
 * - `failed`: nothing was sent, for sure (the chat did not open, the message box was not found, a stop came before the press).
 *   `error` is one plain line. A later Send may try again.
 * - `unknown`: a Send control was pressed and nothing showed the message went. It may have gone, so it is never sent again by
 *   itself. `error` is one plain line.
 */
export type WhatsAppSendResult =
  | { kind: 'sent'; resume: 'sent' | 'failed' | 'off'; resumeError?: string }
  | { kind: 'not_on_whatsapp' }
  | { kind: 'failed'; error: string }
  | { kind: 'unknown'; error: string };

export interface WhatsAppMessage {
  /** The number as the outbox keeps it: a `+`, the country code, and the digits. */
  number: string;
  /** The message, with `\n` for a line break. */
  text: string;
  /** The resume PDF to send with the text as its caption; left out, the text goes alone. */
  resumePath?: string;
}

export interface WhatsAppTransport {
  /**
   * Opens WhatsApp (the browser, when it is not open yet) and answers whether it is linked to the owner's account. When it is
   * not, it may wait for the owner to link it, calling `onWaiting` once with a line that says what to do; `shouldStop` ends the
   * wait. Never throws: a failure is `{ linked: false, reason }`.
   */
  open(options?: { onWaiting?: (message: string) => void; shouldStop?: () => boolean }): Promise<WhatsAppOpen>;
  /**
   * Sends one message to one number and says what came of it. Never throws. `shouldStop` is looked at before anything is
   * pressed that could send; once such a press is made the send is seen through.
   */
  send(message: WhatsAppMessage, options?: { shouldStop?: () => boolean }): Promise<WhatsAppSendResult>;
  /** Closes the browser. Safe to call when nothing is open. */
  close(): Promise<void>;
}
