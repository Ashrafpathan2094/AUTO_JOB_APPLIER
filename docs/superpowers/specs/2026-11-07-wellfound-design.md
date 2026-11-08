# Wellfound, the note the AI writes, all sites at once, and the links and emails in job descriptions: design

Date: 2026-11-07. From the owner's request of 2026-11-06 (22:1x IST), made while the Indeed portal was being finished: a plan,
then the build, without waiting for approvals, with questions kept for the end. Facts: `2026-11-07-wellfound-facts.md`.

## 1. Intent

In the owner's words: apply on Wellfound "same like indeed and naukri", with a third command, "so we can run all the scripts at
once and they will keep applying their own". Wellfound's application has no screening questions, "rather there is a description
box where we write something when applying": the AI writes that text for each job, "based on the job description", from the
resume and Wellfound's job description. Then, for every site the tool has, "look through the JD and if there are any links in it
we save that link in a new section ... in the dashboard which will show links taken from all of the Job descriptions", and the
same for "any emails in the JD", in another new section.

Why, as far as it shows: more applications with less hand work, each site running at the same time as the others; a note
written for each job rather than none or a stock one; and the leads a job description carries (an application form, a company
page, a recruiter's address) gathered in one place instead of lost in pages read once.

## 2. Goals

1. `npm run apply:wellfound` applies to Wellfound jobs the way the other two sites do: search, the job page, the application,
   records, caps, delays, a dry run by default, the Skipped page, and Wellfound on the dashboard's site switch.
2. For each Wellfound application, the AI writes the text of each box the startup asks for, from the owner's resume text and
   that job's description.
3. `npm run apply:all` starts every site's run at once; each run goes on by itself.
4. On every site, the links and the email addresses in each job description the tool reads are saved and shown on two new
   dashboard pages, Links and Emails.

## 3. Non-goals

- Wellfound's application statuses (a sync like Naukri's and Indeed's): later. The applications page was seen (facts section 5),
  so it is a small step when wanted.
- Writing to, or emailing, the addresses found. They are listed for the owner, who decides what to do with them.
- Reading the descriptions of jobs the tool does not open (company-site jobs left out at the search, excluded titles), and past
  jobs (their records keep only a 600-character excerpt).
- Uploading files or writing cover letters as files on any site.

## 4. Anti-goals (a failure even if it works)

- A note that claims anything the resume does not say, or reads as a template ("[Company]", "Dear Hiring Manager" on every job).
- A note, a log line, or an AI request that carries the owner's contact details, or the email addresses found in descriptions.
- Any way past a site's bot check: Wellfound is opened exactly as the other two are (`launchNaukri`), a check pauses for the
  owner, a second one in a run ends it, and nothing is ever ticked, solved, or hidden (the owner's rule; no stealth).
- One site's run disturbing another's: each keeps its own browser profile, run-in-progress file, and limits.

## 5. Constraints

The ones every part of this project keeps: no test files (verification is typecheck, scratch check scripts outside the repo,
headless dashboard walks, and capped live runs); no mention of AI or tooling in commits, comments, or docs; `.env`,
`profile/profile.yaml`, and `profile/resume.txt` are never read or printed by hand; the free AI providers only, through the
existing chain with its rests; the dashboard stays ASCII, 4.5:1 contrast, CSP `default-src 'self'`; a new site is dry by default.
Live runs from a worktree pass the main data folder (`DATA_DIR`); every test apply carries a dry run or a cap of one itself.

## 6. Part A: Wellfound as the third site

- **Site list:** `{ id: 'wellfound', name: 'Wellfound', short: 'W', defaultDailyCap: 20, syncs: false }` in
  `src/portals/sites.ts`. The dashboard's switch, chips, filters, and per-site counts take it from the list. Its browser profile
  is `data/wellfound/browser-profile` (`browserProfileDir`), where the owner is logged in.
- **Commands:** `apply:wellfound`, `check-login:wellfound`, `browser:wellfound`, through the existing `--portal` switch.
- **The owner's change (2026-11-07, evening):** the search and the application follow the owner's own way of using Wellfound:
  the jobs list at wellfound.com/jobs, with the search set on that page, and each job's Learn more popup, where the application
  form is (facts section 8). This replaced the first build's role pages (`/role/l/<role>/<place>`, `/role/r/<role>`) and job
  pages with their apply panel. The owner also decided that each site's search and filters are its own, with no line taken from
  another site's.
- **Settings (`WELLFOUND_*`):** no role, place, or remote lines: the search is the account's saved search on wellfound.com/jobs.
  `WELLFOUND_MAX_PAGES` (10) is how many loads of the list are read, the first and one per scroll for more. The job age, years,
  job types, remote places, and the three exclusion lists are Wellfound's own (empty stays empty; nothing comes from the
  `NAUKRI_*` lines). `WELLFOUND_DRY_RUN` (true), `WELLFOUND_MAX_APPLICATIONS_PER_RUN` (10),
  `WELLFOUND_MAX_APPLICATIONS_PER_DAY` (20; Wellfound's own limit is unknown), `WELLFOUND_MIN_DELAY_MS` and
  `WELLFOUND_MAX_DELAY_MS` (10000, 25000), `WELLFOUND_STEP_DELAY_MIN_MS` and `_MAX_MS` (3000, 8000, the pause before Learn more
  and before the form's Apply).
- **Sort:** the list's "Sort by" is set to `WELLFOUND_SORT` (`most_recent`, the owner's decision of 2026-11-08; or
  `recommended`, `last_active`) each time the list loads, since Wellfound keeps no choice: at the start, and again before a
  list loaded anew mid-run (a popup by address, a new login) is scrolled back. A control that cannot be found leaves the
  list in its own order, with a warning.
- **Search:** wellfound.com/jobs, which opens on the account's saved search. The jobs are the list's rows in its order: each
  `/jobs/<id>-<slug>` link in a `StartupResult` card (its text the title, the card's h2 the company), with the page's Apollo data
  over it (`JobListingSearchResult`: type, places, `liveStartAt`, pay, `currentUserApplied`; the company from the
  `StartupSearchResult` whose `highlightedJobListings` names the job). When the jobs on the page run out, the list is scrolled to
  its foot for more (14 startups a load), up to `WELLFOUND_MAX_PAGES` loads; the search scrolls only when the run still wants
  jobs. A job seen twice is handed over once. A list that shows "0 results" ends the search with a line asking the owner to set
  the search on that page. The title filters and company exclusions apply as on the other sites.
- **What the search leaves out** (before any popup is opened):
  - a job Wellfound says the account applied to (`currentUserApplied`), or that the applications page lists;
  - a job posted longer ago than `WELLFOUND_JOB_AGE_DAYS` days (`liveStartAt` is in Unix seconds);
  - a job type outside `WELLFOUND_JOB_TYPES` (default `full-time,contract`; `full-time` and `full_time` both match; internships
    and co-founder posts are left out by default);
  - only when the owner names places in `WELLFOUND_REMOTE_PLACES`: a remote job whose accepted places
    (`acceptedRemoteLocationNames`) name none of them, when that list is not empty. Left empty, the default, remote jobs are
    kept wherever they hire, in India or not (the owner's decision, 2026-11-07).
  One log line counts the jobs read, those applied to already, and those left out by reason, written once however the search
  ends (the list running out, the run's cap, an error). Left-out jobs are not recorded: like a title the filters exclude, they
  were never taken up.
- **The popup:** Learn more in the job's own row opens it (a job whose card is no longer on the page, after a reload, is opened by
  the list's address with `?job_listing_slug=<id>-<slug>`, which opens the same popup). The popup must be for the job (its h1 is
  the job's title), else the job fails as `unknown_step` with a copy and nothing touched. Its record (`JobListing:<id>`, which
  arrives with the popup) gives the description (`description`, `descriptionHtml`) and decides, before anything is filled:
  `currentUserApplied` or `currentUserHeldApplication`: `already_applied`; `live: false`, a closed posting the list still showed
  (its popup has no description and no form): `no_apply_button`; an `offsiteListingUrl`: `external_apply`; a
  `yearsExperienceMin` above `WELLFOUND_MAX_YEARS_REQUIRED` (empty: the resume text's years, else the profile's): `too_senior`;
  `aiAssessmentRequired`: `ai_assessment`. Each closes the popup with nothing sent.
- **The application:** the popup's form. A box whose label asks an open question (why this company, tell us about yourself,
  anything that is not a short fact) gets the AI's note (Part B). A box whose label asks for a short fact (a link, GitHub,
  portfolio, LinkedIn, salary or CTC, notice period, years, a number, a date, a city) is an ordinary text question, and goes
  through the answer pipeline as on Indeed: the profile rules first, then saved answers, the AI, a guess. The owner's own links
  in the resume text may be given when a box asks for them; email addresses and phone numbers never come from the AI. Any other
  field goes through the pipeline too. A file input that is required skips the job as `needs_document`. Every box typed in is
  read back; one that holds less or other than what was typed (a length limit) fails the job as `unknown_step` with nothing
  sent. Anything the tool cannot place: the page is saved to `data/wellfound/captures/` and the job fails as `unknown_step`. A
  dry run fills the form, reads it back, records the note, and closes the popup (Escape, else its close button). A live run
  presses the form's own submit button ("Apply", `JobDescriptionSlideIn--SubmitButton`), never the popup's other Apply buttons,
  and then only watches: the job's record turning `currentUserHeldApplication` or `currentUserApplied`, an Undo button, or a
  status message that confirms it is applied; an alert that reads as a refusal with Apply still there is refused (not counted);
  anything else in 30 seconds is an unknown outcome, counted toward the limits and never tried again, as on the other sites.
  The popup is closed and the run goes on down the list. A tab the job opened is closed.
- **Checks:** a Cloudflare page, a Turnstile box, or a reCAPTCHA box in the popup is a check: the run pauses for the owner on a
  whole-page check, a box in the popup leaves the job unsent (as on Indeed), and a second check in a run ends the run.

## 7. Part B: the note the AI writes

- **Input:** the resume text the AI already reads (contacts removed), the job's title, company, and description (email
  addresses and phone numbers removed first, `redactContacts`), and the box's label (the startup's question) and its
  `maxlength` when it has one.
