# WhatsApp messages to the numbers on the Phones page: design

Date: 2026-12-06. Branch: `feat/whatsapp-outreach`.

## 1. Intent

The owner, the evening phone numbers began to be kept (spec of the same day, the Phones page): "can we now add functionality
where we will share a message along with the AI using WhatsApp? So like email: if I click send it creates a message and
sends it via my WhatsApp, and if possible also sends my resume." And, while it was being designed: "the WhatsApp message
needs to be very small and precise." And: "if it doesn't have +91 in it we assume it as an Indian number" (built first, in the
phone reader: a number written without a country code is `+91` and its ten digits whenever it can be).

So: what the Emails page does for addresses, the Phones page does for numbers. The AI writes one very short message for
each number from its job; Send sends it from the owner's own WhatsApp, with the resume PDF.

## 2. Goals, non-goals, anti-goals

Goals

- **Write messages** on the Phones page: one message for each number that has none, written by the AI from the job's title,
  company, and description and the owner's resume text.
- **Send** on the Phones page: each written message goes out through WhatsApp Web in the tool's own Chrome, linked once to the
  owner's WhatsApp, typed as a person types it, followed by the resume PDF as a document.
- One message for a number, ever. A number can be ticked out, removed, and put back, as an address can.
- **Send me this one**: a written message and the resume sent to the owner's own test number (`WHATSAPP_TEST_NUMBER`, or
  `profile.yaml`'s phone), to see what a recruiter gets. It changes nothing in the outbox and does not count toward the day.
