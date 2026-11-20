# Company-site scores, kept scores, and removing addresses before writing Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** A switch per site makes runs score company-site jobs and save the score under Skipped; every job's latest score shows on the dashboard with filters, earlier scores staying visible after the resume changes; and the Emails page can remove addresses before any email is written.

**Architecture:** Scores keep living in `data/job-matches.jsonl` (newest line per job wins, reused only for the current resume hash). The run's matcher gains a second entry point for company-site jobs with its own per-run budget that can never stop applications; portals score a company-site job in place when its page is already open, and Naukri and Indeed gain a read-only `readCompanySiteJob` the runner calls after the run's applications. The dashboard reads scores from the scores file instead of the application record, and a small `data/settings.json` holds the per-site switch. Email removal is one more outbox state.

**Tech Stack:** TypeScript on Node 22, tsx, zod (settings), the OpenAI-compatible provider chain in `src/ai/`, Playwright (rebrowser build) for the portals, the plain-JS dashboard under `src/dashboard/public/`.

**Spec:** `docs/superpowers/specs/2026-11-20-company-site-scores-design.md`

## Global Constraints

- Three parts, each on its own branch and worktree, each merged on its own after a whole-branch review: Part A `feat/company-site-scores` (Tasks 1 to 9), Part B `feat/email-remove` (Tasks 10 and 11), Part C `fix/naukri-refresh-timeout` (Task 12, only if the owner wants it).
- No test files (the owner's rule): each task is verified by `npm run typecheck`, a throwaway script in the session scratchpad (never committed) where the logic warrants it, capped dry runs, and headless walks of the dashboard.
- Implementers never run a command that opens a browser, calls an AI, or touches a job site (`apply*`, `sync*`, `check-login*`, `browser*`, `refresh*`, `test-ai`, `test-match`, `dashboard` on the owner's data). The controller runs those. Every apply the controller runs carries `DRY_RUN=true` and a cap on the command line itself, and no timeout kills a run.
- A worktree shares `node_modules` with the main checkout by junction: never run `npm install` in it. Copy `.env` into it without reading it. Commands run from a worktree export `DATA_DIR=C:/Users/2094a/Downloads/JOB_AUTO_APPLIER/data`, `PROFILE_PATH`, and `RESUME_PATH` at the main checkout's files.
- Working copies are CRLF. Edit existing files with the Edit tool; a scripted edit must normalise line endings first and replace with `split`/`join`, never a replacement string holding `$`.
- Commits name no AI and carry no co-author trailer.
- Every user-visible change updates `README.md` in the same branch, and every setting updates `.env.example`; before a merge, every key of `createEnvSchema` has a line in `.env.example`.
- Privacy: a description passes `redactContacts` before any request (the matcher already does it); email addresses never go to an AI and are never logged; the resume's hash is never shown.
- Free-tier AI only, through the existing chain.
- Exact values: the skipped reason of a scored company-site job stays `external_apply`; `AI_MATCH_COMPANY_SITE_MAX_PER_RUN` defaults to `30`, and `0` means no limit; the files are `data/settings.json` and `data/resume-state.json`; the new outbox state is `removed`.
- Nothing is pressed on any site to score a job. `OPEN_COMPANY_SITE_JOBS` keeps deciding which sites are pressed at all.
- With every switch off and `AI_MATCH_COMPANY_SITE_JOBS` unset, a run behaves exactly as today.

## Review Focus

1. Scoring must never apply to or press a company-site job. Pinned in Task 6's check (the fake portal counts `apply` and `openCompanySite` calls) and by review of the two readers in Task 5.
2. A company-site job that cannot be scored (no provider, the run's limit used up, an unreadable page) must never stop or fail the applications: `stopReason()` stays undefined and no failed record is written. Pinned in Tasks 3 and 6.
3. A score from an earlier resume text must never decide anything (the gate, the pre-skip, the press), yet must show on the dashboard marked as earlier. Pinned in Task 6 (a stale score counts as no score for the press) and Task 7.
4. A job scored twice shows its newer score in the row, the detail, the Skipped row of its opening, the exported file, the filters, and the sorts. Pinned in Task 7.
5. `data/settings.json` missing, empty, or malformed reads as every switch off and never stops a run or a page; the `.env` line overrides it. Pinned in Tasks 2 and 7.
6. A removed address is never written to and never sent, also when it was removed with a draft written; an address already emailed cannot be removed. Pinned in Task 10.
7. Lines written before this change (`job-matches.jsonl`, `email-outbox.jsonl`, records without `match`) read as before. Pinned in Tasks 7 and 10 with old-shaped lines.

---

## Part A: company-site scores (branch `feat/company-site-scores`)

### Task 1: The resume hash and when the resume changed

**Files:**
- Create: `src/matching/resume-state.ts`
- Modify: `src/commands/apply.ts` (where `resumeHash` is made, about line 123)

**Interfaces:**
- Produces:
  - `export const RESUME_STATE_FILE = 'resume-state.json'`
  - `export function resumeHashOf(candidateText: string): string` (the first 12 hex characters of the SHA-256, as `apply.ts` computes today)
  - `export interface ResumeState { hash: string; since: string; previous?: { hash: string; since: string } }`
  - `export async function readResumeState(dataDir: string): Promise<ResumeState | null>` (null for a missing or unreadable file)
  - `export async function noteResume(dataDir: string, hash: string, now: Date): Promise<{ state: ResumeState; changed: boolean }>`

- [ ] **Step 1: Write `resume-state.ts`**

`noteResume`: no file, or one that does not parse, writes `{ hash, since: now }` and gives `changed: false`; the same hash writes nothing and gives the state as read; another hash writes `{ hash, since: now, previous: { hash: old.hash, since: old.since } }` and gives `changed: true`. The file is written beside itself and renamed over, as `src/runner/heartbeat.ts` `writeState` does, since three runs can start at once.

- [ ] **Step 2: Use it in `apply.ts`**

`resumeHash = resumeHashOf(candidate.text)`; right after, `const resumeNote = await noteResume(dataDir, resumeHash, new Date())`. When `resumeNote.changed`, one info line: `your resume text changed (the earlier text was first read <previous.since as YYYY-MM-DD>): scores made from it stay on the dashboard, and a job is scored again when a run next meets it`.

- [ ] **Step 3: Verify**

Run: `npm run typecheck`. Expected: exit 0.
Write `<scratchpad>/check-resume-state.ts` over a scratch folder and run it with `npx tsx`. Pin: first call `changed: false` and a file with `hash` and `since`; second call with the same hash leaves `since` untouched; a call with another hash gives `changed: true` and `previous` holding the first hash and its `since`; a file holding `not json` reads as none; `resumeHashOf('a')` is `ca978112ca1b`.

- [ ] **Step 4: Commit**

```bash
git add src/matching/resume-state.ts src/commands/apply.ts
git commit -m "feat: runs record when the resume text changed (data/resume-state.json)"
```

### Task 2: The switch's file and the two settings

**Files:**
- Create: `src/storage/settings-store.ts`
- Modify: `src/config/env.ts` (schema, `Config['ai']`, the mapping), `.env.example`, `README.md` (All settings)

**Interfaces:**
- Produces:
  - `export const SETTINGS_FILE = 'settings.json'`
  - `export interface DashboardChoices { scoreCompanySiteJobs: Partial<Record<PortalId, boolean>> }`
  - `export async function readChoices(dataDir: string): Promise<DashboardChoices>` (`{ scoreCompanySiteJobs: {} }` for a missing, empty, or malformed file; only `true`/`false` under a known site id is kept)
  - `export async function setScoreCompanySite(dataDir: string, site: PortalId, on: boolean): Promise<DashboardChoices>` (written beside itself and renamed over)
  - `config.ai.matchCompanySiteJobs: PortalId[] | undefined` from `AI_MATCH_COMPANY_SITE_JOBS` (undefined when the line is absent or empty; `none` gives `[]`; an unknown name is a problem named like `OPEN_COMPANY_SITE_JOBS`'s)
  - `config.ai.matchCompanySiteMaxPerRun: number` from `AI_MATCH_COMPANY_SITE_MAX_PER_RUN` (`intOr(30)`)
  - `export function scoresCompanySite(config: Pick<Config, 'ai'>, choices: DashboardChoices, site: PortalId): boolean` in `settings-store.ts`: the `.env` list when defined, else the file's switch.

- [ ] **Step 1: Write `settings-store.ts`** as above.
- [ ] **Step 2: Add the two settings to `env.ts`**, parsing the site list with the same helper style as `companySiteOpens`, but with no default sites.
- [ ] **Step 3: Document them.** `.env.example`: both lines in the AI match block, `AI_MATCH_COMPANY_SITE_JOBS=` left empty with a comment that the dashboard's switches decide while it is empty. README All settings: one row each.
- [ ] **Step 4: Verify**

Run: `npm run typecheck`. Expected: exit 0.
Scratch check: `readChoices` on a missing file, an empty file, `{"scoreCompanySiteJobs":{"naukri":"yes","mars":true,"indeed":true}}` (only `indeed: true` survives); `setScoreCompanySite` round trip; `scoresCompanySite` with the list `['naukri']` and the file saying `naukri: false` is `true`, with the list `[]` and the file `true` is `false`, with the list undefined follows the file. `parseConfig` with `AI_MATCH_COMPANY_SITE_JOBS=pluto` names the setting in its problem.

- [ ] **Step 5: Commit**

```bash
git add src/storage/settings-store.ts src/config/env.ts .env.example README.md
git commit -m "feat: the company-site score switch's file, and the AI_MATCH_COMPANY_SITE_JOBS and AI_MATCH_COMPANY_SITE_MAX_PER_RUN settings"
```

### Task 3: The matcher's entry for company-site jobs

**Files:**
- Modify: `src/matching/run-matching.ts`, `src/commands/apply.ts`, `src/portals/create-portal.ts` (`PortalDeps`)

**Interfaces:**
- Consumes: Task 2's `readChoices`, `scoresCompanySite`, `config.ai.matchCompanySiteMaxPerRun`.
- Produces, on `RunMatching`:
  - `scoreCompanySite: MatchJob`: as `matchJob`, but a request counts toward the run's company-site limit; with none left it answers `{ kind: 'unscored', reason: COMPANY_SITE_LIMIT_REASON }` without a request; when no provider can score it answers unscored, sets nothing on `stopReason()`, and every later call answers unscored without a request. A fresh stored score is returned at no cost.
  - `companySiteLeft: () => number` (`Infinity` with no limit; `0` once no provider could score).
  - `freshMatches: () => ReadonlyMap<string, JobMatchLine>` (the scores made from the run's resume text, by `<site>:<jobId>`, those made in this run included).
  - `export const COMPANY_SITE_LIMIT_REASON = "the run's company-site scores are used up"`.
  - `runMatching` takes `companySiteMaxPerRun?: number` (`0` or undefined: no limit).
  - `PortalDeps.scoreCompanySite?: MatchJob`.

- [ ] **Step 1: Extend `runMatching`.** Share the stored-score lookup, the request, and the store write between the two entries; only the limit, the provider failure, and the log wording differ. A company-site score logs `match <score> of 100 for <job> (<provider>), a company-site job: <summary>`.
- [ ] **Step 2: Wire `apply.ts`.** `const choices = await readChoices(dataDir)`; `const scoreSite = scoresCompanySite(config, choices, context.portal)`. Build the store, `known`, and `matching` when `config.ai.matchJobs || scoreSite`. Portal deps: `matchJob` only when `config.ai.matchJobs`; `scoreCompanySite: matching.scoreCompanySite` only when `scoreSite` and `config.ai.providers.length > 0`. `knownLowMatch` goes to the runner only when `config.ai.matchJobs`. The existing "AI match is on" line stays under `config.ai.matchJobs` and gains `; <n> from an earlier resume text are not reused` when n > 0. With `scoreSite`: `company-site jobs are scored on <Site>, up to <n> a run (AI_MATCH_COMPANY_SITE_MAX_PER_RUN)`, or, with no provider, `company-site jobs cannot be scored on <Site>: AI_PROVIDERS lists no provider`.
- [ ] **Step 3: Verify**

Run: `npm run typecheck`. Expected: exit 0.
Scratch check with a fake matcher and an in-memory store: limit 2 gives two requests and a third answer of `COMPANY_SITE_LIMIT_REASON` with the matcher not called; a fresh stored score costs no request and leaves `companySiteLeft()` unchanged; a stale stored score (another hash) is requested again and the new line is what `freshMatches()` holds; a matcher answering `unavailable` leaves `stopReason()` undefined, `companySiteLeft()` at 0, and the next call unscored without a request; `matchJob` on the same instance still sets `stopReason()` as today.

- [ ] **Step 4: Commit**

```bash
git add src/matching/run-matching.ts src/commands/apply.ts src/portals/create-portal.ts
git commit -m "feat: the matcher scores company-site jobs within a per-run limit that never stops applications"
```

### Task 4: Scoring a company-site job whose page is already open

**Files:**
- Modify: `src/portals/match-gate.ts`, `src/portals/naukri/apply.ts`, `src/portals/naukri/naukri-portal.ts`, `src/portals/indeed/apply.ts`, `src/portals/indeed/indeed-portal.ts`, `src/portals/wellfound/apply.ts`, `src/portals/wellfound/wellfound-portal.ts`

**Interfaces:**
- Consumes: `PortalDeps.scoreCompanySite` (Task 3).
- Produces: `export async function companySiteSkip(input: { job: JobRef; description: string; runId: string; score?: MatchJob; qa?: QaPair[]; match?: JobMatch }): Promise<ApplyOutcome>` in `match-gate.ts`: `{ status: 'skipped', reason: EXTERNAL_APPLY_REASON, qa, job }`, with `match` when one was handed in or `score` gave one (a verdict of kind `apply` or `skip`). `ApplyOptions.scoreCompanySite?: MatchJob` on each site's apply options.

- [ ] **Step 1: Naukri.** In `applyOnPage`, the return for `state !== 'can_apply'`: when the state is `external_apply`, return `companySiteSkip` with the description the details reply gave (as text, through `descriptionText`) and `options.scoreCompanySite`. Other states return as today.
- [ ] **Step 2: Indeed.** The same at the `detectJobPageState` return, and at the second company-site exit (after Apply now, near `apply.ts:98`), passing the match the gate already made when there is one so no second request is spent.
- [ ] **Step 3: Wellfound.** The `record.offsiteUrl !== undefined` return becomes `leave(await companySiteSkip(...))` with the description the popup's record gave.
- [ ] **Step 4: Verify**

Run: `npm run typecheck`. Expected: exit 0. These paths are met live only when a run finds such a job; Task 9's dry runs report whether one was seen.

- [ ] **Step 5: Commit**

```bash
git add src/portals
git commit -m "feat: a company-site job whose page is open is scored there when its site's switch is on"
```

### Task 5: Reading a company-site job's page on Naukri and Indeed

**Files:**
- Modify: `src/portals/portal.ts`, `src/portals/naukri/company-site.ts`, `src/portals/naukri/naukri-portal.ts`, `src/portals/indeed/company-site.ts`, `src/portals/indeed/indeed-portal.ts`

**Interfaces:**
- Produces, in `portal.ts`:
  - `export interface CompanySiteRead { job: JobRef; description?: { html?: string; text?: string }; detail?: string; stop?: boolean }` (`job` is the job with what its page said, or as given; `detail` is one line on why nothing was read; `stop` means the site showed something only the owner can deal with, so no more jobs are read in this run)
  - `Portal.readCompanySiteJob?(job: JobRef, run: ApplyRunContext): Promise<CompanySiteRead>`: presses nothing; an ordinary failure comes back as `detail`, never thrown; a `FatalPortalError` is thrown.
  - `export async function readNaukriCompanySiteJob(page: Page, job: JobRef, options?: NaukriCompanySiteOptions): Promise<CompanySiteRead>`
  - `export async function readIndeedCompanySiteJob(page: Page, job: JobRef, options: IndeedCompanySiteOptions): Promise<CompanySiteRead>`

- [ ] **Step 1: Naukri's reader.** Refuse a link that is not a Naukri job address (`detail`). Start `listenForJobReply(page)`, then the file's own `loadJobPage(page, job, options, false)`; off the site gives `detail: 'the job link left Naukri'`. Then `readJobReply`, `enrichJobFromApi`, and `descriptionHtmlOf` as `applyOnPage` uses them. No description gives `detail: 'the page gave no description'`.
- [ ] **Step 2: Naukri's portal method.** Mirror `openCompanySite`'s handling in `naukri-portal.ts`: a lost session is put right once through `restoreSession` and the job read again; when it cannot be put right, `{ job, detail, stop: true }`.
- [ ] **Step 3: Indeed's reader and portal method.** Navigate as `openIndeedCompanySite` does (sign-in page, check, off-site), then `readDescriptionHtml(page)`. The portal method mirrors its `openCompanySite` wrapper; a check that cannot be passed gives `stop: true`.
- [ ] **Step 4: Verify**

Run: `npm run typecheck`. Expected: exit 0.
Controller only, read-only: a scratch script that builds the Naukri portal over the owner's saved login, takes the id and link of one `external_apply` record from `applications.jsonl`, calls `readCompanySiteJob`, and prints the description's length, the number of skills, and `detail`, never any text. The same for Indeed. Expected: a description of some hundred characters or more, or a `detail` that says why not.

- [ ] **Step 5: Commit**

```bash
git add src/portals
git commit -m "feat: Naukri and Indeed can read a company-site job's page without pressing anything"
```

### Task 6: The runner scores company-site jobs after the applications, and presses by score

**Files:**
- Modify: `src/runner/run.ts`, `src/commands/apply.ts`

**Interfaces:**
- Consumes: Task 3's `scoreCompanySite`, `companySiteLeft`, `freshMatches`, `COMPANY_SITE_LIMIT_REASON`; Task 5's `readCompanySiteJob`.
- Produces, on `RunDeps`: `scoreCompanySite?: MatchJob`; `companySiteLeft?: () => number`; `freshMatches?: () => ReadonlyMap<string, Pick<JobMatchLine, 'score' | 'at'>>`; `companySiteMinScore?: number` (set only when the site's switch is on: the least score an opening needs to be pressed).

- [ ] **Step 1: The openings' scores.** A function inside `runApply`, `openingScores(): Promise<Map<string, { score: number; at: string }>>`: the newest fresh score per opening (`jobGroupKey`), found by joining `freshMatches()` with this site's records (`deps.applications.readAll()`, read only when `deps.freshMatches` is set) and the run's own `companySiteJobs`.
- [ ] **Step 2: The scoring pass**, `scoreCompanySiteJobs(applied)`, called just before `openCompanySiteJobs` under the same condition (`summary.stoppedBecause === undefined || endedAtLimit`), and only when `deps.scoreCompanySite` and `portal.readCompanySiteJob` are both there. Due: the `companySiteJobs` entries whose opening has no score, that are not in `handOpenings`, and whose job is not in `applied`; newest `postedAt` first, undated last. For each, while `companySiteLeft() > 0` and no stop is asked (`deps.shouldStop`, `stoppedByCaller`): wait `randomDelayMs(site.minDelayMs, site.maxDelayMs)`, call `portal.readCompanySiteJob`, then `deps.scoreCompanySite` with `descriptionText(read.description)`. A score appends a record `{ status: 'skipped', reason: EXTERNAL_APPLY_REASON, job: read.job, match, questionsAsked: 0, dryRun: site.dryRun }` and keeps the description's links and emails exactly as the loop does for an outcome's description (lift that block into one helper both call). It ends on `read.stop`, on `COMPANY_SITE_LIMIT_REASON`, or on three jobs in a row that gave no description or no score; a `FatalPortalError` is logged and thrown as in the opens. One closing info line: `company-site jobs on <Site>: scored <a>, <b> could not be read or scored, <c> wait for a later run`. It touches no cap, no failure count, and no skipped count.
- [ ] **Step 3: The press by score.** In `openCompanySiteJobs`, when `deps.companySiteMinScore` is set: `due` keeps only openings whose score from `openingScores()` is at or above it, and one info line counts the others: `<n> company-site jobs are not opened on <Site>: <m> scored below <min>, <k> have no score yet`. The dry-run line counts what is kept.
- [ ] **Step 4: `apply.ts`** passes the four deps when the site's switch is on and a provider is set; `companySiteMinScore` is `config.ai.matchMinScore`.
- [ ] **Step 5: Verify**

Run: `npm run typecheck`. Expected: exit 0.
Write `<scratchpad>/check-company-site-scores.ts`: `runApply` with a fake portal (its `takeLeftOut` gives three company-site jobs, two of them postings of one opening; `readCompanySiteJob`, `apply`, and `openCompanySite` count their calls), in-memory stores, `sleep: async () => {}`, a `parseConfig` config with `DRY_RUN=true`, and a fake `scoreCompanySite`. Pin:
  - two reads, one per opening; two new records with reason `external_apply` and `match`; `apply` never called for them;
  - an opening one of whose other postings has a fresh score is not read;
  - a limit of 1: one read, and the closing line says one waits;
  - a live config with min 60: an opening scored 40 is not opened, one scored 75 is, one unscored is not, one whose only score is from another resume hash is not;
  - with no `scoreCompanySite` dep: no read, and the opens are as today;
  - `shouldStop` true after the loop: no read;
  - `read.stop`: the pass ends and later jobs are not read; a thrown `FatalPortalError` leaves `runApply`.

- [ ] **Step 6: Commit**

```bash
git add src/runner/run.ts src/commands/apply.ts
git commit -m "feat: runs score the company-site jobs they met once their applications are done, and press only those at or above the score"
```

### Task 7: The dashboard's data: latest scores, filters, the switch's routes

**Files:**
- Modify: `src/dashboard/aggregate.ts`, `src/dashboard/routes.ts`, `src/dashboard/request-guard.ts`, `src/dashboard/write-guard.ts`, `src/dashboard/server.ts` (`DashboardDeps`, `DashboardSettings`), `src/commands/dashboard.ts`

**Interfaces:**
- Consumes: `JobMatchStore.latestById` (`src/storage/job-match-store.ts`); Task 1's `resumeHashOf`, `readResumeState`; Task 2's `readChoices`, `setScoreCompanySite`, `scoresCompanySite`.
- Produces:
  - `DashboardDeps.matches: Pick<JobMatchStore, 'latestById'>`; `DashboardDeps.resumeHash: () => string | null` (the hash of `candidateFor(profile, resume).text`, null when the profile cannot be read).
  - `DashboardData.matches: ReadonlyMap<string, JobMatchLine>`; `DashboardData.resumeHash: string | null`.
  - `Row['match']`: `{ score: number; summary: string; at: string | null; stale: boolean } | null`: the store's newest line for the row's id when there is one, else the record's match with `at: null, stale: false`. `stale` is true when `resumeHash` is known and the line's differs.
  - `Detail['match']` adds `at` and `stale`, and takes `met`, `gaps`, `provider`, `model` from the same line as the score.
  - `SkippedJob['match']`: the newest match among the opening's postings.
  - `RowFilter`: `aiMin?: number; aiMax?: number; aiScored?: boolean`. `SORT_KEYS` gains `'aiScore'`. Query parameters `aiMin`, `aiMax` (whole numbers 0 to 100, `aiMin <= aiMax`), `ai` (`scored` or `unscored`), read for `/api/applications` and `/api/export.csv`.
  - `SkippedQuery`: `scoreMin?`, `scoreMax?`, `scored?: boolean`; `SKIPPED_SORT_KEYS` gains `'score'`; parameters `scoreMin`, `scoreMax`, `scored` (`yes` or `no`). The tab counts and reason counts follow the score filter.
  - `CSV_HEADER` gains `ai_score` and `ai_score_from` (`current resume`, `earlier resume`, or empty).
  - `DashboardSettings.aiMatch: { on: boolean; minScore: number; companySiteMaxPerRun: number }`. The responses of `/api/applications` and `/api/skipped` gain `aiMinScore: number` (that `minScore`), which the pages hand to the score chip.
  - `GET /api/settings/company-site-scores`: `{ lockedByEnv: boolean, sites: [{ id, name, on }] }`. `POST` of `{ "site": <id>, "on": true|false }` through the write guard (`parseCompanySiteScoresBody` in `write-guard.ts`); 409 with a message when `.env` sets the line.
  - The health payload gains `aiMatch: { on, minScore, companySiteMaxPerRun, sites: [{ id, on }], resumeSince: string | null, resumeChangedSinceLastRun: boolean, scores: { current: number; earlier: number } }`. No hash leaves the server.

- [ ] **Step 1: Load the scores and the hash** in `loadDataset`, and build `Row.match` from them. A malformed line of `job-matches.jsonl` is skipped by the store as today.
- [ ] **Step 2: Filters, sorts, the exported file**, with a row without a score sorting last in either direction, as the other optional keys do.
- [ ] **Step 3: The Skipped rows' score and query.**
- [ ] **Step 4: The settings routes and the health block.**
- [ ] **Step 5: Verify**

Run: `npm run typecheck`. Expected: exit 0.
Scratch check over a made-up data folder, calling the route handlers or `buildDataset` directly: a job scored twice (an old hash, then the current) shows the newer score with `stale: false`; a job scored only under an old hash shows it with `stale: true`; a record with `match` and no store line still shows; a record without `match` and no line shows none; `aiMin=70` keeps only rows at 70 or more, `ai=unscored` only unscored ones, `sort=aiScore` orders with unscored last; an opening of two postings scored 40 then 80 shows 80; the exported file has the two columns; a malformed `job-matches.jsonl` line does not fail the request; the settings POST round trip, a POST with site `mars` refused, a POST while the list is set in the environment answered 409; `data/settings.json` holding `[]` reads as all off.

- [ ] **Step 6: Commit**

```bash
git add src/dashboard src/commands/dashboard.ts
git commit -m "feat: the dashboard reads each job's latest score, filters and sorts by it, and keeps the company-site score switch"
```

### Task 8: The dashboard's pages

**Files:**
- Modify: `src/dashboard/public/js/components/chip.js`, `src/dashboard/public/css/components.css`, `src/dashboard/public/js/pages/applications.js`, `pages/skipped.js`, `pages/pipeline.js`, `pages/health.js`, `components/application-sections.js`, `js/api.js` if a write helper is needed

**Interfaces:**
- Consumes: Task 7's row fields, query parameters, routes, and `aiMinScore`.
- Produces: `export function scoreChip(match, minScore)` in `chip.js`: the number out of 100, tone `ok` at or above `minScore` and neutral below, a dashed outline (`chip--stale`) when `match.stale`, and a title of the form `AI score 72 of 100, 12 Nov: <summary>`, ending `(made from an earlier resume text)` when stale.

- [ ] **Step 1: Applications.** A column `{ key: 'ai', label: 'AI score', optional: true, sort: 'aiScore' }` beside Match, shown by default. A filter group "AI score" with the choices of the spec, section 3.6, kept in the page's state and address as `ai` (`pass`, `below`, `85`, `70`, `none`) and sent as `aiMin`, `aiMax`, `ai`. Its label chip reads like the other filters'.
- [ ] **Step 2: Skipped.** The panel **Company-site jobs** above the tabs: one switch per site from `GET /api/settings/company-site-scores`, a line saying what on means (`A run reads each company-site job's description, scores it against your resume, and lists it here with the score. It counts from the next run.`), locked with `Set by AI_MATCH_COMPANY_SITE_JOBS in .env` when `lockedByEnv`. A Score column with sort `score`, and the same filter as Applications.
- [ ] **Step 3: Pipeline, detail, Health.** Each card shows `scoreChip` when the row has a match. The detail's AI match section adds when the score was made and the earlier-resume note. Health gets the AI match block of the spec, section 3.6, with a warning line when `resumeChangedSinceLastRun`.
- [ ] **Step 4: Verify**

Run: `npm run typecheck`. Expected: exit 0.
Walk, headless, both themes, no console errors: every page on a made-up data folder that has current, earlier, and missing scores (press each switch there, filter, sort); then Applications, Skipped, Pipeline, Health, and one detail panel on the owner's data on port 3017, pressing nothing. Stop the dashboard afterwards and confirm the port is free.

- [ ] **Step 5: Commit**

```bash
git add src/dashboard/public
git commit -m "feat: the AI score on every job with its filter, and the company-site score switch on the Skipped page"
```

### Task 9: The README, the dry runs, review, and merge

**Files:**
- Modify: `README.md`, `.env.example` (comments only, if Task 2 left any gap)

- [ ] **Step 1: README.** AI match: a part on company-site jobs (the switch, what is read, after the applications, one score per opening, the per-run limit, the press rule, that it needs no `AI_MATCH_JOBS`), and on the resume (scores are remade after a change, the dashboard keeps the earlier ones, where the change is recorded). Applications, Skipped, Pipeline, Health, and Application details: the score, the filter, the switch. During a run: one bullet. Applying on Indeed: scoring opens each company-site job's page once. Where things are: `settings.json`, `resume-state.json`. Every place the README says a company-site job is never scored (the AI match section says so twice) is brought in line with the switch.
- [ ] **Step 2: Settings check.** Every key of `createEnvSchema` has a line in `.env.example`.
- [ ] **Step 3: Dry runs (controller).** From the worktree, with the three exports of the Global Constraints:

```bash
DRY_RUN=true MAX_APPLICATIONS_PER_RUN=1 NAUKRI_MAX_PAGES=1 SYNC_AFTER_RUN=false OPEN_COMPANY_SITE_JOBS=none AI_MATCH_COMPANY_SITE_JOBS=naukri AI_MATCH_COMPANY_SITE_MAX_PER_RUN=3 npm run apply:naukri
```

Expected: after the run's last job, up to three `match <n> of 100 ... a company-site job` lines and the closing line; three new records skipped as `external_apply` with a match; no Apply and no company-site press. The same command again: those three openings are not read again, and the next three are. Then Indeed with `INDEED_DRY_RUN=true INDEED_MAX_APPLICATIONS_PER_RUN=1 INDEED_MAX_PAGES=1 AI_MATCH_COMPANY_SITE_JOBS=indeed AI_MATCH_COMPANY_SITE_MAX_PER_RUN=2`. Then one Naukri run with `AI_MATCH_COMPANY_SITE_JOBS=none`: no company-site read, records as today. The owner's `data/settings.json` is not written by any check.
- [ ] **Step 4: Walk** the dashboard on the owner's data: the scored jobs show their scores on Skipped; the filter finds them.
- [ ] **Step 5: Review and merge.** A whole-branch review by a fresh reviewer, against the spec and the Review Focus; fix every Critical and Important finding and verify again; merge into `main` with a merge commit, typecheck on `main`, push, remove the worktree (the junction first) and the branch.

```bash
git add README.md .env.example
git commit -m "docs: company-site scores, the kept scores and the resume, and the AI score on the dashboard, in the README"
```

---

## Part B: removing addresses before writing (branch `feat/email-remove`)

### Task 10: The removed state, the service, and the route

**Files:**
- Modify: `src/storage/email-outbox-store.ts`, `src/email/outreach.ts`, `src/email/dashboard-outreach.ts`, `src/dashboard/contacts.ts`, `src/dashboard/routes.ts`, `src/dashboard/request-guard.ts`, `src/dashboard/write-guard.ts`

**Interfaces:**
- Produces:
  - `OutboxStatus` gains `'removed'`. `OutboxStore.clear(address: string, at?: Date): Promise<void>` appends `{ address, cleared: true, at }`, and `latest()` forgets an address at such a line.
  - `EmailOutreach.setRemoved(addresses: readonly string[], removed: boolean): Promise<{ changed: number; refused: Array<{ address: string; why: string }> } | { error: string }>` and the same on `OutreachService`.
    - Refused whole, with `error: 'emails are being written or sent: press Stop first'`, while a job is going.
    - Removing: an address the Emails page does not list is refused; one with no entry gets `{ address, status: 'removed', subject: '', body: '' }`; one that is `draft`, `failed`, or `skipped` keeps its text with status `removed`; one that is `sent`, `unknown`, `sending`, or `rejected` is refused with `already emailed, or may have been`.
    - Putting back: an entry that is `removed` with a body becomes `draft`; one without a body is cleared; anything else is left and counted in `refused`.
  - `OutreachService.states(): Promise<Map<string, OutboxStatus | 'waiting'>>`: every address the page can write to, with its state.
  - `OutreachView.counts.removed`; `view().drafts` leaves out `removed` entries.
  - `ContactRow.outreach?: OutboxStatus | 'waiting' | null` on email rows (null for an address that is never written to: a role address, the owner's own, or not one plain address). `ContactsQuery.state?: 'active' | 'removed' | 'all'` (email rows only; `active`, the default, is everything but `removed`), read from the parameter `state`.
  - `POST /api/emails/remove` of `{ "addresses": [1 to 500 strings of at most 254 characters], "removed": true|false }` through the write guard (`parseRemoveBody`); 409 while a job is going.

- [ ] **Step 1: The store.** `latest()` treats a `cleared` line as no entry; old files hold none, so they read as before.
- [ ] **Step 2: `setRemoved`** in `outreach.ts`, and the service's `setRemoved`, `states`, and counts.
- [ ] **Step 3: The contacts rows and the route.**
- [ ] **Step 4: Verify**

Run: `npm run typecheck`. Expected: exit 0.
Scratch check with a fake writer, a fake transport, and an outbox file in a scratch folder: an address removed before writing gets no email on Write emails and is not in `waiting`; put back, the next Write emails writes it; a draft removed is not sent by Send all, and put back is a draft again and is sent; a sent address is refused; a call while writing gives the error and changes nothing; an address the page does not list is refused; `latest()` over a file written before this change reads the same entries as before; the contacts query with `state=removed` lists only removed addresses; no address appears in the log lines.

- [ ] **Step 5: Commit**

```bash
git add src/storage/email-outbox-store.ts src/email src/dashboard
git commit -m "feat: an address can be removed from the Emails page before or after its email is written, and put back"
```

### Task 11: The Emails page, the README, review, and merge

**Files:**
- Modify: `src/dashboard/public/js/pages/contacts-page.js`, `pages/email-outreach.js`, `pages/emails.js`, `README.md`

**Interfaces:**
- Consumes: Task 10's row field, query parameter, counts, and route.

- [ ] **Step 1: The list.** For the email kind only: an action column whose button is **Remove** for `waiting`, `draft`, `failed`, and `skipped`, **Put back** for `removed`, and nothing for the rest (a chip says Sent, Address refused, or Unknown). Two view buttons over the table, `In play` and `Removed (<n>)`, kept in the address as `state`. A toolbar button `Remove all <n> shown`, which asks to confirm as Send all does, and removes every address the current search and view list (in requests of at most 500).
- [ ] **Step 2: The panel.** The line that counts addresses without an email adds `, <n> removed` when there are any. After a remove or a put back, the panel and the list both reload. While emails are being written or sent the buttons are disabled with the title `Press Stop first`.
- [ ] **Step 3: README.** In Emailing the addresses in job descriptions: a step before Write emails, `Remove the addresses you do not want written to`, what Removed means, that a written email can be removed too, and that an emailed address cannot. In Links and Emails: the two views.
- [ ] **Step 4: Verify**

Run: `npm run typecheck`. Expected: exit 0.
Walk, headless, both themes, no console errors, on a made-up data folder with a fake AI chain: remove one address, see the counts change, press Write emails and see none written for it, put it back; remove all shown under a search; the Removed view. On the owner's data: open the Emails page in both themes and press nothing.

- [ ] **Step 5: Review and merge**, as Task 9's Step 5.

```bash
git add src/dashboard/public README.md
git commit -m "feat: Remove and Put back on the Emails page, a Removed view, and removing every address shown"
```

---

## Part C: Naukri's refresh timing out (branch `fix/naukri-refresh-timeout`; only if the owner wants it)

### Task 12: Name the step, keep the page, wait for the lazy widget

**Files:**
- Modify: `src/portals/naukri/profile-refresh.ts`, `src/portals/naukri/selectors.ts`, `src/commands/refresh.ts`, `README.md`

**Interfaces:**
- Produces: failures that name their step (`the headline's edit control did not show`, `the headline box did not open`); `NaukriRefreshOptions.captureDir?: string`, set by the command to `<dataDir>/refresh-captures`.

- [ ] **Step 1: Name each wait** in `saveToggledHeadline` by catching its timeout and throwing the step's own line.
- [ ] **Step 2: Keep a copy on failure.** On a failed step, write the page's HTML to `captureDir` as `naukri-<YYYYMMDD-HHmmss>.html`, with email addresses and phone numbers masked as the Indeed captures are, at most 10 files kept (the oldest removed).
- [ ] **Step 3: Bring the widget into view.** Before waiting for the edit control, scroll `#lazyResumeHead` into view and allow 30 seconds; the box's wait stays at 15.
- [ ] **Step 4: Verify (controller).** `npm run typecheck`; then `npm run refresh:naukri` twice. Expected: `refreshed` both times. If it fails, read the copy's structure (never its text) and fix what it shows before going on.
- [ ] **Step 5: README** (If something goes wrong: where the copies are), review, merge.

```bash
git add src/portals/naukri src/commands/refresh.ts README.md
git commit -m "fix: the Naukri refresh waits for its lazy headline widget, names the step that timed out, and keeps a copy of the page"
```