- **What it asks for:** plain text in the first person that answers the box's question; 70 to 150 words; two or three specific
  points where the resume meets what the description asks; interest in the role drawn from what the description says, nothing
  invented; no salary, notice period, links, or contact details unless the question asks; no placeholders, no greeting to a person
  the description does not name, no sign-off with a name (Wellfound shows the sender's profile).
- **Checks before it is used:** 40 to 200 words and within the box's `maxlength`; no brackets, braces, or angle brackets left; no
  email address, phone number, or link; not the same text as an earlier note. A note that fails is asked for once more with the
  reason; a second failure, or no provider answering, skips the job as `no_note`, which a later run tries again.
- **Records:** a note is the answer to its box's question, so it is recorded like every other answer (`qa-log.jsonl`, with the
  application, run, provider, and model), with its own source, `note`. The application's details show it with the other
  questions and answers, marked as written for this job. Like a guess, a note is never cached, never handed to another job, and
  never suggested as a rule, so a second job asking "What interests you about working for this company?" gets a note of its
  own. The note writer is not one of the answer tiers: Wellfound's portal calls it for each box, and the rest of the panel's
  fields go through the tiers.

## 8. Part C: every site at once

`npm run apply:all` starts one new console window per site in the site list, titled with the site's name, each running that
site's own `npm run apply:<site>`, on Windows (the owner's system). Each window is a full run with its own prompts, so a login or a
check on one site is dealt with in that window while the others go on; a site already running is refused by its own window, as
today. On other systems the command prints the commands to run in separate terminals. The windows are started and left: the
command itself ends at once.

