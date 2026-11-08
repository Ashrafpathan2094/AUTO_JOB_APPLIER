# Emailing the addresses found in job descriptions: design

Approved by the owner on 2026-11-08 ("Go", after the description below was given in chat).

## Intent

The Emails page lists the email addresses found in the descriptions of the jobs the tool reads. The owner wants to reach them:
one press writes an email to each address, fitted to the job it came from, and another sends them all from the owner's
Gmail with the resume PDF attached.

## What the owner provides

- 2-Step Verification on the Google account, and an app password made at myaccount.google.com/apppasswords (a 16-character
  code; not available to work or school accounts, to accounts using security keys only, or under Advanced Protection).
- `.env`: `GMAIL_ADDRESS` and `GMAIL_APP_PASSWORD`, pasted by the owner. The tool never prints the password, and the
  dashboard never shows it.
- The resume as one PDF in `profile/resume-pdf/` (`EMAIL_RESUME_DIR`), git-ignored like the rest of `profile/`. Its file name
  is the name recipients see.

## How it works

- **Sending:** Gmail's SMTP server (smtp.gmail.com, port 465, TLS) with the address and the app password, through nodemailer.
  Gmail blocks sending for 1 to 24 hours past 500 emails a day, so the tool keeps far below: `EMAIL_MAX_PER_DAY` (20) by
  India's day, one email every `EMAIL_MIN_DELAY_MS` to `EMAIL_MAX_DELAY_MS` (60 to 120 seconds).
- **Recipients:** every address on the Emails page, one email per address, never two: an address emailed (or whose send
  ended unknown) is never emailed again. Left out: addresses whose local part says no one reads them or they are not for
  applications (no-reply, donotreply, privacy, legal, abuse, security, unsubscribe, postmaster, mailer-daemon, support,
  billing), and the owner's own address. An address found in several jobs is written to about the latest of them.
- **The job's description:** the full text of each job description that holds an email address is kept from now on
  (`data/jd-texts.jsonl`, written once per job, at most 20,000 characters). For jobs read before that, the record's
  600-character excerpt is used, with the title and company.
- **Writing:** the AI provider chain the runs use (the free tiers, in order) writes a subject and a 120 to 180 word body in the
  owner's first person from: the job's title and company, its description with every email address and phone number removed,
  and the owner's resume text (contacts removed, as the AI always reads it). The recipient's address never goes to the AI.
  The body names the role, makes two or three points where the resume meets the description, says nothing the resume does not,
  mentions the attached resume, and asks for a conversation. No greeting by an invented name, no signature, no links, salary,
  notice period, or contact details. Checked before use (subject length, body length, no template brackets, no contact
  details, no links, no repeat of another email's body); a failing one is asked for once more; still failing, that address is
  left for a later press. A sign-off the AI adds anyway is cut.
- **The signature** is the tool's own, from `profile/profile.yaml` and `GMAIL_ADDRESS`: "Best regards," the owner's full name,
  phone, and email. It never passes through the AI.
- **Attachment:** the one PDF in the folder, the same file on every email. No PDF, more than one, a file that is not a PDF
  (its first bytes), or one over 20 MB: sending refuses and says why.
- **Records:** `data/email-outbox.jsonl`, one line per change of one address's email (written, left out by the owner, sending,
  sent with Gmail's message id, failed with the reason, unknown). A send that was going when the dashboard stopped reads as
  unknown and is never sent again.

## The Emails page

A panel over the list:
1. Where things stand: Gmail set or not, the resume PDF found or what is wrong, today's count against the limit.
2. **Write emails:** drafts one email per address that has none yet (AI). Each shows its address, job, subject, and body,
   with a Send box the owner can untick.
3. **Send me a test:** sends the first draft to the owner's own Gmail, marked as a test, with the attachment; it records
   nothing for the recipient.
4. **Send all:** after a confirmation, sends every ticked draft, paced, until the drafts or today's limit run out; **Stop**
   ends it after the email being sent. An address Gmail refuses for now (a 4xx reply to it) is tried again on the next Send
   all; one it refuses for good (a 5xx reply to it), or a value that is not one plain address, is never tried again. A
   refused login, Gmail's sending limit, Gmail blocking the message itself, or no connection stops the round with the
   emails as they were. A connection lost mid-send marks that email unknown (it may have gone out): it is never sent again,
   counts toward the day's limit, and stops the round. Unticking waits for the round to end (press Stop).

## Constraints

- Free-tier AI only, through the existing chain and its cooldowns. The owner's own details never go to the AI.
- The app password lives only in `.env`; no code, log, page, or document holds it.
- No test files in the repo: verification is typecheck, scratch checks with a fake AI chain and a stand-in mail transport,
  a headless walk of the dashboard on synthetic data, and one test email to the owner once the app password is set.
