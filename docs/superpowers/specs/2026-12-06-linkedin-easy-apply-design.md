# LinkedIn Easy Apply: design

Date: 2026-12-06. Branch: `feat/linkedin-easy-apply`.

## 1. Intent

The owner asked for LinkedIn to become a site the tool applies on, "like we have already built": only Easy Apply jobs, each job
scored against the resume by the AI, the form's questions answered by the AI, and every application saved and shown on the
dashboard as the other sites' are.

Until now LinkedIn was a source of posts only (`npm run posts`, spec 2026-11-28). This build adds `npm run apply:linkedin`.

## 2. Goals, non-goals, anti-goals

Goals

- `npm run apply:linkedin` searches LinkedIn's jobs with the Easy Apply filter, and for each job: reads its page, scores it
  (AI_MATCH_JOBS, AI_MATCH_MIN_SCORE), presses Easy Apply, walks the form answering each question through the existing answer
  tiers (profile rules, saved answers, the AI, a guess), and sends it.
- Everything a run does lands in the files the dashboard already reads (`applications.jsonl`, `qa-log.jsonl`,
  `job-matches.jsonl`, `job-descriptions/`, `jd-contacts.jsonl`, `runs.jsonl`), under the site id `linkedin`, so every page of
  the dashboard shows LinkedIn as a fourth site with no page of its own.
- Every press, fill, scroll, page load, and typed text waits a random pause first (the owner's standing rule, 2026-12-05).
- A dry run walks the whole form to the review step, presses no Submit, and discards the form.

Non-goals (this build)

- Jobs applied to on the company's own site: the search asks for Easy Apply only; one met anyway is skipped as
  `external_apply`. No "Apply on company site" press for LinkedIn.
- A status sync for LinkedIn (`syncs: false`), a profile refresh for LinkedIn.
- Uploading a resume or a cover letter: the form's already selected resume (the one on the LinkedIn account) is used.
- Following companies: the review step's "Follow company" box is unticked.

Anti-goals

- An application sent twice, or sent in a dry run.
- A Submit pressed on a form that still shows an error or an empty required field.
- The posts run and the apply run driving the one saved LinkedIn profile at once.

## 3. Approaches

A. **LinkedIn as a fourth site behind the `Portal` interface (chosen).** `PortalId` gains `linkedin`; a `LinkedInPortal`
   gives `ensureLoggedIn`, `search`, `apply`, `close`; `runApply`, the answer tiers, the match gate, the stores, and the
   dashboard are reused whole. Cost: every place that lists the three sites by hand learns the fourth, and the places that
   treat `linkedin` as "the posts source, not a site" are put right.
B. A command of its own beside `npm run posts`, with its own run loop and files. Rejected: it would copy the caps, the
   per-company limit, the already-applied ledger, the failure stops, and the dashboard would need new pages to show it.
C. Applying from the jobs the posts run finds. Rejected: posts carry addresses and links, rarely an Easy Apply job.

## 4. What is decided

### 4.1 The site

- `PortalId = 'naukri' | 'indeed' | 'wellfound' | 'linkedin'`; `ContactSite` stays as a name and becomes equal to `PortalId`.
- `SITES` gains `{ id: 'linkedin', name: 'LinkedIn', short: 'Li', defaultDailyCap: 20, syncs: false }`.
- The saved browser profile is the one the posts run uses: `data/linkedin/browser-profile` (`browserProfileDir(dataDir,
  'linkedin')` already gives that folder). One login serves both.
- An application's id is `linkedin:<job id>` (LinkedIn's numeric job id). A posts line in `jd-contacts.jsonl` or the outbox
  carries `linkedin` with a post's id (a 17-character hex text), so the two never collide; wherever the dashboard resolves a
  `linkedin` contact it looks the id up among the posts first and, not finding it, treats it as a job's.

### 4.2 One LinkedIn window at a time

The posts run and the apply run share one browser profile, and two sessions of one account at once is the pattern a site
notices. So:

- `npm run apply:linkedin` refuses to start while a posts run's heartbeat (`run-state-linkedin-posts.json`) is fresh, and
  `npm run posts` refuses while `run-state-linkedin.json` is fresh, each with a line that says which run is going.
- `npm run linkedin` (new) runs the apply run and then the posts run in one window, one after the other; a Ctrl+C during the
  first means the second does not start.
- `npm run all` opens the three other sites' windows and one LinkedIn window running `npm run linkedin`, in place of the posts
  window. `npm run apply:all` opens the four sites' apply windows (LinkedIn's among them, from `SITES`).

### 4.3 Settings (`.env`, each site's lines its own)

