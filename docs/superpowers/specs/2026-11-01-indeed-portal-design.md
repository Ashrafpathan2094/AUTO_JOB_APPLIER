# Indeed portal: design and plan

Status: draft for the owner's review. No code is written until the owner approves it. Date: 2026-11-01.

## 1. Goal

Apply to "Easily apply" jobs on Indeed the way the tool applies on Naukri: search with the owner's settings, open each matching
job, fill Indeed's application form, and answer the employer's questions through the same answer pipeline Naukri uses. The
dashboard shows both sites side by side.

Success looks like this: `npm run apply:naukri` and `npm run apply:indeed` each run one site, and the two can run at once in two
terminals; Indeed applications, skips, answers, and runs appear
on the dashboard with a site label; a question answered once on either site is reused on the other; nothing about Naukri changes.

Out of scope for now: jobs that apply on the employer's own site (they are listed on the Skipped page, as on Naukri), cover-letter
writing, resume upload, and any other Indeed product (Indeed Assessments, Indeed Messages).

## 2. What carries over unchanged

Everything below the portal boundary is already site-neutral and is reused as it is:

- **The answer pipeline.** Profile rules, then saved answers, then the AI, then a guess (`GUESS_UNKNOWN_ANSWERS`). The same
  `Question` model (text, type, options, required) and the same answer sources, logs, and confidence rules.
- **Saved answers are shared across sites.** The cache is keyed by the question's wording, type, and options, not by the site, so
  an answer given on Naukri is reused for the same question on Indeed, and the other way round. One gap: Naukri guesses a number
  box from words in the question, while Indeed's inputs say their own type, so one question can be `text` on one site and
  `number` on the other. The cache lookup gains a fallback for that pair only: when no saved answer has the exact key, it tries the
  same wording with the other of the two types, and reuses the answer only if it fits (digits for a number box). Existing keys do
  not change.
- **The resume text and the profile.** The AI reads `profile/resume.txt` (or `profile/profile.yaml`) for both sites. The rules in
  `defaultAnswers` apply to both.
- **The runner.** The run loop, caps, exclusions, the per-job record, the run log, the heartbeat, Ctrl+C handling, the
  "never retry an unknown outcome" rule, and recording each skipped job once for the Skipped page.
- **Records.** Every record already carries `portal` (the type already lists `naukri | indeed | wellfound`).
- **The dashboard's pages,** with the changes in section 8.

## 3. What Indeed needs that is new

A new module, `src/portals/indeed/`, beside `src/portals/naukri/`, implementing the existing `Portal` interface:

| Piece | Naukri file it mirrors | Job on Indeed |
| --- | --- | --- |
| `session.ts` | `naukri/session.ts` | Open the saved Indeed browser profile, tell whether it is logged in, wait for the owner to log in or pass a check. |
| `search.ts` | `naukri/search.ts` | Build result-page addresses, read the jobs on each page, keep Easily-apply jobs, hand company-site jobs to the runner. |
| `page-state.ts` | `naukri/page-state.ts` | On a job page: Apply now, Apply on company site, already applied, or no apply button. |
| `apply-form.ts` | `naukri/questionnaire.ts` | Walk Indeed's multi-step application form, read and answer each question, continue, review, submit. |
| `selectors.ts` | `naukri/selectors.ts` | Every selector and text marker, each marked confirmed or hypothesis, as Naukri's file does. |
| `indeed-portal.ts` | `naukri/naukri-portal.ts` | Tie the pieces together behind `Portal`. |
| `status-sync.ts` (phase 6) | `naukri/history.ts` | Read the Applied tab of Indeed's My jobs page for statuses. |
| `scripts/indeed-spike.ts` | `scripts/naukri-spike.ts` | Save page copies and data shapes for study (phase 0). |

One more shared piece, so a third site is cheap later: a **site list**, `src/portals/sites.ts`, with one entry per site: its id,
its name, a short label for chips, a colour, its default daily cap, and how its status words map to stages. The commands, the
settings, and the dashboard's site switch, labels, filters, and run indicators all read this list. Wellfound, which the owner plans
to add later, then needs its own portal module, its settings, and one entry here, and the dashboard shows it without page changes.

