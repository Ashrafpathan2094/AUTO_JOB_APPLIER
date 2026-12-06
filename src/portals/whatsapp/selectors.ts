/**
 * What WhatsApp Web's pages are addressed and read by. Read live on 2026-12-06 (docs/superpowers/specs/2026-12-06-whatsapp-web-facts.md);
 * a line marked "expected" is a wording or a mark the study did not see, written as WhatsApp is expected to show it. Class names
 * are generated and are never used: controls are found by `aria-label`, `role`, `data-testid`, and `id`.
 */

export const WHATSAPP_URLS = {
  /** Seen 2026-12-06: the linking page, or the chat list when linked. */
  home: 'https://web.whatsapp.com/',
  /**
   * Seen 2026-12-06 (live): the address does NOT keep `phone=` once the chat has opened (the page rewrites it), so the address can
   * tie a chat to its number only in the first moments; the "Starting chat" notice is what held on the live page.
   */
  /** Seen 2026-12-06: opens the chat with a number, as a whole page load; `digits` is the country code and the number, no plus. */
  send: (digits: string): string => `https://web.whatsapp.com/send?phone=${digits}`,
};

export const WHATSAPP_SELECTORS = {
  /** Seen 2026-12-06: any of these shows once linked and loaded. */
  linkedMarks: ['#side', '#pane-side', '[aria-label="Chat list"]', '[data-testid="chat-list"]'],
  /** Seen 2026-12-06: the linking code, a canvas (its `data-ref` holder carries the code itself, which is never read). */
  linkCode: 'canvas[aria-label="Scan this QR code to link a device"], [data-ref] canvas',
  /** Seen 2026-12-06: the buttons of the bar over the chat list, disabled right after a first link while a dialog shows. */
  sideBarButtons: '#side header button, #side header [role="button"]',
  /** Seen 2026-12-06: the open chat's message box (a Lexical editor); it lives in the chat's footer, never in the preview. */
  box: '#main footer div[role="textbox"][contenteditable="true"]',
  /** Seen 2026-12-06: the footer's send button, there only once the box holds text. */
  send: '#main footer button[aria-label="Send"]',
  /** Seen 2026-12-06: the footer's attach button, which opens a menu. */
  attach: '#main footer button[aria-label="Attach"]',
  /** Seen 2026-12-06: the attach menu and its Document item. */
  menu: 'div[role="menu"]',
  menuDocument: '[role="menu"] button[role="menuitem"][aria-label="Document"]',
  /** Seen 2026-12-06: the document preview's caption box; text typed here goes out with the file as one message. */
  caption: 'div[role="textbox"][contenteditable="true"][aria-label="Add a caption"]',
  /** Seen 2026-12-06: the preview's send control (`Send 1 selected`: the number is the count of files). */
  previewSend: '[role="button"][aria-label^="Send"]',
  /** Seen 2026-12-06: any dialog, and the buttons in one. */
  dialog: '[role="dialog"]',
  dialogButtons: 'button, [role="button"]',
  /** Seen 2026-12-06: a message of the chat, and what marks one as the owner's own. */
  messageRow: '#main [role="row"]',
  messageContainer: '[data-testid="msg-container"]',
  ownMark: 'span[aria-label="You:"]',
  /**
   * Seen 2026-12-06 in the first live sends: each message's row carries its own id as a test id, `conv-msg-<id>`. WhatsApp keeps
   * only the newest few messages in the page (four messages in a chat showed as three rows), so a message that went out is
   * told by an id that was not there before, never by a count.
   */
  messageId: '[data-testid^="conv-msg-"]',
  /** Expected (the study read only the first of these on one chat): the owner's own messages carry an id starting `true_`. */
  ownId: '[data-id^="true_"]',
};

export const WHATSAPP_TEXT = {
  /** Seen 2026-12-06: `The number <number> isn't on WhatsApp.` in a dialog with one OK button. */
  notOnWhatsApp: /isn.t on whatsapp|is not on whatsapp|not on whatsapp/i,
  /** Expected wording of a bad number, not yet seen: `Phone number shared via url is invalid.` in a dialog with one button. */
  invalidNumber: /phone number shared via url is invalid/i,
  /**
   * Seen 2026-12-06 in the first live send: while WhatsApp looks a number up it shows `Starting chat` in a dialog with a `Cancel`
   * button. It is a loading notice: it goes by itself when the chat opens (or gives way to the "isn't on WhatsApp" notice), and
   * its button is never pressed.
   */
  startingChat: /^\s*starting chat\b/i,
  /** Seen 2026-12-06 (OK); the others are expected wordings of one-button notices not yet seen. */
  dismissButton: /^\s*(ok|got it|continue|close)\s*$/i,
  /** Seen 2026-12-06: the button that ends the "isn't on WhatsApp" notice. */
  okButton: /^\s*ok\s*$/i,
  /** Seen 2026-12-06: Escape on a preview asks `Discard selection?` with `Discard` and `Cancel`. */
  discardQuestion: /discard selection/i,
  discardButton: /^\s*discard\s*$/i,
  /** Expected, not yet seen: the status words of one of the owner's messages, as aria-labels with spaces around them. Read was seen. */
  statusPending: /^\s*pending\s*$/i,
  statusWords: /^\s*(pending|sent|delivered|read|played)\s*$/i,
};

/** Expected, not yet seen: the status icons of a message, by `data-icon`, for a message whose status word is not in a label. */
export const WHATSAPP_STATUS_ICONS: Record<string, 'pending' | 'sent' | 'delivered' | 'read'> = {
  'msg-time': 'pending',
  'msg-check': 'sent',
  'msg-dblcheck': 'delivered',
  'msg-dblcheck-ack': 'read',
};
