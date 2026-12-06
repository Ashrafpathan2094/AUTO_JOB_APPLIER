# WhatsApp Web: what the pages hold

Read on 2026-12-06 from the owner's own linked WhatsApp Web with `npm run spike:whatsapp` (login, chat, rows, invalid). The
study typed two letters into a message box and took them out, put the resume PDF in the document preview and discarded it,
and opened a chat with a number that cannot exist. Nothing was sent. Nothing was saved: the study prints the controls' own
attributes only, never a chat, a name, or a number.

Class names are generated and are never used. Controls are found by `aria-label`, `role`, `data-testid`, and `id`.

## 1. Linking

- `https://web.whatsapp.com/`. Not linked: `canvas[aria-label="Scan this QR code to link a device"][role="img"]` inside an
  element with a `data-ref` attribute (its value is the linking code: never read, logged, or saved), the lines `Scan to log
  in` and `Log in with phone number`, and buttons with `data-testid` starting `link_device_`.
- Linked and loaded: `#side`, `#pane-side`, `[aria-label="Chat list"]` and `[data-testid="chat-list"]` are all there, and no
  `canvas`. Right after a first link a dialog shows for a while and the bar's buttons are disabled until it goes.
- The saved profile is `data/whatsapp/browser-profile`; the link lasts across launches ("Stay logged in on this browser" is
  ticked by default).

## 2. Opening a chat by number

- `https://web.whatsapp.com/send?phone=<digits with the country code, no plus>` loads the app and opens the chat: `#main`
  shows with its `footer`. It is a whole page load each time (ten seconds or so).
- A number that is not on WhatsApp: no `#main`; a `[role="dialog"]` whose text is `The number <number> isn't on WhatsApp.`
  with one `button` reading `OK`.
- While WhatsApp looks the number up it shows a `[role="dialog"]` reading `Starting chat` with a `Cancel` button (seen in
  the first live send). It is a loading notice: it goes by itself, and its button is never pressed.

## 3. The message box

- `#main footer div[role="textbox"][contenteditable="true"][data-testid="conversation-compose-box-input"]`, a Lexical
  editor (`data-lexical-editor="true"`), `aria-placeholder="Type a message"`, `aria-label="Type a message to <chat name>"`.
- Empty box: the footer's last button is `button[aria-label="Voice message"]`. With text in the box it is replaced by
  `button[aria-label="Schedule message"]` and `button[aria-label="Send"]`.
- Enter sends; Shift+Enter is a line break (WhatsApp's own keys; the tool presses the Send button, and types a line break as
  Shift+Enter).
- Ctrl+A then Backspace empties the box.

## 4. A document

- `#main footer button[aria-label="Attach"][aria-haspopup="menu"]` opens `div[role="menu"]` holding
  `button[role="menuitem"]` items by `aria-label`: `Document`, `Photos & videos`, `Camera`, `Audio`, `Contact`, `Poll`,
  `Event`, `New sticker`.
- Pressing `Document` opens the browser's file chooser (Playwright's `filechooser` event; it takes several files). There is
  no document file input in the page before that press: the footer's only `input[type="file"]` takes images.
- With a file chosen, a preview takes the chat's place, holding: `div[role="button"][aria-label="Close"]`;
  `div[role="textbox"][contenteditable="true"][aria-label="Add a caption"][data-testid="media-caption-input-container"]`
  (the caption: text typed here goes out with the file as one message); `div[role="button"][aria-label="Remove
  attachment"]`; `button[aria-label="Add file"]`; and the send control `div[role="button"][aria-label="Send 1 selected"]`
  (the number is the count of files).
- Escape on the preview asks `Discard selection?` in a `[role="dialog"]` with `Discard` and `Cancel`.

## 5. A message in the chat

- Each message is a `div[role="row"]` holding `[data-testid="msg-container"]`. One of the owner's own shows
  `span[aria-label="You:"]`, and its status as an `aria-label` with spaces around the word: ` Read ` was seen; ` Sent `,
  ` Delivered `, and ` Pending ` are the expected others (not seen). A document message holds
  `[data-testid="document-thumb"]`; `[data-testid="msg-meta"]` holds the time and the status.
- Each row carries its message's own id as a test id, `[data-testid^="conv-msg-"]`; a document message with a caption
  holds `[data-testid="document-caption selectable-text"]`.
- What follows a real Send, seen in the first live sends (four test messages to the owner's own second number, the same
  evening): the preview (or the box's text) goes within a second; the new message's row shows at the bottom with ` Pending `
  for about a second, then ` Sent `. WhatsApp keeps only the newest few messages in the page: a chat of four messages
  showed three rows, so the count of the owner's messages did not rise when the fourth went out. A message that went is
  told by an id that was not in the page before the press, with a status other than pending.

## 6. The owner's numbers

The linked WhatsApp account is on a different number than `profile.yaml`'s phone (that phone shows in it as a saved
contact). The owner gave a second number of their own for tests; it is in `.env` as `WHATSAPP_TEST_NUMBER`.