## 4. How Indeed works: what is confirmed and what is not

Confirmed by Indeed's own help pages:

- The application starts with **Apply now** on the job. Indeed may first ask the applicant to verify a phone number.
- The applicant reuses the resume on their Indeed profile or uploads another file.
- **Employer questions** must be answered before the applicant can continue.
- A **review** step comes before **submit**. An application can also be saved as a draft. After submitting, an on-screen
  confirmation appears and an email is sent.
- Applications are tracked on **My jobs, Applied tab**. Statuses set by employers: Application viewed, Not selected by employer,
  Interviewing, Offer received, Hired.
- Jobs that apply on the employer's own site get no Indeed confirmation.

Seen only in third-party scraper documentation, so treated as likely, not confirmed:

- Indeed's search data carries a job key (`jobKey`, also seen as `jk` in job addresses) and an `indeedApplyEnabled` flag per job,
  which tells Easily-apply jobs from company-site ones before any job page is opened.

Not confirmed anywhere, to be found in phase 0 before any code depends on it:

- The address code of the "Easily apply" search filter (`sc=0kf:attr(...)`; memory suggests `DSQF7`, unconfirmed).
- How many jobs a result page holds and how the next page is addressed (`start=`).
- Where the page keeps its job data (an embedded JSON block or the job cards themselves) and the exact fields.
- The selectors of the Apply buttons, the "applied" marker, the logged-in marker, and Indeed's check pages.
- The structure of the application form: its step kinds, how a question, its type, its options, and "required" are marked, how
  validation errors show, and what the confirmation page looks like.
- Whether stopping a dry run at the review step leaves a draft in the owner's My jobs.

Indeed sits behind Cloudflare's bot checks, by third-party reports. Cloudflare's own guidance is not to use automation frameworks or
stealth tricks against them. This design does neither (section 7).

## 5. Running the sites: one site per run, both at once in two terminals

Owner's decision, 2026-11-01: each run is for one site, and the owner can run Naukri in one terminal and Indeed in another at the
same time.

- **Commands.** `npm run apply:naukri` and `npm run apply:indeed` each run one site. `npm run apply` keeps running Naukri, as
  today. The long form is `npm run apply -- --portal indeed`. The same goes for `check-login` (`check-login:indeed`) and, in phase
  6, `sync`. `npm run spike:indeed` is the phase 0 study. `test-ai` and `dashboard` need no site.
- **Separate browser profiles.** Naukri keeps `data/browser-profile/` (unchanged). Indeed uses `data/indeed/browser-profile/`, with
  its own `data/indeed/captures/`. Screenshots stay in `data/screenshots/` with the site in the file name. Two browsers, one per
  site, can be open at once.
- **One run per site at a time.** Each site has its own run-in-progress file (`data/run-state-naukri.json`,
  `data/run-state-indeed.json`), which replaces today's single `data/run-state.json`. A second run of a site that is already
  running refuses to start and says which run is going, since two runs cannot share one browser profile. The dashboard reads both
  files.
- **Shared files stay safe with two writers.** The record files (`applications.jsonl`, `qa-log.jsonl`, `runs.jsonl`,
  `annotations.jsonl`) take one appended line per write, as now. `ai-state.json` is today rewritten whole by each process, so two
  runs would overwrite each other's rate-limit notes; it is changed to re-read the file and merge the provider entries it changed
  just before each write.
- **No limit spans the two sites.** By the owner's decision, the company limit counts each site on its own, and a job applied to on
  one site is not skipped on the other. Each run counts only its own site's records, so the two runs never depend on each other's
  counts.
- **The AI services are shared.** Two runs ask the same free AI accounts, so rate limits come sooner. The provider chain already
  rests a service and moves to the next one, and the merged `ai-state.json` lets both runs see a rest.
- **Syncs.** A Naukri run's closing sync uses Naukri's browser and does not touch Indeed's. The dashboard's Sync button refuses a
  site only while that site is running.

## 6. Settings