## 9. Part D: links and email addresses in job descriptions

- **Where the descriptions come from:** Naukri's job details reply (its full `description` HTML, read where the 600-character
  excerpt is made); Indeed's job page, read before Apply now (what follows the "Job description" heading,
  `[data-testid="vj-job-description-heading"]`, seen 2026-11-07); Wellfound's `description` (markdown) and `descriptionHtml`
  from the job's own record, which arrives with its popup (since the owner's change of 2026-11-07). Every job the tool takes up counts, whatever its outcome (an applied job, a
  company-site job, an already applied one).
- **Links:** every http or https address in the description's links and in its text (and `www.` text, read as https), with
  trailing punctuation trimmed and the link's own text kept when it has one. Left out: the three job sites' own addresses and
  their asset hosts, images and other files of the page itself, and `mailto:` links (their addresses go to Emails).
- **Emails:** every address in the text and in `mailto:` links, in lower case, with placeholder ones (example.com, domain.com,
  email.com, test.com, and names like yourname or xyz) left out.
- **Store:** `data/jd-contacts.jsonl`, one line per site, job, kind, and value, written the first time that pair is seen: kind
  (`link` or `email`), value, the link's text, site, job id, title, company, the application id, and when. Never sent to an AI
  service; the log says how many were found, never what.