| Line | Default | Meaning |
| --- | --- | --- |
| `LINKEDIN_KEYWORDS` | empty | Search words, comma-separated; `apply:linkedin` needs at least one. One search per keyword and place. |
| `LINKEDIN_LOCATIONS` | empty | Places, comma-separated: a name the tool knows (`india`, `mumbai`, `bengaluru`) or LinkedIn's own number for a place (the `geoId` in a search's address). Empty searches with no place, and LinkedIn uses the account's default. |
| `LINKEDIN_JOB_AGE_DAYS` | unset | Only jobs posted in the last N days (`f_TPR=r<seconds>`). |
| `LINKEDIN_MAX_PAGES` | 3 | Result pages read for each search (25 jobs a page). |
| `LINKEDIN_EXCLUDE_TITLE_KEYWORDS`, `LINKEDIN_REQUIRE_TITLE_KEYWORDS`, `LINKEDIN_EXCLUDE_COMPANIES` | empty | As the other sites'. |
| `LINKEDIN_DRY_RUN` | `true` | LinkedIn's own dry-run line; the shared `DRY_RUN` turns it on as well. |
| `LINKEDIN_MAX_APPLICATIONS_PER_RUN` | 10 | |
| `LINKEDIN_MAX_APPLICATIONS_PER_DAY` | 20 | LinkedIn gives no number for its own limit; reports put the first pause near 30 to 50 a day. |
| `LINKEDIN_APPLY_MIN_DELAY_MS`, `_MAX_DELAY_MS` | 20000, 60000 | The random pause between two jobs. |
| `LINKEDIN_FOLLOW_COMPANIES` | `false` | Whether the review step's "Follow company" box is left ticked. |

`LINKEDIN_STEP_DELAY_MIN_MS` / `_MAX_MS` (already there, 3 to 10 s) is the pause before each button press on LinkedIn, the
apply run's presses included. `LINKEDIN_MIN_DELAY_MS` / `_MAX_DELAY_MS` stays the posts run's gap between posts.

The Easy Apply filter is always on; there is no line to turn it off.

The study of 2026-12-06 (the facts file, section 1) showed that LinkedIn's search address keeps only the words, the place's
number, the job age, the Easy Apply filter, and the page: a typed place, a sort, a work mode, and an experience level are
dropped. So there are no lines for those three filters (the first draft of this design had them); the title lines and the
AI match sort such jobs out, and a place is given by name from a small table of confirmed numbers, or by its number.

### 4.4 The run, job by job

1. **Search.** For each keyword and place, the search address is built from the settings (never by pressing filter controls),
   and each page's cards are read: id, title, company, place, and whether the card already says Applied. A page's 25 cards
   are all in the document at once. A job met twice is taken once. A card that says Applied is left out. Paging is by
   address (`start`), after the short pause, and ends at a page with no cards or at `LINKEDIN_MAX_PAGES`.
2. **Job page.** `/jobs/view/<id>/`. Its state is one of: `can_apply` (a visible Easy Apply control for this job id),
   `already_applied`, `external_apply`, `closed` (no longer accepting), `no_apply_button`. The description is read for the
   match gate and for `jd-contacts`.
3. **Match gate.** As on Indeed: `matchJob` before any press; a low score skips as `low_match:<score>`, an unscored job as
   `match_unscored`.
4. **Form.** Easy Apply is pressed after the step pause. Each step is read into fields; a field that already holds a value
   (LinkedIn fills contact details and answers given before) is left as it is; every other required field, and every optional
   choice the tiers can answer, becomes a `Question` and goes to the answer tiers. The answer is filled the way a person
   would: typed at the typing pace, an option chosen, a suggestion picked from a typeahead list. Then Next / Review is pressed.
   A step that comes back with an error on a field asks that question once more with the refused answer handed back
   (`rejected`), and ends the job as `fill_not_accepted` when it is refused again. A step that asks for a file the account
   does not already offer ends the job as `no_resume` or `needs_document`.
5. **Review.** The "Follow company" box is unticked unless `LINKEDIN_FOLLOW_COMPANIES=true`. A dry run stops here: the form
   is closed and discarded, and the job is recorded as `dry_run`. A live run presses Submit and waits for LinkedIn's own word
   that the application was sent; only that makes the record `applied`. No word in time is `no_outcome` with
   `submitAttempted`, counted against the caps and never tried again, after one look at the job page for an Applied mark.
6. **Leaving a form.** Any end before Submit closes the form and discards it, so no half-filled form stays open under the
   next job.

### 4.5 Stops

- LinkedIn's daily-limit message (on the job page or in the form): the job is recorded as refused, nothing sent, and the run
  stops with the message; a later run tries the job again.
- A check or a sign-in page: handed to the person once, then the job is tried again; a second check in a run ends it.
- The runner's own stops apply unchanged: failures in a row, the caps, Ctrl+C.

### 4.6 Dashboard

No new page. LinkedIn joins the site list, the site switch, the chips (short `Li`, a hue of its own), Health's commands and
settings facts, and the Skipped page's reasons. `npm run check-login:linkedin` and `npm run browser:linkedin` stay as they are.

## 5. Left to the builder

- The selectors, from the facts file (`2026-12-06-linkedin-jobs-facts.md`), which records what the read-only study of the
  owner's own pages showed. LinkedIn serves more than one build of these pages, so each thing is found by attributes and
  roles that every build studied has, with a fallback where the builds differ, and never by a generated class name.
- How the form's fields are read and filled, within section 4.4.

## 6. Verification

No test cases (the owner's rule). `npm run typecheck`, the contrast script for the dashboard, and capped live checks: every
apply invocation carries `DRY_RUN=true` and a cap of 1 itself, run from the main checkout with the worktree's code.