New lines in `.env`. The first build had each `INDEED_*` search line fall back to its `NAUKRI_*` twin when left empty; on
2026-11-07 the owner decided that each site's search and filters are its own, so an `INDEED_*` line left empty now stays empty
(`INDEED_KEYWORDS` is required for an Indeed run) and the defaults below that name a `NAUKRI_*` line are gone.

| Setting | Default | Meaning |
| --- | --- | --- |
| `INDEED_DOMAIN` | `in.indeed.com` | The Indeed site of the owner's account. |
| `INDEED_KEYWORDS` | `NAUKRI_KEYWORDS` | Job titles to search for. |
| `INDEED_LOCATIONS` | `NAUKRI_LOCATIONS` | Cities, and `remote`. Indeed searches one place at a time, so each is its own search; `remote` uses Indeed's remote filter. |
| `INDEED_JOB_AGE_DAYS` | `NAUKRI_JOB_AGE_DAYS` | Indeed offers 1, 3, 7, and 14 days; other values round up to the next. |
| `INDEED_MAX_PAGES` | 3 | Result pages per keyword and place. |
| `INDEED_EXCLUDE_TITLE_KEYWORDS`, `INDEED_REQUIRE_TITLE_KEYWORDS`, `INDEED_EXCLUDE_COMPANIES` | the `NAUKRI_*` ones | As on Naukri. |
| `INDEED_LIST_COMPANY_SITE_JOBS` | true | Search without Indeed's Easily-apply filter, so company-site jobs are listed on the Skipped page. `false` searches with the filter, which reaches more Easily-apply jobs per page. Applies only if phase 0 finds the per-job Easily-apply flag; without it the filter is always used. |
| `INDEED_DRY_RUN` | true | Indeed alone stays in dry run until this is set to `false`, whatever `DRY_RUN` says. Indeed is dry when either line says so. |
| `INDEED_MAX_APPLICATIONS_PER_RUN` | 10 | An Indeed run stops after this many applications. |
| `INDEED_MAX_APPLICATIONS_PER_DAY` | 25 | Indeed applications per calendar day, in India time. Indeed's real limit is unknown; phase 0 looks for it, and the default stays low until then. |
| `INDEED_MIN_DELAY_MS`, `INDEED_MAX_DELAY_MS` | 8000, 20000 | The random pause between two Indeed jobs. |