- **Dashboard:** two pages in the sidebar, Links and Emails. Each lists one row per address with how many jobs carried it, the
  jobs (title, company, site chip; a click opens the application's details), when it was first seen, and a copy button; a link
  opens in a new tab with no referrer, an address as `mailto:`. The site switch, the date range (by first seen), and a search apply;
  Export gives a CSV.

## 10. Order of the build

| Phase | What | How it is checked |
| --- | --- | --- |
| 0 | The Wellfound study (done 2026-11-07, facts file) | - |
| 1 | Wellfound as a site: list entry, settings, commands, profile, the dashboard switch | Typecheck; `check-login:wellfound`; a walk |
| 2 | Search (role pages), job page states, descriptions | A dry run lists jobs; Skipped shows company-site ones |
| 3 | The note writer and the panel up to Send, dry run | Dry runs on five jobs; notes in qa-log.jsonl and on the details panel; nothing sent |
| 4 | Live, cap 1, then the confirmation's markup into the facts | The application on Wellfound's applications page and the dashboard |
| 5 | Links and emails: the extractor, the three sites' hooks, the store, the API, two pages | Scratch checks on the extractor; walks; a dry run's descriptions |
| 6 | `apply:all` | Three windows start and run (dry) |

## 11. The calls made here (the owner can change any)

1. The note: 70 to 150 words, first person, answering the startup's question, no sign-off with a name; checked before use.
2. No note means no application (`no_note`, tried again later), rather than an empty or stock note.
3. Wellfound's caps and delays (10 a run, 20 a day, 10 to 25 seconds between jobs, 3 to 8 seconds between presses) until its
   limits are known.
4. The search: the owner decided on 2026-11-07 that it is the jobs list at wellfound.com/jobs with the search set on that page,
   and the application is made in each job's Learn more popup, replacing the first call (role pages from the keywords and
   places, not the preference feed). Each site's search and filters are its own, with no line taken from another site's.
5. `apply:all` opens one window per site on Windows and ends at once.
6. The job sites' own links are left out; only the descriptions of jobs the tool opens are read; no backfill from old records.
7. A box (Turnstile or reCAPTCHA) in Wellfound's panel leaves the job unsent, as on Indeed; nothing is ever ticked.
8. The search leaves out jobs older than the job age and of other job types than full-time and contract, and the popup skips
   jobs needing more years than the owner has (section 6), each with a `WELLFOUND_*` setting. Remote jobs are kept wherever they hire: the owner
   decided on 2026-11-07 that remote jobs are applied to outside India too, replacing the first call (remote jobs closed to
   India and the owner's places left out). `WELLFOUND_REMOTE_PLACES` narrows them only when set.
9. Only open questions get a written note; short-fact boxes (links, salary, notice, numbers) go through the rules and the
   answer pipeline; the owner's own links from the resume may be given when asked for.
10. A job whose record says `aiAssessmentRequired` is skipped as `ai_assessment` with nothing sent (the popup's record says so,
    which the first build's job page did not).