- Every press, fill, and page load waits a random pause first (the owner's standing rule), a long random gap stands between
  two numbers, and a day's messages are capped.

Non-goals (this build)

- Numbers added by hand, a template for when the AI cannot write, editing a written message on the page, reading replies,
  sending from an apply run or a posts run, a command that sends without the dashboard. Each can follow.

Anti-goals

- A message sent twice to one number, or sent to a number the owner removed.
- A message sent without the owner pressing Send.
- A number, or anything else of a third party's, sent to an AI provider or written to the log.
- A long, generic, or template-sounding message.

## 3. Approaches

A. **WhatsApp Web driven in the tool's own Chrome over a saved profile (chosen).** The owner links it once by scanning the
   code, as a login is saved for each site. The message is typed and the PDF attached the way a person does it. No new
   package: Playwright is already here, with the random pauses and the typing pace.
B. A `wa.me` link with the text filled in, for the owner to press Send in WhatsApp. No automation and no risk, but nothing
   is sent for them and the resume cannot be attached. The Phones page keeps its plain WhatsApp link for this.
C. WhatsApp's Business Cloud API. It needs a business account, and a first message to someone who never wrote to you must
   be a template WhatsApp approved. Not "my WhatsApp".
D. An unofficial library (whatsapp-web.js, Baileys). A new dependency that does what A does with less say over the pace.

The risk of A, plainly: WhatsApp can limit or ban an account that sends messages to people who do not have its number,
most of all when they report it. The limits below (one message per number ever, a low day cap, a long gap, a short personal
text, the owner's press for every batch) are there for that; they lower the risk and do not remove it.

## 4. What is decided

### 4.1 Who gets a message

- A number on the Phones page (`jd-contacts.jsonl`, kind `phone`) whose value has a country code (`+` and 8 to 15 digits).
  A number kept without one (a toll-free line, a short local number) gets none.
- A guard for numbers written the North American way (ten digits in groups of 3, 3, and 4, no country code) was built on
  2026-12-06 and removed on 2026-12-07 at the owner's word: such a number is taken as an Indian one and messaged like any other.
- Once ever per number: a number whose message was sent, may have been sent, or that WhatsApp said is not on WhatsApp is
  never written to or sent to again.
- Never the owner's own number (`profile.yaml`'s phone, read through the same rule that gives it a country code).
- The message is for the newest job that held the number.
- The description it is written from: the kept one (`jd-texts.jsonl`), which a run now keeps for a job whose description
  holds a phone number as it does for one that holds an address; for a LinkedIn post, the post's text with its contact
  details replaced, kept the same way; else the job's excerpt; else nothing but the title and company.

### 4.2 The message

Very small and precise (the owner's words). Written by the AI through the provider chain, as the emails are.

- One short paragraph, plain text: a greeting, who the owner is in a few words (first name, role, years), the role and
  company it is about, one concrete point of fit taken from the resume and the job, that the resume is attached (only when
  it will be), and a short ask. First person, natural, no flattery, no filler, no sign-off block.
- Limits the tool checks, asking once more when a reply breaks one and leaving the number waiting when the second does too:
  12 to 45 words, at most 320 characters, at most 2 line breaks, no link, no email address or phone number, no markdown, no
  brackets or braces, no emoji, the company named when the job names one, not the same text as an earlier message.
- The AI is given the job (title, company, description with contact details taken out, cut to the size the email writer
  uses) and the candidate text; never the number.
- Each call is recorded in the AI usage log with the purpose `whatsapp`.

### 4.3 Sending

- Only from the owner's press of **Send** (all written messages not ticked out) or **Send me this one**.
- The browser: the tool's Chrome (the launch every site uses) over `data/whatsapp/browser-profile`, visible.
  Linking is the owner's: `npm run check-login:whatsapp` opens WhatsApp Web and waits for the code to be scanned;
  `npm run browser:whatsapp` opens a plain Chrome on the profile. A Send that finds the browser not linked waits up to three
  minutes for a scan in the window it opened, saying so in its status, and then ends having sent nothing.
- One number at a time: open the chat by its number; if WhatsApp says the number is not on WhatsApp, record
  `not_on_whatsapp` and go on. With `WHATSAPP_ATTACH_RESUME` on, the message goes out as ONE message, the resume PDF (the
  one the emails attach, `EMAIL_RESUME_DIR`) with the text as its caption: press Attach, then Document, give the file
  chooser the PDF, type the message into the preview's caption box at the typing pace (a line break as Shift+Enter), and
  press the preview's Send. If the document's way fails before anything was sent (the menu, the chooser, or the preview
  did not show), the preview is discarded and NOTHING is sent: the entry is `failed` with the step that did not work, and
  a later Send tries again. (The first draft of this design sent the text alone then; the text says the resume is
  attached, so it never goes without the file.) With the setting off, the text is typed into the message box and Send
  pressed. Either way the tool then waits
  to see the new message of the owner's in the chat, with a status other than pending.
- What is recorded (`data/whatsapp-outbox.jsonl`, the latest line of a number being its state): `draft` (written),
  `skipped` (ticked out), `sending` (written just before the first press), `sent` (with whether the resume went: `sent`,
  `failed` with why, or `off`), `failed` (nothing was sent: the chat did not open, the box was not found; a later Send tries
  again), `not_on_whatsapp`, `unknown` (Send was pressed and nothing showed it went: never tried again by itself),
  `removed`.
- The pace: the step pause before each button press (`WHATSAPP_STEP_DELAY_MIN_MS`, `_MAX_MS`, 3 to 8 s), the short pause
  before smaller moves, the typing pace for the text, and a random gap between two numbers (`WHATSAPP_MIN_DELAY_MS`,
  `WHATSAPP_MAX_DELAY_MS`, 60 to 180 s). At most `WHATSAPP_MAX_PER_DAY` (15) messages a day, by India's day. Stop ends the
  job after the message in hand.
- One job at a time, and one dashboard at a time on the outbox (a lock file, as the emails' outbox has).

### 4.4 Settings (`.env`)

| Line | Default | Meaning |
| --- | --- | --- |
| `WHATSAPP_ATTACH_RESUME` | `true` | Send the resume PDF with the message, the message as its caption. |
| `WHATSAPP_TEST_NUMBER` | unset | The owner's own number that **Send me this one** sends to; unset, `profile.yaml`'s phone. Read through the phone reader's rule, so a number without a country code is an Indian one. Never shown whole on the dashboard or in a log. |
| `WHATSAPP_MAX_PER_DAY` | 15 | Messages a day at most, India's day. |
| `WHATSAPP_MIN_DELAY_MS`, `WHATSAPP_MAX_DELAY_MS` | 60000, 180000 | The random gap between two numbers. |
| `WHATSAPP_STEP_DELAY_MIN_MS`, `WHATSAPP_STEP_DELAY_MAX_MS` | 3000, 8000 | The random pause before each button press. |

### 4.5 The Phones page

- A panel above the list, as the Emails page has: whether WhatsApp is linked (as the last job found it), the resume file,
  the day's count against the cap, **Write messages**, **Send**, **Stop**, and the job's status line.
- Each number's row shows its message's state, and opens to the message's text with **Don't send** / **Send**
  (ticking it out and back), **Remove** / **Put back**, and **Send me this one**.
- The plain WhatsApp link stays, for writing by hand.

### 4.6 The HTTP API (the dashboard's own, guarded as the emails' routes are)

- `GET /api/whatsapp/outreach`: `{ setup: { linked: boolean | null, resume: { ok, filename, problem }, attachResume, maxPerDay, sentToday }, status: { state: 'idle' | 'writing' | 'sending', done, total, message, error }, counts: { waiting, draft, skipped, sending, sent, failed, not_on_whatsapp, unknown, removed }, drafts: [{ number, status, text, title, company, site, applicationId, writtenAt, sentAt, error, resume }] }`
- `POST /api/whatsapp/write`, `/send`, `/stop`: `{ started: true }` or `{ error }`.
- `POST /api/whatsapp/test` `{ number }`: `{ sentTo: 'your own number' }` or `{ error }`.
- `POST /api/whatsapp/draft` `{ number, send: boolean }`; `POST /api/whatsapp/remove` `{ numbers: string[], removed: boolean }`.
- `GET /api/contacts?kind=phone` rows gain `state`: the number's outbox state, `waiting`, or null for one that gets none.

### 4.7 From a run, or from the dashboard: the owner's switch

Added the same evening, in the owner's words: "when extracting phone numbers it should have an env option, like email
from post, to either directly send at that time itself or wait and save it and send all at once from the dashboard."

- `WHATSAPP_SEND_FROM_RUNS` (default `false`). Off: the numbers a run finds wait on the Phones page, and nothing is sent
  until the owner presses Send there (everything above). On: a run that found numbers writes and sends their messages
  itself when its own work is done, as a posts run sends its queued emails with `LINKEDIN_POST_SEND_EMAILS`.
- Which runs: every apply run (Naukri, Indeed, Wellfound, LinkedIn) for the numbers in the descriptions it read, and the
  posts run for the numbers of its fitting posts. Only the numbers that run found, and only those that may get a message
  (4.1): one found before, sent to before, removed, or ticked out is left as it is.
- Never from a dry run, and never from a run that was stopped (Ctrl+C) or that ended on a fatal error.
- The same parts as the Phones page's Send: the same writer and limits, the same outbox and its lock (a dashboard that is
  sending is waited for up to a minute; then the numbers stay on the Phones page), the same day cap and gap between two
  numbers, the same sender over the same saved profile, opened in a window of its own beside the run's.
- When WhatsApp is not linked, the run does not wait for a scan: it says so in one line and the numbers stay on the
  Phones page.
- The run's closing lines say how many messages were written and sent, as counts.

This takes "sending from an apply run or a posts run" out of the non-goals of section 2, and "a message sent without the
owner pressing Send" out of the anti-goals for a run whose owner turned this on.

## 5. Left to the builder

The selectors of WhatsApp Web, from the facts file (`2026-12-06-whatsapp-web-facts.md`) that the read-only study writes;
the shapes inside the modules, following the email modules (`src/email/`, `src/storage/email-outbox-store.ts`) wherever the
two are alike.

## 6. Verification

No test cases (the owner's rule). `npm run typecheck`, scratch checks of the pure parts with made-up numbers, a scratch
dashboard over made-up data, and live: the read-only study, then **Send me this one** to the owner's own number. A message to
anyone else is sent only by the owner's own press.