Naukri keeps its own lines, including `NAUKRI_MAX_APPLICATIONS_PER_DAY` (default 50, Naukri's own daily limit), which another piece
of work added on 2026-11-01 after runs hit that limit. `MAX_APPLICATIONS_PER_COMPANY` stays one line, but each site counts its own
applications against it. `HEADLESS`, the AI settings, and the answer settings stay shared. The shared `DRY_RUN` still turns every
site's dry run on.

## 7. The Indeed flow, step by step

### 7.1 Session

The tool opens the saved Indeed profile in a visible browser. If it is logged out, it opens Indeed's sign-in page and waits: the
owner logs in (email code, password, or Google) and presses Enter, as with Naukri. If Indeed shows a check ("verify you are human"),
the run pauses with a message, the owner passes it in the window, and presses Enter. The tool never solves a check itself, never
uses stealth plugins, fingerprint changes, proxies, or solving services, and stops the run when checks keep coming back (a second
check within one run ends it, so the owner can try later).

### 7.2 Search

For each keyword and place: open the result page for the newest jobs within the job age, read the jobs (from the page's data if
phase 0 finds it, from the job cards otherwise), and keep the job key, title, company, place, salary text, posting age, and the
Easily-apply flag. Easily-apply jobs go to the runner. With `INDEED_LIST_COMPANY_SITE_JOBS=true` the search runs without the
Easily-apply filter, and company-site jobs are recorded once each as skipped `external_apply`, so the Skipped page lists them with
their link, exactly as on Naukri. With `false`, or when the per-job flag does not exist, the search uses the filter and lists no
company-site jobs. Pages continue until `INDEED_MAX_PAGES` or an empty page. Jobs are de-duplicated across keywords and places.

### 7.3 The job page

Before applying, the job page is read: **Apply now** goes on; **Apply on company site** is skipped as `external_apply`; an
"applied" marker is skipped as `already_applied`; no apply button is skipped as `no_apply_button`. These are the same reasons the
Skipped page already explains.

### 7.4 The application form

Indeed's form is a series of steps, each with a Continue button, unlike Naukri's chat drawer that asks one question at a time.
The form engine loops: read the step, act on it, press Continue, and read what comes next.

| Step kind | What the tool does |
| --- | --- |
| Phone verification | Pause for the owner once, as for a check. |
| Contact details | Leave what Indeed filled from the profile. A required empty field is filled from `profile/profile.yaml`, never from the AI. |
| Resume | Keep the resume already chosen from the Indeed profile. If none is chosen, skip the job as `no_resume` and tell the owner to add a resume to Indeed. Nothing is uploaded. |
| Relevant experience | Keep what Indeed filled. A required empty field takes the current title and company from the resume text or profile. |
| Employer questions | Read every question on the step and answer it through the shared pipeline (section 7.5). |
| Supporting documents, cover letter | Leave optional ones empty. A required one skips the job as `needs_document`, listed on the Skipped page. |
| Review | In a dry run, stop here without submitting. Otherwise press Submit. |
| Confirmation | Record the application as applied. |
| Anything else | Save a copy of the step to `data/indeed/captures/` and stop the job as failed, so the step can be studied. |

A question is read from its label or legend, its input, its options, and its required marker:

| Indeed input | Question type |
| --- | --- |
| Radio buttons | `single` |
| Checkboxes | `multi` |
| Drop-down list | `select` |
| Number box | `number` (from the input's own type, more reliable than Naukri's word guess) |
| Text box, text area | `text` |
| Date box | `date`, in the format the input takes |

After Continue, a field Indeed marks as an error is answered once more, with the rejected answer kept out of the cache, as on
Naukri; a second rejection fails the job as `fill_not_accepted`. A form that redirects to an employer's site partway is skipped as
`external_apply`.

### 7.5 Answers

- **Required questions** go through the whole pipeline: rules, saved answers, AI, guess.
- **Optional questions** are answered only from rules or saved answers, never by the AI or a guess, so no AI call or random answer
  is spent on them. Left empty otherwise.
- **Contact details** (name, email, phone, city) are filled only from `profile/profile.yaml`. They are never sent to an AI service,
  the same rule as today.
- Every answer is logged with its source, as on Naukri, and recorded in `data/qa-log.jsonl` with the Indeed application's id.

### 7.6 Dry run and live run

- **Dry run** (`INDEED_DRY_RUN=true`, the default, or `DRY_RUN=true`): the tool fills every step and stops at review, so a dry run
  on Indeed tests the whole form, unlike Naukri's, which stops before the questions. The job is recorded as skipped `dry_run`, and
  its answers are recorded, so later runs can reuse good ones. Phase 0 checks whether Indeed keeps such an unfinished application
  as a draft.
- **Live run:** Submit, then wait for the confirmation. No confirmation seen: the job is an unknown outcome, counted toward the cap,
  never retried, and listed under Needs attention, as on Naukri.
- **A refusal** (a message that the application cannot be taken, such as a daily limit) uses the refusal outcome added for Naukri
  on 2026-11-01 (main at 44bfc60): the job is recorded as failed with its own reason and no submit attempt, so it stays
  retryable. One refusal can be about that job alone, so it does not stop the run and does not count as a consecutive failure;
  the second refusal in a row, counted since the last application that went through, stops the run, since the site then refuses
  everything.
- **Caps:** an Indeed run stops at `INDEED_MAX_APPLICATIONS_PER_RUN`, and no run starts past `INDEED_MAX_APPLICATIONS_PER_DAY` for
  the day, counted from the records as Naukri's daily cap is.

## 8. The dashboard

The dashboard gains a site dimension everywhere it lists applications, and stays Naukri-only where only Naukri has the data.

### 8.1 Data model

- **Site on every row.** Rows already carry `portal`; it is shown and filterable.
- **A site-neutral status.** Rows gain a `status` block (site, status text, time, history) that Naukri and later Indeed both fill.
  Naukri-only extras (match score, applicants, matched parts of the profile) stay in the existing `naukri` block. Stages read the
  neutral block.
- **Indeed statuses map to stages:** Application viewed to Viewed, Not selected by employer to Rejected, Interviewing to Interview,
  Offer received and Hired to Offer.
- **"Naukri only" becomes "Outside the tool".** The kind means "the site lists an application the tool did not make", for either
  site. Its internal name becomes `site_only`; old links with `naukri_only` keep working.
- **Notes keyed by site and job.** Notes, stars, stages, and Mark applied are kept per site and job id, so two sites can never share
  a note. Existing lines, which have no site, count as Naukri.
- **Company limit per site.** `MAX_APPLICATIONS_PER_COMPANY` counts each site's applications on their own (owner's decision).

