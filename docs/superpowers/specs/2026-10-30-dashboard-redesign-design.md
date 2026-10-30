# Dashboard redesign: from a run log to a job-search tracker

Date: 2026-10-30. Status: approved to build under the owner's standing instruction (design and build, questions batched at the end). Supersedes section 12 of `2026-10-25-naukri-auto-applier-design.md`.

## 1. Intent

The first dashboard showed what the bot did: a table of records, a bar per day, a Q&A panel. The owner's verdict was that it is amateur, feature-poor, and that the data behind it should be rethought. The redesign turns it into a job-search tracker: what the bot did, what Naukri says happened next (recruiter views, shortlists), how the profile is performing on Naukri, what needs the owner's attention, and the owner's own notes and stages, in a professional, dense, keyboard-friendly interface that still runs locally with no build step.

## 2. What the research says

Trackers (Huntr, Teal, Simplify, ApplyArc, Careerflow, and the spreadsheet/Notion crowd) converge on: a pipeline of stages (saved → applied → interview → offer, plus rejected), a funnel with conversion rates between stages, application velocity over time (per day/week), response rate and time-to-response, notes and follow-up reminders per application, a kanban board and a table view of the same data, per-company grouping, and CSV export. Huntr's metrics are a four-stage funnel over a date range, key stats, jobs created per day/week/month, and an activity graph. Definitions of "response rate" differ between products; the dashboard must state its definition.

Dashboard design guidance (Carbon data table and filtering patterns, 2026 dashboard write-ups): surface three to five decision-driving numbers at the top; one accent colour, with colour reserved for status; 1px borders rather than shadows; small radii; 40 to 44px table rows with tabular numerals; filters outside menus with a visible applied-filter bar and clear-all; sorting indicators on hover; row expansion or a side panel for details rather than a cramped expanded row; search in the table toolbar; pagination at the bottom; specific empty states that name the next action; progressive disclosure (overview first, drill-down on demand); dark-first with a light option; desktop-first at 1280px and up.

Naukri (verified live on 2026-10-30 with the owner's session, through the browser's own cookies plus the `appid: 107` and `systemid: 107` headers):

- `GET /cloudgateway-apply/whtma-services/v0/applyapi/v5/history?pageSize=200&days=1000&filterInfo=1&pageNumber=1` returns every application in one page (`matchingRowsCount`, `recruiterActivityOnApplication`, `filterCount`, and `applyDetails[]` with `jobId`, `jobTitle`, `company`, `location`, `isOpen`, `jobActivity`, `logoPath`, `companyId`, `arsScore` (0 to 100 match), `starRating`, `jobType`, `isCrawled`, and `status[]` of `{statusId, statusValue, dateTime}`). Status values seen: 1 Applied, 2 Application Sent, 4 Application Viewed, 10 Resume Viewed; others (shortlisted, contacted, rejected) exist on the site but have not been seen yet, so unknown values are stored and shown as they come.
- `GET .../applyapi/v3/history-description?jobId=<id>&applyType=normal` adds `totalApplicants`, `matchingResults` (Industry, Experience, functionalArea, keySkills booleans, `applyMatchScore` LOW/MEDIUM/HIGH/COMPLETE, earlyApplicant), `companyRating`.
- `GET /cloudgateway-apply/profile-performance/v0/jobseeker/self/search-impressions?days=7&totalAppearances=1` gives daily search appearances for a week, total recruiter actions, and the keywords recruiters searched; `days=90` gives monthly buckets. `GET .../whtma-services/v0/users/self/apply-match-score?days=90` gives the match-score distribution of the owner's applications.
- The job page loads `GET /jobapi/v4/job/<id>` whose `jobDetails` carries `keySkills {preferred[], other[]}`, `salaryDetail.label`, `experienceText`, `vacancy`, `applyCount`, `viewCount`, `employmentType`, `wfhLabel`, `jobRole`, `industry`, `functionalArea`, `description`, `createdDate`, `locations`.

## 3. Goals, non-goals, anti-goals

Goals: tracker-grade views (overview, applications with drill-down, pipeline, companies, answers, runs, visibility, health); automatic sync of Naukri's per-application statuses and profile performance; richer job data captured at apply time; owner annotations (stage, notes, tags, follow-up date, flagged answers); a visual system that reads as a finished product; everything local, fast, accessible, and still framework-free with `Content-Security-Policy: default-src 'self'`.