### 8.2 One site switch, always in view

The owner asked for clear options to see every site together or each one alone. A **Site** switch sits in the top bar beside the
date range, as a row of buttons, not a menu: **All**, **Naukri**, **Indeed**, each with its application count, so the current
choice is visible on every page. It is remembered, kept in the address like the date range (`site=indeed`), so a bookmark or a
shared link opens the same view, and Back and Forward step through it. It applies to every page that lists applications. Pages that
do not split by site say so in a muted line, as they do for the range. Each site has its own colour and short label, used the same
way on rows, cards, chips, and chart series, so Naukri and Indeed are told apart at a glance even under All. The buttons come from
the site list, so Wellfound appears as a fourth button when it is added.

### 8.3 Page by page

| Page | Change |
| --- | --- |
| Top bar | The site switch. The run indicator shows each running site on its own, such as "Naukri running, 3 applied" and "Indeed running, 1 applied", since both can run at once. |
| Sidebar | Counts follow the site switch. |
| Overview | Figures, charts, funnel, and Needs attention follow the switch. A small line per site shows today's applications against its daily cap, such as "Naukri 50 of 50 today, Indeed 3 of 25", so the owner sees when a site is done for the day. Indeed's recruiter actions and response rate fill in once phase 6 reads its statuses; until then Indeed applications count as applied with no status. |
| Applications | A Site column with a short label and a Site filter. "Naukri status" becomes "Site status". The match score column shows Naukri's score and a dash for Indeed. The kind filter says "Outside the tool". The CSV gains a site column. |
| Skipped | A Site label and filter. The Open link goes to the job on its own site. New reasons in the reason list: Needs a document, No resume on Indeed. Pending and Applied stay local-only, as decided on 2026-11-01. |
| Pipeline | A site label on each card. Indeed cards move with Indeed's statuses after phase 6. |
| Companies | One row per company across both sites, with counts per site (for example "Naukri 2, Indeed 1"). The limit applies to each site on its own, so the Cap column says which site has reached it. |
| Answers | Unchanged, since answers are shared. Each group shows the sites it was asked on. Rules apply to both sites. |
| Runs | A Site column. A run's details show that site's search settings and caps, including the daily cap, and a run stopped by a daily cap or a refusal says so. |
| Visibility | Stays Naukri's profile performance, titled so, with a note that Indeed has no such data. The site switch does not apply. |
| Health | Settings per site, the last sync per site, whether each site's saved browser profile exists, and whether a run of each site is going now. |
| Detail panel | A site label in the header. "Open on Naukri" or "Open on Indeed". Site-specific facts: Naukri's match and applicants, Indeed's Easily-apply mark and salary text. The timeline names the site. |
| Sync button | Syncs Naukri now. With phase 6, a small menu: Naukri, Indeed, or both. A site's sync is refused only while that site is running. |

### 8.4 How the dashboard work is checked

The headless walk scripts used for the redesign run on the owner's real data (Naukri only) and on a scratch copy with synthetic
Indeed rows, in both themes, with no overflow at 1280 and 1000 pixels and no console errors. The scratch copy is deleted after.

## 9. Safety and limits

- A visible browser with the owner's own saved login, and the owner in the loop for logins, phone checks, and bot checks.
- No bypassing of bot checks of any kind. Indeed is opened exactly the way Naukri is: the same Playwright browser, visible, with a
  saved profile and no changed flags. If Indeed keeps refusing that browser, the Indeed portal is not workable; phase 0 or 3
  reports it to the owner and the work stops there. No other browser, setting, or trick is tried to get past it.
- Modest volume: the first live runs are capped at 1, then 5. A suggested starting cap for Indeed is 10 per run.
- Dry runs first, as on Naukri; Indeed's dry run covers the whole form.

## 10. Risks

| Risk | Effect | What reduces it |
| --- | --- | --- |
| Indeed's bot checks block automated runs | The portal cannot run unattended | Phase 0 shows this early; the owner passes occasional checks; a run stops after a repeated check |
| Indeed restricts accounts that apply a lot | The owner's Indeed account is limited | Indeed's own low caps and longer random delays, and its daily cap |
| Employers' question pages vary | Some jobs fail on unseen steps | Captures of unseen steps, selectors refined from them |
| An Easily-apply job leaves for an employer site | A wasted visit | Detected and skipped as `external_apply` |
| Dry runs leave drafts on Indeed | Clutter in My jobs | Checked in phase 0; the plan adapts (leave or discard) |
| Indeed changes its pages | Runs fail | Selectors in one file, marked confirmed or hypothesis; `npm run spike:indeed` to re-study |
| Two runs at once share the free AI accounts | Rate limits come sooner, more questions fall to the next service or a guess | The merged `ai-state.json`, so both runs see a service's rest; Indeed's lower cap |
| Two runs at once write the same files | A lost update | One appended line per record write; `ai-state.json` merged before each write; one run per site, enforced |

## 11. Phases, and how each is checked

Each phase is verified on the owner's machine before the next starts, with typecheck plus capped live runs, as the project does.