Non-goals: accounts, cloud, mobile layouts beyond "usable", editing `.env` or the profile from the browser, resume tools, Indeed or Wellfound (the data model must not block them: every record keeps `portal`).

Anti-goals: anything that sends data off the machine beyond the Naukri calls the sync makes; a build pipeline; breaking the append-only ledgers; a UI that needs a screenshot to be understood.

## 4. Data model

All stores stay append-only JSONL under `DATA_DIR`; readers take the newest record per key. Existing files keep their formats; new fields are optional.

1. **Job enrichment** (`JobRef`, captured at apply time from the job page's v4 API reply, and at search time from the search reply): `skills?: { preferred: string[]; other: string[] }`, `salaryText?`, `experienceText?`, `vacancy?`, `applyCount?`, `viewCount?`, `employmentType?`, `workMode?` (wfhLabel), `role?`, `industry?`, `functionalArea?`, `descriptionExcerpt?` (first 600 characters of the description as text), `logoUrl?`, `applyType` (exists). Captured by listening for the v4 reply while the job page loads; absence is fine.
2. **Naukri status snapshots**, `naukri-status.jsonl`: one line per application per sync: `{ portal: 'naukri', jobId, syncedAt, title, company, location, isOpen, arsScore, jobActivity, logoUrl, statuses: [{ id, value, at }], totalApplicants?, matchScore?, matching?: { industry, experience, functionalArea, keySkills, earlyApplicant } }`. The sync appends a line only when something changed since the newest line for that job, so the file stays a change log.
3. **Profile performance snapshots**, `naukri-performance.jsonl`: one line per sync: `{ syncedAt, searchAppearances7d: { total, byDay }, searchAppearances90d: { total, byMonth }, recruiterActions90d, searchedKeywords: [{ keyword, count }], matchScore90d: { total, complete, high, medium, low, fields } }`.
4. **Runs**, `runs.jsonl`: a `started` line when a run begins and a `finished` line when it ends: `{ runId, portal, event: 'started' | 'finished', at, dryRun, filters: { keywords, locations, experienceYears, jobAgeDays, maxPages, excludeTitleKeywords, requireTitleKeywords, excludeCompanies }, caps: { perRun, perCompany, consecutiveFailures }, counts?: { applied, skipped: Record<reason, number>, failed, leftOutCompanySite, leftOutUntrusted }, stoppedBecause? }`. A `started` line without a `finished` line is a run in progress (the runner also touches `run-state.json` every 30 s with `{ runId, at }` so a crashed run can be told from a live one).
5. **Annotations**, `annotations.jsonl`: `{ portal, jobId, at, stage?, note?, tags?, followUpAt?, starred?, wrongQa?: string[] }` written by the dashboard; latest value per field wins; a field set to `null` clears it. Allowed `stage` values: `applied`, `viewed`, `shortlisted`, `interview`, `offer`, `rejected`, `withdrawn`.
6. **Derived stage** per job (computed, not stored): the manual stage if set; else from Naukri statuses: any value matching /shortlist|contact|interview/i → `shortlisted`; /viewed/i → `viewed`; /reject|not shortlisted|closed/i → `rejected`; else `applied`; a record with an unknown outcome and no Naukri status → `unknown`. The funnel is applied → viewed → shortlisted → interview → offer, with rejected and withdrawn as exits; the response rate is (viewed + shortlisted + interview + offer) ÷ applied, stated on the card.

## 5. Sync

`src/portals/naukri/history.ts` fetches through the logged-in page (`page.evaluate(fetch)` with `credentials: 'include'` and the two headers), never more than one request per second: the history page once (pageSize 200, days 1000, filterInfo 1), `history-description` only for applications the bot made that have no description yet or whose status changed, `search-impressions` for 7 and 90 days, and `apply-match-score` for 90 days. It writes the snapshots and logs one summary line: applications known to Naukri, recruiter actions, and the status changes since the last sync.

Entry points: `npm run sync` (new command; needs no AI settings or keywords); the end of every `apply` run when `SYNC_AFTER_RUN=true` (default true); and the dashboard's Sync button (`POST /api/sync`), which runs the same code in the dashboard process with a lock, reporting progress through `GET /api/sync/status`. Naukri refuses headless browsers, so a window opens for a few seconds; the UI says so.

## 6. Dashboard API

All routes keep the existing guards (loopback bind, Host and Origin allowlist, generic 500s, no-store, nosniff, CSP on HTML). New: `POST` routes require `X-Requested-With: job-auto-applier` and a JSON body of at most 16 KB, and reject anything else with 400; every string written is trimmed, length-capped (note 4000, tag 32, up to 12 tags), and stored as text.

- `GET /api/overview?from&to` → KPIs (applications, recruiter actions, response rate, shortlisted or further, unknown outcomes, follow-ups due), series (applications per day with status split; recruiter actions per day), funnel counts, stage breakdown, attention list, recent activity (newest status changes and applications), last sync and run-in-progress state.
- `GET /api/applications?search&stage&status&company&from&to&run&source&matchMin&questions&starred&sort&page&pageSize` → `{ rows, total, page, pageSize }`; a row merges the record, the newest Naukri snapshot, and the annotation.
- `GET /api/applications/:id` → the full detail: record, job enrichment, Naukri status history, Q&A with source and confidence and flags, annotation, run.
- `POST /api/applications/:id/annotation` → `{ stage?, note?, tags?, followUpAt?, starred? }`; `POST /api/qa/flag` → `{ applicationId, questionKey, wrong }`.
- `GET /api/companies` → per company: applications, newest status, stage mix, average match, cap state.
- `GET /api/answers` → questions grouped by normalized text: times asked, answer distribution, sources, average confidence, flags, and a suggested `defaultAnswers` YAML snippet.
- `GET /api/runs` → run records (new store) with legacy runs derived from application records.
- `GET /api/visibility` → the newest performance snapshot and the previous one for deltas.
- `GET /api/health` → providers (calls, successes, cooldowns), last sync, data files and sizes, selectors' confirmation dates, non-secret config summary, version.
- `GET /api/export.csv` → the applications table under the same filters.
- `POST /api/sync`, `GET /api/sync/status`.

## 7. UI

Shell: a collapsible left sidebar (icon-only state remembered in localStorage), a top bar with global search, the date range (7d, 30d, 90d, all, custom), a theme toggle (dark default, light option, system respected on first load), the Sync button with "synced 12 min ago", and a run-in-progress indicator; content area up to 1440px. Hash routes: `#/overview`, `#/applications`, `#/applications/<id>` (opens the side panel over the table), `#/pipeline`, `#/companies`, `#/answers`, `#/runs`, `#/visibility`, `#/health`.

Pages:

- **Overview**: KPI strip of six cards with a sparkline each; charts: applications and recruiter actions per day (area plus bars), the funnel with conversion percentages, the stage donut; below: the attention list (unknown outcomes to check on Naukri, unanswered questions, follow-ups due or overdue, providers cooling down, session problems) and the recent activity feed.
- **Applications**: toolbar with search (title, company, location, question text), filter chips (Stage, Naukri status, Company, Date, Run, Answer source, Match score, Has questions, Starred) with an applied-filter bar and clear-all, sort, density toggle, export; the table (44px rows, sticky header, tabular numerals): Job (logo, title, company), Location, Applied (relative plus exact on hover), Naukri status (chip plus relative time), Match (0 to 100 bar), Questions (count plus source dots), Stage (inline select), Follow-up; pagination; row click or Enter opens the detail panel with tabs Overview (job facts, skills vs profile skills highlighted, links, screenshot link), Questions and answers (each with source, confidence, flag-as-wrong), Timeline (bot events and Naukri status changes merged), Notes (note, tags, follow-up date, starred).
- **Pipeline**: kanban columns per stage; cards show title, company, days since applied, match; the stage menu on a card writes the annotation; counts per column.
- **Companies**: table with applications, newest status, stage mix, average match, cap state, and a per-company sparkline; click filters the applications page.
- **Answers**: grouped questions with counts, answer distribution, sources, confidence; flag wrong answers; a "suggested rule" YAML snippet per group with a copy button.
- **Runs**: table of runs (started, duration, mode, applied, skipped by reason, failed, left out, stop reason) with expandable filter snapshots.
- **Visibility**: search appearances (7 days daily, 90 days monthly), recruiter actions, match-score distribution, the keywords recruiters searched for against the profile's skills (missing ones highlighted).
- **Health**: providers, session and last sync, data files, selectors' confirmation dates, config summary.

Visual system: CSS custom properties for colour (`--bg`, `--surface`, `--surface-2`, `--border`, `--text`, `--text-2`, `--accent`, `--ok`, `--warn`, `--danger`, `--info`), spacing (4, 8, 12, 16, 24, 32), radius 4px, 1px borders, no shadows except the side panel; system font stack with `font-variant-numeric: tabular-nums` for numbers; semantic status colours only; charts are hand-drawn SVG (area, bars, donut, funnel, sparkline) with hover tooltips, `aria-label` summaries, and a visually hidden data table; skeleton loading; specific empty states with the next action; focus rings; all data through `textContent`; links only for `https://` URLs with `rel="noopener noreferrer"`.

Code layout (no build step; ES modules served statically): `public/index.html`, `public/css/{tokens,base,layout,components,charts}.css`, `public/js/{app,router,api,state,format}.js`, `public/js/components/{shell,kpi,table,filters,panel,kanban,chart-*}.js`, `public/js/pages/{overview,applications,pipeline,companies,answers,runs,visibility,health}.js`. The server's static route serves any file under `public/` by an allowlist of extensions, with traversal blocked.

## 8. Builder's calls (left to the implementers)

Exact colours and type scale within the token constraints; the sparkline algorithm; CSV column order; pagination size (default 50); how the kanban change menu looks; the side panel width (about 560px); the polling interval for run and sync state (10 s); copy for empty states.

## 9. Verification

No automated tests (owner's instruction). Each task ends with `npm run typecheck`, a live `npm run sync` against the owner's account, and a headless-Chromium walk of every page on the real data checking for page errors, CSP violations, empty tables where data exists, and contrast; the owner judges the look.

## 10. Build plan

1. Data: job enrichment capture; `runs.jsonl` and `run-state.json` from the runner; the status and performance stores; `history.ts`; the `sync` command and `SYNC_AFTER_RUN`.
2. API: the routes above on the existing server, with the write-route guards and the aggregation module.
3. UI part 1: shell, tokens, components, Overview, Applications with the detail panel.
4. UI part 2: Pipeline, Companies, Answers, Runs, Visibility, Health; export.
5. README: the dashboard section rewritten; `.env.example` gains `SYNC_AFTER_RUN`.

## 11. Calls made after the builder check (2026-10-30)

1. **What a row is.** A tracker row is a real application: the newest bot record per job whose kind is application (applied) or unknown (failed after the Apply click), plus any application Naukri reports that has no bot record (applied by hand or before the tool), labelled "Naukri only". Skipped, failed, and dry-run records are attempts: out of the KPIs, funnel, companies, and pipeline, visible on the Applications page behind the Kind filter with a Reason column.
2. **Flagged answers change the bot.** A question flagged wrong on the dashboard is excluded from the answer cache at the next start-up (the apply command reads the annotations and passes the flagged application and question pairs to the cache), so the next application asks the AI or the person again. Flagged answers are also left out of suggested rules.
3. **Logos.** No remote images: the page shows a monogram (first letters of the company). `logoUrl` is stored for later use. The policy stays default-src 'self'.
4. **The blocking question is recorded.** When a job fails as unanswered_question, the record carries blockedBy: the question's text, type, and options, so the Answers page can show an "Unanswered" group with suggested rules. Earlier records lack it.
5. **Stage resolution.** Rejection patterns are tested first (reject, not shortlisted, declined → rejected); a status saying the job closed sets a closed flag, not a stage. Progress is the furthest status reached (applied < viewed < shortlisted or contacted < interview); exits (rejected, withdrawn) come from the newest status or a manual stage. A manual stage may add interview or offer beyond Naukri's, or set rejected or withdrawn. The funnel counts the furthest stage reached, including manual interview and offer; the response rate counts every job that reached viewed or further, so a rejection after a view still counts as a response.