| Phase | What is built | Check |
| --- | --- | --- |
| 0. Study (no applying) | `npm run spike:indeed`. The owner logs in to Indeed in the tool's browser. Captured: search data and paging, the Easily-apply flag and filter, job page variants, the form steps of 3 to 5 jobs up to review without submitting, My jobs. A facts file records selectors and data shapes, with no personal data. | Go or no-go: a visible logged-in browser can search and open the form. |
| 1. Several sites, Naukri unchanged | The site list, `--portal` and the `apply:naukri`, `apply:indeed`, and `check-login:indeed` commands, the Indeed settings with fallbacks (including `INDEED_DRY_RUN`, its caps, and its delays), per-site data folders, a run-in-progress file per site that also stops a second run of the same site, `ai-state.json` merged before each write, notes keyed by site, the company limit counted per site, the runner reading each site's own search settings and caps, and the cache's number-or-text fallback. The runner's daily-cap pieces become per site: the day function (now Naukri's India-time day, private to the runner), the daily cap (now always read from Naukri's settings), the stop messages (now worded for Naukri), and the run log's daily cap (now always Naukri's). | Typecheck; a Naukri dry run behaves exactly as before. |
| 2. Dashboard groundwork | The site switch with its counts, site colours and labels, site filters, the site-neutral kind (Outside the tool), a run indicator per running site, Sync refused per site, Health per site, Visibility titled Naukri. | Walk scripts on real data and on a scratch copy with synthetic Indeed rows. |
| 3. Indeed login and search | `check-login:indeed`, search, the Easily-apply filter, company-site jobs recorded once, job page states. | An Indeed dry run lists jobs, and the Skipped page shows Indeed's company-site jobs. |
| 4. Indeed form, dry run | The step loop, the question reader for every input kind, the shared answer pipeline, validation retries, contact, resume, and experience steps, stop at review. | Dry runs on 5 or more jobs; their questions on the Answers page; nothing submitted. |
| 5. Live applications | Submit, the confirmation, unknown outcomes, refusals, captures. The owner sets `INDEED_DRY_RUN=false` and `INDEED_MAX_APPLICATIONS_PER_RUN=1` for the first live run, then 5, then 10. | The applications appear on Indeed's My jobs and on the dashboard. |
| 6. Indeed statuses | Read My jobs, map statuses to stages, the rows' site-neutral status block (only Naukri has statuses before this phase), Sync for Indeed. | After a sync, Indeed applications show their statuses and stages. |

Phases 1 and 2 can be built before phase 0 ends, since they do not depend on Indeed's pages. Phases 3 to 6 wait for phase 0's facts.
Phase 1 builds on the Naukri daily-cap and refusal work of 2026-11-01, which is on main since 44bfc60: the refusal outcome, the
daily count from the records (`appliedCountsByDay`), and the daily cap shown on the Runs page.

## 12. Decisions

The owner approved this plan on 2026-11-01 and decided items 3, 4, 5, and 8. The rest are the draft's choices; the owner can change
any of them.

1. Indeed India, `in.indeed.com`, changeable with `INDEED_DOMAIN`.
2. Indeed's search lines fall back to Naukri's when left empty. Replaced by the owner on 2026-11-07: each site's search and
   filters are its own.
3. Each run is for one site (`npm run apply:naukri`, `npm run apply:indeed`), and both can run at once in two terminals. A second
   run of a site that is already running refuses to start. Owner's decision.
4. The company limit counts each site on its own. Owner's decision.
5. A job applied to on one site is not skipped on the other. Owner's decision.
6. Optional questions are answered only from rules or saved answers.
7. Contact details come only from `profile/profile.yaml` and never reach an AI service.
8. The resume on the Indeed profile is used; nothing is uploaded. The owner confirmed the account is on `in.indeed.com` with a
   resume on its profile.
9. A job that requires a document is skipped as `needs_document` and listed on the Skipped page.
10. Indeed's dry run fills the whole form and stops at review.
11. No bypassing of bot checks; the run pauses for the owner, and stops after a repeated check. Indeed is opened exactly as Naukri
    is; if Indeed blocks that, the work stops and the owner is told.
12. The dashboard gets one Site switch, always in view as buttons with counts, with a colour and label per site; Visibility stays
    Naukri-only; the Overview shows today's count against each site's cap.
13. Indeed has its own dry-run switch, on by default, and its own caps and delays, so a live Naukri setup never makes a live Indeed
    run by accident.
14. Indeed's company-site jobs are listed on the Skipped page, as Naukri's are, when Indeed marks them; one line turns that off.
15. Saved answers are reused across sites for the same question, with a fallback between number and text boxes only.
16. A site list drives the commands, settings, and dashboard, so Wellfound can be added later with its own module, its settings,
    and one list entry.

## 13. The owner's answers (2026-11-01)

1. The Indeed account is on `in.indeed.com`, with a resume on its profile.
2. The company limit counts each site on its own.
3. A job applied to on one site is not skipped on the other.
4. The owner will log in to Indeed in the tool's browser for phase 0 and stay near it to pass any check.
5. Each run is for one site, and Naukri and Indeed can run at once in two terminals.
6. The dashboard must make it clear whether all sites or one site is shown. Wellfound comes later.

## Sources

- Indeed Help Center, applying for a job on Indeed: https://in.indeed.com/help/job-seekers/articles/204652920-applying-for-a-job-on-indeed
- Indeed Help Center, My jobs and applied-job statuses: https://in.indeed.com/help/job-seekers/articles/4412589551757-my-jobs-managing-applied-jobs?hl=en&co=IN
- Indeed Apply documentation (employer side, Easily apply label): https://docs.indeed.com/indeed-apply/html-metadata
- Third-party scraper output fields (`jobKey`, `indeedApplyEnabled`), unverified: https://apify.com/trakk/indeed-jobs-intelligence-scraper.md
- Third-party report that Indeed uses Cloudflare's checks, unverified: https://frog03-20494.wykr.es/blog/scrape-indeed-job-listings-2026
- Cloudflare's guidance relayed in a third-party guide, against automation and stealth on production checks: https://www.zenrows.com/blog/playwright-cloudflare-bypass.md
