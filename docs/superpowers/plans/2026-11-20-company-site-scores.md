# Company-site scores, kept scores and descriptions, and the Emails page's remove, add, and template Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** A line in `.env` makes runs score company-site jobs and save the score under Skipped; every job's latest score and kept description show on the dashboard, with filters, earlier scores staying visible after the resume changes; the Emails page can remove addresses, take addresses typed by hand, and write those from the owner's own template; Naukri's refresh stops timing out; and the README covers everything in depth.

**Architecture:** Scores keep living in `data/job-matches.jsonl` (newest line per job wins, reused only for the current resume hash), and each scored job's description goes to its own file under `data/job-descriptions/`. The run's matcher gains a second entry point for company-site jobs with its own per-run budget that can never stop applications; portals score a company-site job in place when its page is already open, and Naukri and Indeed gain a read-only `readCompanySiteJob` the runner calls after the run's applications. The dashboard reads scores from the scores file instead of the application record. On the Emails page, removal is one more outbox state, hand-added addresses live in their own append-only file and join the recipients, and a template file renders their emails with no AI request.

**Tech Stack:** TypeScript on Node 22, tsx, zod (settings), the OpenAI-compatible provider chain in `src/ai/`, Playwright (rebrowser build) for the portals, nodemailer, the plain-JS dashboard under `src/dashboard/public/`.

**Spec:** `docs/superpowers/specs/2026-11-20-company-site-scores-design.md`

**Status:** carried out on 2026-11-20 and 2026-11-21 and merged into `main`, part by part. Where the build differs from the tasks below (the reviews changed several details), the design's section 8, "As built", says how it was built.

## Global Constraints

- Four parts, each on its own branch and worktree, each merged on its own after a whole-branch review: Part A `feat/company-site-scores` (Tasks 1 to 9), Part B `feat/emails-by-hand` (Tasks 10 to 13), Part C `fix/naukri-refresh-timeout` (Task 14), Part D `docs/readme-in-depth` (Task 15, started only after A, B, and C are merged).
- No test files (the owner's rule): each task is verified by `npm run typecheck`, a throwaway script in the session scratchpad (never committed) where the logic warrants it, capped dry runs, and headless walks of the dashboard.
- Implementers never run a command that opens a job site's browser, calls an AI, sends an email, or reads the owner's data (`apply*`, `sync*`, `check-login*`, `browser*`, `refresh*`, `test-ai`, `test-match`, and `dashboard` on the owner's data). The controller runs those. Every apply the controller runs carries `DRY_RUN=true` and a cap on the command line itself, and no timeout kills a run.
- An implementer may run the dashboard only over a made-up data folder, a made-up profile, and a port other than 3017, walk it headless, and stop it. In such a walk **Send all** and **Send me a test** are never pressed.
- A worktree shares `node_modules` with the main checkout by junction: never run `npm install` in it. A worktree holds no `.env`: nothing an implementer runs needs one. The controller runs its live checks with the main checkout as the working directory and the worktree's code: `cd C:/Users/2094a/Downloads/JOB_AUTO_APPLIER && npx tsx .worktrees/<name>/src/cli.ts <command>`.
- Never read or print `.env` or `profile/profile.yaml`, `profile/resume.txt`, or `profile/email-template.txt` (the owner's own files); check a key's presence by name only. Never delete `data/browser-profile`.
- Working copies are CRLF. Edit existing files with the Edit tool; a scripted edit must normalise line endings first and replace with `split`/`join`, never a replacement string holding `$`.
- Commits name no AI and carry no co-author trailer.
- Every user-visible change updates `README.md` in the same branch, and every setting updates `.env.example`; before a merge, every key of `createEnvSchema` has a line in `.env.example`.
- Privacy: a description passes `redactContacts` before any request (the matcher already does it); an email address, found or typed by hand, never goes to an AI and is never logged (the log counts them); the resume's hash is never shown.
- Free-tier AI only, through the existing chain.
- Exact values: the skipped reason of a scored company-site job stays `external_apply`; `AI_MATCH_COMPANY_SITE_JOBS` defaults to `none`; `AI_MATCH_COMPANY_SITE_MAX_PER_RUN` defaults to `30`, and `0` means no limit; `AI_MATCH_KEEP_DESCRIPTIONS` defaults to `true`; `EMAIL_TEMPLATE_PATH` defaults to `./profile/email-template.txt`; the files are `data/resume-state.json`, `data/job-descriptions/<site>/`, `data/email-added.jsonl`; the new outbox state is `removed`; a template email's `provider` is `template`.
- Nothing is pressed on any site to score a job. `OPEN_COMPANY_SITE_JOBS` keeps deciding which sites are pressed at all.
- With `AI_MATCH_COMPANY_SITE_JOBS` unset, a run behaves exactly as today, except that a scored job's description is kept.

## Review Focus

1. Scoring must never apply to or press a company-site job. Pinned in Task 6's check (the fake portal counts `apply` and `openCompanySite` calls) and by review of the two readers in Task 5.
2. A company-site job that cannot be scored (no provider, the run's limit used up, an unreadable page) must never stop or fail the applications: `stopReason()` stays undefined and no failed record is written. Pinned in Tasks 3 and 6.
3. A score from an earlier resume text must never decide anything (the gate, the pre-skip, the press), yet must show on the dashboard marked as earlier. Pinned in Task 6 (a stale score counts as no score for the press) and Task 7.
4. A job scored twice shows its newer score in the row, the detail, the Skipped row of its opening, the exported file, the filters, and the sorts. Pinned in Task 7.
5. A kept description's file can never be written or read outside `data/job-descriptions`, whatever a site's job id or a request's id holds (`..`, slashes, a colon, a device name, upper case, 300 characters), and a description that cannot be kept never loses the score. Pinned in Tasks 2, 3, and 7.
6. A removed address is never written to and never sent, also when it was removed with a draft written; an address already emailed cannot be removed or deleted, and cannot be added again. Pinned in Tasks 10 and 11.
7. Lines written before this change (`job-matches.jsonl`, `email-outbox.jsonl`, records without `match`) read as before. Pinned in Tasks 7 and 10 with old-shaped lines.
8. An address typed by hand never reaches an AI request or a log line, and one that is refused (the owner's own, a no-reply kind, already listed, already emailed, not one plain address) is never stored and never written to. Pinned in Tasks 11 and 12.
9. A template email with a placeholder left unfilled, a part in square brackets, or a stray brace is never written; a template that cannot be used never holds up the AI's emails, and an AI that cannot write never holds up the template's. Pinned in Task 12.
10. A walk or check never sends a real email: no implementer command has Gmail's settings in reach. Held by the Global Constraints (no `.env` in a worktree) and checked in the whole-branch review of Part B.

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

### Task 2: The three settings and the kept descriptions' store

**Files:**
- Create: `src/storage/job-description-store.ts`
- Modify: `src/config/env.ts` (schema, `Config['ai']`, the mapping), `.env.example`, `README.md` (All settings)

**Interfaces:**
- Produces:
  - `config.ai.matchCompanySiteJobs: PortalId[]` from `AI_MATCH_COMPANY_SITE_JOBS`: site ids, comma-separated, in any case; `[]` when the line is absent, empty, or `none`; an unknown name is a problem named like `OPEN_COMPANY_SITE_JOBS`'s.
  - `config.ai.matchCompanySiteMaxPerRun: number` from `AI_MATCH_COMPANY_SITE_MAX_PER_RUN` (`intOr(30)`; a negative number is refused).
  - `config.ai.keepDescriptions: boolean` from `AI_MATCH_KEEP_DESCRIPTIONS` (`boolOr(true)`).
  - In `job-description-store.ts`:
    - `export const JOB_DESCRIPTIONS_DIR = 'job-descriptions'`
    - `export interface KeptDescription { applicationId: string; title: string; company: string; url: string; at: string; text: string }`
    - `export function descriptionFile(dir: string, applicationId: string): string | undefined`
    - `export class JobDescriptionStore { constructor(dir: string, log: Logger); keep(job: Pick<JobRef, 'portal' | 'id' | 'title' | 'company' | 'url'>, text: string, at: string): Promise<boolean>; read(applicationId: string): Promise<KeptDescription | null> }`

- [ ] **Step 1: `descriptionFile`.** The id must be `<site>:<job id>` with a site id from `SITES` and a job id that is not empty; anything else gives undefined. A job id of 1 to 120 characters, all from `a-z 0-9 _ -` (lower case only, since Windows file names ignore case), names the file `<dir>/<site>/j-<job id>.json`. Any other job id names it `<dir>/<site>/h-<the first 32 hex characters of the job id's SHA-256>.json`. The id is split at its first colon.
- [ ] **Step 2: The store.** `keep` trims the text, gives false for an empty one, cuts it at `MAX_JD_TEXT_CHARS` (from `jd-text-store.ts`), makes the site's folder, writes the file beside itself and renames it over, and gives true; a job kept already is written again. `read` gives null for an id `descriptionFile` refuses, a missing file, one that does not parse, or one without a `text` string.
- [ ] **Step 3: The settings** in `env.ts`, the site list parsed in the same helper style as `companySiteOpens` but with no default sites.
- [ ] **Step 4: Document them.** `.env.example`: the three lines in the AI match block, each with a comment. README All settings: one row each.
- [ ] **Step 5: Verify**

Run: `npm run typecheck`. Expected: exit 0.
Scratch check over a scratch folder: `keep` then `read` round trip (title, company, url, at, text); `descriptionFile(dir, 'naukri:123')` ends in `naukri` then `j-123.json`; for `naukri:../../x`, `naukri:a/b`, `naukri:a\\b`, `naukri:CON`, `naukri:ABC`, and a 300-character job id, the file's folder is exactly `<dir>/naukri` and its name starts `h-`; `naukri:con` is `j-con.json`; `mars:1`, `naukri:`, and `nocolon` give undefined; a text of 25,000 characters reads back as 20,000; a second `keep` replaces the first; `read('naukri:../../x')` gives null without touching anything outside the folder. `parseConfig` with `AI_MATCH_COMPANY_SITE_JOBS=pluto` names the setting in its problem; absent and `none` give `[]`; `Naukri, indeed` gives both; `AI_MATCH_KEEP_DESCRIPTIONS` absent gives true.

- [ ] **Step 6: Commit**

```bash
git add src/storage/job-description-store.ts src/config/env.ts .env.example README.md
git commit -m "feat: the AI_MATCH_COMPANY_SITE_JOBS, AI_MATCH_COMPANY_SITE_MAX_PER_RUN, and AI_MATCH_KEEP_DESCRIPTIONS settings, and a file per scored job's description"
```

### Task 3: The matcher's entry for company-site jobs, and keeping each scored description

**Files:**
- Modify: `src/matching/run-matching.ts`, `src/matching/job-matcher.ts` (only if the request's job type lacks `url`), `src/commands/apply.ts`, `src/portals/create-portal.ts` (`PortalDeps`)

**Interfaces:**
- Consumes: Task 2's `config.ai.matchCompanySiteJobs`, `matchCompanySiteMaxPerRun`, `keepDescriptions`, `JobDescriptionStore`.
- Produces, on `RunMatching`:
  - `scoreCompanySite: MatchJob`: as `matchJob`, but a request counts toward the run's company-site limit; with none left it answers `{ kind: 'unscored', reason: COMPANY_SITE_LIMIT_REASON }` without a request; when no provider can score it answers unscored, sets nothing on `stopReason()`, and every later call answers unscored without a request. A fresh stored score is returned at no cost.
  - `companySiteLeft: () => number` (`Infinity` with no limit; `0` once no provider could score).
  - `freshMatches: () => ReadonlyMap<string, JobMatchLine>` (the scores made from the run's resume text, by `<site>:<jobId>`, those made in this run included).
  - `export const COMPANY_SITE_LIMIT_REASON = "the run's company-site scores are used up"`.
  - `runMatching` takes `companySiteMaxPerRun?: number` (`0` or undefined: no limit) and `descriptions?: Pick<JobDescriptionStore, 'keep'>`.
  - `PortalDeps.scoreCompanySite?: MatchJob`.

- [ ] **Step 1: Extend `runMatching`.** Share the stored-score lookup, the request, and the store write between the two entries; only the limit, the provider failure, and the log wording differ. A company-site score logs `match <score> of 100 for <job> (<provider>), a company-site job: <summary>`.
- [ ] **Step 2: Keep the description.** Right after a score's line is stored (either entry), `descriptions.keep(job, request.description, line.at)`. A failure there is caught: the first one in a run logs a warning, `a job description could not be kept (<why>); the scores are not affected`, later ones log nothing, and the verdict is returned as if it had been kept. A score reused from the store keeps nothing.
- [ ] **Step 3: Wire `apply.ts`.** `const scoreSite = config.ai.matchCompanySiteJobs.includes(context.portal)`. Build the store, `known`, and `matching` when `config.ai.matchJobs || scoreSite`, with `descriptions: new JobDescriptionStore(join(dataDir, JOB_DESCRIPTIONS_DIR), log)` when `config.ai.keepDescriptions`. Portal deps: `matchJob` only when `config.ai.matchJobs`; `scoreCompanySite: matching.scoreCompanySite` only when `scoreSite` and `config.ai.providers.length > 0`. `knownLowMatch` goes to the runner only when `config.ai.matchJobs`. The existing "AI match is on" line stays under `config.ai.matchJobs` and gains `; <n> from an earlier resume text are not reused` when n > 0. With `scoreSite`: `company-site jobs are scored on <Site>, up to <n> a run (AI_MATCH_COMPANY_SITE_MAX_PER_RUN)` (`with no limit` for 0), or, with no provider, `company-site jobs cannot be scored on <Site>: AI_PROVIDERS lists no provider`.
- [ ] **Step 4: Verify**

Run: `npm run typecheck`. Expected: exit 0.
Scratch check with a fake matcher, an in-memory store, and a fake `descriptions`: limit 2 gives two requests and a third answer of `COMPANY_SITE_LIMIT_REASON` with the matcher not called; a fresh stored score costs no request, leaves `companySiteLeft()` unchanged, and keeps no description; a stale stored score (another hash) is requested again and the new line is what `freshMatches()` holds; a matcher answering `unavailable` leaves `stopReason()` undefined, `companySiteLeft()` at 0, and the next call unscored without a request; `matchJob` on the same instance still sets `stopReason()` as today; each new score calls `keep` once with the job and the text handed in; a `keep` that throws still gives the verdict, with one warning over three failures.

- [ ] **Step 5: Commit**

```bash
git add src/matching src/commands/apply.ts src/portals/create-portal.ts
git commit -m "feat: the matcher scores company-site jobs within a per-run limit that never stops applications, and keeps each scored job's description"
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
git commit -m "feat: a company-site job whose page is open is scored there when its site is listed in AI_MATCH_COMPANY_SITE_JOBS"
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
- Produces, on `RunDeps`: `scoreCompanySite?: MatchJob`; `companySiteLeft?: () => number`; `freshMatches?: () => ReadonlyMap<string, Pick<JobMatchLine, 'score' | 'at'>>`; `companySiteMinScore?: number` (set only when the site is listed in `AI_MATCH_COMPANY_SITE_JOBS`: the least score an opening needs to be pressed).

- [ ] **Step 1: The openings' scores.** A function inside `runApply`, `openingScores(): Promise<Map<string, { score: number; at: string }>>`: the newest fresh score per opening (`jobGroupKey`), found by joining `freshMatches()` with this site's records (`deps.applications.readAll()`, read only when `deps.freshMatches` is set) and the run's own `companySiteJobs`.
- [ ] **Step 2: The scoring pass**, `scoreCompanySiteJobs(applied)`, called just before `openCompanySiteJobs` under the same condition (`summary.stoppedBecause === undefined || endedAtLimit`), and only when `deps.scoreCompanySite` and `portal.readCompanySiteJob` are both there. Due: the `companySiteJobs` entries whose opening has no score, that are not in `handOpenings`, and whose job is not in `applied`; newest `postedAt` first, undated last. For each, while `companySiteLeft() > 0` and no stop is asked (`deps.shouldStop`, `stoppedByCaller`): wait `randomDelayMs(site.minDelayMs, site.maxDelayMs)`, call `portal.readCompanySiteJob`, then `deps.scoreCompanySite` with `descriptionText(read.description)`. A score appends a record `{ status: 'skipped', reason: EXTERNAL_APPLY_REASON, job: read.job, match, questionsAsked: 0, dryRun: site.dryRun }` and keeps the description's links and emails exactly as the loop does for an outcome's description (lift that block into one helper both call). It ends on `read.stop`, on `COMPANY_SITE_LIMIT_REASON`, or on three jobs in a row that gave no description or no score; a `FatalPortalError` is logged and thrown as in the opens. One closing info line: `company-site jobs on <Site>: scored <a>, <b> could not be read or scored, <c> wait for a later run`. It touches no cap, no failure count, and no skipped count.
- [ ] **Step 3: The press by score.** In `openCompanySiteJobs`, when `deps.companySiteMinScore` is set: `due` keeps only openings whose score from `openingScores()` is at or above it, and one info line counts the others: `<n> company-site jobs are not opened on <Site>: <m> scored below <min>, <k> have no score yet`. The dry-run line counts what is kept.
- [ ] **Step 4: `apply.ts`** passes the four deps when the site is listed and a provider is set; `companySiteMinScore` is `config.ai.matchMinScore`.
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

### Task 7: The dashboard's data: latest scores, filters, the kept description

**Files:**
- Modify: `src/dashboard/aggregate.ts`, `src/dashboard/routes.ts`, `src/dashboard/request-guard.ts`, `src/dashboard/server.ts` (`DashboardDeps`, `DashboardSettings`), `src/commands/dashboard.ts`

**Interfaces:**
- Consumes: `JobMatchStore.latestById` (`src/storage/job-match-store.ts`); Task 1's `resumeHashOf`, `readResumeState`; Task 2's settings and `JobDescriptionStore`.
- Produces:
  - `DashboardDeps.matches: Pick<JobMatchStore, 'latestById'>`; `DashboardDeps.resumeHash: () => string | null` (the hash of `candidateFor(profile, resume).text`, null when the profile cannot be read); `DashboardDeps.descriptions: Pick<JobDescriptionStore, 'read'>`.
  - `DashboardData.matches: ReadonlyMap<string, JobMatchLine>`; `DashboardData.resumeHash: string | null`.
  - `Row['match']`: `{ score: number; summary: string; at: string | null; stale: boolean } | null`: the store's newest line for the row's id when there is one, else the record's match with `at: null, stale: false`. `stale` is true when `resumeHash` is known and the line's differs.
  - `Detail['match']` adds `at` and `stale`, and takes `met`, `gaps`, `provider`, `model` from the same line as the score.
  - `SkippedJob['match']`: the newest match among the opening's postings.
  - `RowFilter`: `aiMin?: number; aiMax?: number; aiScored?: boolean`. `SORT_KEYS` gains `'aiScore'`. Query parameters `aiMin`, `aiMax` (whole numbers 0 to 100, `aiMin <= aiMax`), `ai` (`scored` or `unscored`), read for `/api/applications` and `/api/export.csv`.
  - `SkippedQuery`: `scoreMin?`, `scoreMax?`, `scored?: boolean`; `SKIPPED_SORT_KEYS` gains `'score'`; parameters `scoreMin`, `scoreMax`, `scored` (`yes` or `no`). The tab counts and reason counts follow the score filter.
  - `CSV_HEADER` gains `ai_score` and `ai_score_from` (`current resume`, `earlier resume`, or empty).
  - `DashboardSettings.aiMatch: { on: boolean; minScore: number; companySiteSites: PortalId[]; companySiteMaxPerRun: number; keepDescriptions: boolean }`. The responses of `/api/applications` and `/api/skipped` gain `aiMinScore: number` (that `minScore`), which the pages hand to the score chip; `/api/skipped` also gains `companySiteScored: PortalId[]` (that `companySiteSites`).
  - `GET /api/applications/:id/description`: 200 `{ text: string, at: string }`, or 404 with a message when none is kept. The id is checked as the detail route checks it, and the file is found by the store only (never built from the id in the route).
  - The health payload gains `aiMatch: { on, minScore, companySiteSites: [{ id, on }], companySiteMaxPerRun, keepDescriptions, resumeSince: string | null, resumeChangedSinceLastRun: boolean, scores: { current: number; earlier: number } }`. No hash leaves the server.

- [ ] **Step 1: Load the scores and the hash** in `loadDataset`, and build `Row.match` from them. A malformed line of `job-matches.jsonl` is skipped by the store as today.
- [ ] **Step 2: Filters, sorts, the exported file**, with a row without a score sorting last in either direction, as the other optional keys do.
- [ ] **Step 3: The Skipped rows' score and query.**
- [ ] **Step 4: The description route and the health block.**
- [ ] **Step 5: Verify**

Run: `npm run typecheck`. Expected: exit 0.
Scratch check over a made-up data folder, calling the route handlers or `buildDataset` directly: a job scored twice (an old hash, then the current) shows the newer score with `stale: false`; a job scored only under an old hash shows it with `stale: true`; a record with `match` and no store line still shows; a record without `match` and no line shows none; `aiMin=70` keeps only rows at 70 or more, `ai=unscored` only unscored ones, `sort=aiScore` orders with unscored last; an opening of two postings scored 40 then 80 shows 80; the exported file has the two columns; a malformed `job-matches.jsonl` line does not fail the request; the description route gives a kept text, 404 for a job with none, and 404 (never a file outside the folder) for the ids `naukri:../../x` and `naukri:..%2F..%2Fx`; the health block counts current and earlier scores and holds no hash.

- [ ] **Step 6: Commit**

```bash
git add src/dashboard src/commands/dashboard.ts
git commit -m "feat: the dashboard reads each job's latest score, filters and sorts by it, and serves the kept description"
```

### Task 8: The dashboard's pages

**Files:**
- Modify: `src/dashboard/public/js/components/chip.js`, `src/dashboard/public/css/components.css`, `src/dashboard/public/js/pages/applications.js`, `pages/skipped.js`, `pages/pipeline.js`, `pages/health.js`, `components/application-sections.js`, `components/application-detail.js` if the sections are listed there

**Interfaces:**
- Consumes: Task 7's row fields, query parameters, route, `aiMinScore`, and `companySiteScored`.
- Produces: `export function scoreChip(match, minScore)` in `chip.js`: the number out of 100, tone `ok` at or above `minScore` and neutral below, a dashed outline (`chip--stale`) when `match.stale`, and a title of the form `AI score 72 of 100, 12 Nov: <summary>`, ending `(made from an earlier resume text)` when stale.

- [ ] **Step 1: Applications.** A column `{ key: 'ai', label: 'AI score', optional: true, sort: 'aiScore' }` beside Match, shown by default. A filter group "AI score" with the choices of the spec, section 3.7, kept in the page's state and address as `ai` (`pass`, `below`, `85`, `70`, `none`) and sent as `aiMin`, `aiMax`, `ai`. Its label chip reads like the other filters'.
- [ ] **Step 2: Skipped.** A Score column with sort `score`, the same filter as Applications, and one line under the page's note from `companySiteScored`: `Company-site jobs are scored on <the sites, by name> (AI_MATCH_COMPANY_SITE_JOBS in .env).`, or, when the list is empty, `Company-site jobs are not scored. To score them, set AI_MATCH_COMPANY_SITE_JOBS in .env to the sites, for example naukri.`
- [ ] **Step 3: Pipeline, detail, Health.** Each card shows `scoreChip` when the row has a match. The detail's AI match section adds when the score was made and the earlier-resume note. The detail gets a **Job description** section, closed at first: opened, it asks `GET /api/applications/:id/description` once and shows the text as plain text that wraps, with `Kept <relative time>` above it, or `No description is kept for this job.` on a 404. Health gets the AI match block of the spec, section 3.7, with a warning line when `resumeChangedSinceLastRun`.
- [ ] **Step 4: Verify**

Run: `npm run typecheck`. Expected: exit 0.
Walk, headless, both themes, no console errors, on a made-up data folder that has current, earlier, and missing scores and one kept description: every page; filter and sort by score on Applications and Skipped; open a detail and its Job description section. The controller then walks Applications, Skipped, Pipeline, Health, and one detail panel on the owner's data on port 3017, pressing nothing, stops the dashboard, and confirms the port is free.

- [ ] **Step 5: Commit**

```bash
git add src/dashboard/public
git commit -m "feat: the AI score on every job with its filter, and the kept job description in the detail panel"
```

### Task 9: The README, the dry runs, review, and merge

**Files:**
- Modify: `README.md`, `.env.example` (comments only, if Task 2 left any gap)

- [ ] **Step 1: README.** AI match: a part on company-site jobs (the `.env` line, what is read, after the applications, one score per opening, the per-run limit, the press rule, that it needs no `AI_MATCH_JOBS`), on the resume (scores are remade after a change, the dashboard keeps the earlier ones, where the change is recorded), and on the kept descriptions (where, what for, how to turn the keeping off, about how much room they take). Applications, Skipped, Pipeline, Health, and Application details: the score, the filter, the description. During a run: one bullet. Applying on Indeed: scoring opens each company-site job's page once. Where things are: `resume-state.json`, `job-descriptions/`. Every place the README says a company-site job is never scored (the AI match section says so twice) is brought in line with the setting.
- [ ] **Step 2: Settings check.** Every key of `createEnvSchema` has a line in `.env.example`.
- [ ] **Step 3: Dry runs (controller).** From the main checkout, with the worktree's code:

```bash
DRY_RUN=true MAX_APPLICATIONS_PER_RUN=1 NAUKRI_MAX_PAGES=1 SYNC_AFTER_RUN=false OPEN_COMPANY_SITE_JOBS=none AI_MATCH_COMPANY_SITE_JOBS=naukri AI_MATCH_COMPANY_SITE_MAX_PER_RUN=3 npx tsx .worktrees/company-site-scores/src/cli.ts apply --portal naukri
```

Expected: after the run's last job, up to three `match <n> of 100 ... a company-site job` lines and the closing line; three new records skipped as `external_apply` with a match; three more files under `data/job-descriptions/naukri`; no Apply and no company-site press. The same command again: those three openings are not read again, and the next three are. Then Indeed with `INDEED_DRY_RUN=true INDEED_MAX_APPLICATIONS_PER_RUN=1 INDEED_MAX_PAGES=1 AI_MATCH_COMPANY_SITE_JOBS=indeed AI_MATCH_COMPANY_SITE_MAX_PER_RUN=2`. Then one Naukri run with `AI_MATCH_COMPANY_SITE_JOBS=none`: no company-site read, records as today.
- [ ] **Step 4: Walk** the dashboard on the owner's data: the scored jobs show their scores on Skipped; the filter finds them; a detail shows the kept description (its length only is reported).
- [ ] **Step 5: Review and merge.** A whole-branch review by a fresh reviewer, against the spec and the Review Focus; fix every Critical and Important finding and verify again; merge into `main` with a merge commit, typecheck on `main`, push, remove the worktree (the junction first) and the branch.

```bash
git add README.md .env.example
git commit -m "docs: company-site scores, the kept scores and descriptions, and the AI score on the dashboard, in the README"
```

---

## Part B: the Emails page's remove, add, and template (branch `feat/emails-by-hand`)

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
  - `export function parseAddressesBody(body: unknown): WriteResult<{ addresses: string[] }>` in `write-guard.ts` (1 to 100 strings, each of at most 254 characters, trimmed and lower-cased, doubles dropped) and `parseRemoveBody` (the same plus `removed: boolean`).
  - `POST /api/emails/remove` of `{ "addresses": [...], "removed": true|false }` through the write guard; 409 while a job is going.

- [ ] **Step 1: The store.** `latest()` treats a `cleared` line as no entry; old files hold none, so they read as before.
- [ ] **Step 2: `setRemoved`** in `outreach.ts`, and the service's `setRemoved`, `states`, and counts.
- [ ] **Step 3: The contacts rows and the route.**
- [ ] **Step 4: Verify**

Run: `npm run typecheck`. Expected: exit 0.
Scratch check with a fake writer, a fake transport, and an outbox file in a scratch folder: an address removed before writing gets no email on Write emails and is not in `waiting`; put back, the next Write emails writes it; a draft removed is not sent by Send all, and put back is a draft again and is sent; a sent address is refused; a call while writing gives the error and changes nothing; an address the page does not list is refused; `latest()` over a file written before this change reads the same entries as before; the contacts query with `state=removed` lists only removed addresses; a body of 101 addresses is refused; no address appears in the log lines.

- [ ] **Step 5: Commit**

```bash
git add src/storage/email-outbox-store.ts src/email src/dashboard
git commit -m "feat: an address can be removed from the Emails page before or after its email is written, and put back"
```

### Task 11: Addresses added by hand

**Files:**
- Create: `src/storage/added-emails-store.ts`
- Modify: `src/email/recipients.ts`, `src/email/dashboard-outreach.ts`, `src/dashboard/contacts.ts`, `src/dashboard/routes.ts`, `src/dashboard/write-guard.ts`, `src/dashboard/records.ts` (`DATA_FILES`), `src/dashboard/server.ts` or `src/commands/dashboard.ts` where the contacts rows get their inputs

**Interfaces:**
- Consumes: Task 10's `OutboxStore.clear`, `parseAddressesBody`, `OutreachService.states`.
- Produces:
  - In `added-emails-store.ts`: `export const ADDED_EMAILS_FILE = 'email-added.jsonl'`; `export interface AddedAddress { address: string; name?: string; company?: string; role?: string; at: string }` (the address in lower case); `export class AddedEmailsStore { constructor(path: string, log: Logger); latest(): Promise<Map<string, AddedAddress>>; put(entry: Omit<AddedAddress, 'at'>, at?: Date): Promise<AddedAddress>; remove(address: string, at?: Date): Promise<void> }`. `remove` appends `{ address, deleted: true, at }`; `latest()` gives each address's newest line in the order first added, and forgets an address at a `deleted` line. A line that does not fit is skipped with a warning that gives its line number and never its content.
  - `Recipient` gains `source: 'jd' | 'added'` and `name?: string`; `site`, `jobId`, and `applicationId` become optional (absent for `added`). An added recipient has `title` = the role or `''`, `company` = the company or `''`, `description: ''`, `descriptionSource: 'none'`.
  - `recipientsFrom` takes `added?: ReadonlyMap<string, AddedAddress>`: a hand-added address is a recipient under the same exclusions as a found one (one plain address, not the owner's own, not a role address, not already emailed). When an address is both found and added, the added one is the recipient. Found recipients come first, as today; added ones follow in the order added.
  - `OutreachService.add(input: { addresses: readonly string[]; name?: string; company?: string; role?: string }): Promise<{ added: number; updated: number; refused: Array<{ address: string; why: string }> } | { error: string }>`
  - `OutreachService.deleteAdded(addresses: readonly string[]): Promise<{ deleted: number; refused: Array<{ address: string; why: string }> } | { error: string }>`
  - Both give `{ error: 'emails are being written or sent: press Stop first' }` while a job is going.
  - `add` checks each address in this order and refuses it at the first that applies, with exactly these reasons: `not one plain email address`; `your own address`; `an address no one reads for applications` (`isRoleAddress`); `already emailed, or may have been` (outbox `sent`, `unknown`, or `sending`); `already listed, found in a job description` (any email line of `jd-contacts.jsonl` holds it); and, for an address added before that has any outbox entry, `it has an email written, or is removed: delete the address and add it again to change it`. An address added before with no outbox entry has its details replaced and counts in `updated`. Anything else is stored and counts in `added`.
  - `deleteAdded`'s reasons, exactly: `not an address you added`; `already emailed, or may have been, so it is kept` (outbox `sent`, `unknown`, or `sending`). Deleting appends the store's `deleted` line and, when the outbox holds an entry for the address, clears it.
  - `export function parseAddEmailsBody(body: unknown): WriteResult<{ addresses: string[]; name?: string; company?: string; role?: string }>`: the addresses as `parseAddressesBody` reads them; `name` at most 80 characters, `company` at most 120, `role` at most 160, each one line with control characters dropped and spaces collapsed, an empty one left out; a `name` with more than one address is refused with `a name goes with one address`.
  - `POST /api/emails/add` and `POST /api/emails/delete` through the write guard; 409 while a job is going.
  - `ContactRow.added?: { name: string | null; company: string | null; role: string | null } | null`. `contactRows(lines, query, dayKey, added?)`: a hand-added address is a row (`sites: []`, `jobs: []`, `firstSeenAt` its `at`) whatever sites the query asks for; the date range goes by `at`; the search also matches its name, company, and role. An address both found and added is one row with its jobs and `added` set.
  - `CONTACTS_CSV_HEADER` gains `source` (`job description`, `added by hand`, or `both`); an added row's `titles` is its role and `companies` its company.
  - `DATA_FILES` gains `ADDED_EMAILS_FILE` beside `email-outbox.jsonl`.

- [ ] **Step 1: The store.**
- [ ] **Step 2: The recipients.** Every use of `recipient.site`, `jobId`, and `applicationId` is checked against their now being optional.
- [ ] **Step 3: `add` and `deleteAdded`** in the service, the two body parsers, and the two routes.
- [ ] **Step 4: The contacts rows and the exported file.**
- [ ] **Step 5: Verify**

Run: `npm run typecheck`. Expected: exit 0.
Scratch check over a scratch folder with made-up addresses on `example.com`: three addresses added with a company and a role are recipients with `source: 'added'`; adding one again with another company counts in `updated` and the recipient holds the new one; each refusal above is met with its exact reason and stores nothing (the owner's own, `no-reply@example.com`, `two@example.com, three@example.com` as one string, one found in a made-up `jd-contacts` line, one whose outbox entry is `sent`); a `name` with two addresses is refused by the parser; deleting an added address removes its row and its draft, and adding it again starts with no email; deleting one that is `sent` is refused; `deleteAdded` of a found address is refused; an added address still shows when the contacts query names one site; a store file holding a line that is not JSON reads the others and warns with a line number only; no address appears in any log line.

- [ ] **Step 6: Commit**

```bash
git add src/storage/added-emails-store.ts src/email src/dashboard src/commands/dashboard.ts
git commit -m "feat: email addresses can be added by hand on the Emails page, changed, and deleted"
```

### Task 12: The owner's template

**Files:**
- Create: `src/email/template.ts`, `profile/email-template.example.txt`
- Modify: `.gitignore`, `src/config/env.ts`, `.env.example`, `src/email/email-writer.ts` (the sign-off cut shared), `src/email/outreach.ts`, `src/email/dashboard-outreach.ts`, `src/dashboard/contacts.ts` (the row's state gains `'needs_detail'`)

**Interfaces:**
- Consumes: Task 11's `Recipient.source`, `Recipient.name`.
- Produces:
  - `config.email.templatePath: string` from `EMAIL_TEMPLATE_PATH` (`stringOr('./profile/email-template.txt')`).
  - In `template.ts`:
    - `export interface EmailTemplate { subject: string; body: string }` (as written, placeholders in)
    - `export type TemplateRead = { ok: true; template: EmailTemplate } | { ok: false; problem: string }`
    - `export function parseTemplate(raw: string): TemplateRead`
    - `export function loadTemplate(path: string): TemplateRead`
    - `export type TemplateField = 'name' | 'company' | 'role'`
    - `export function renderTemplate(template: EmailTemplate, values: Partial<Record<TemplateField, string>>): { ok: true; subject: string; body: string } | { ok: false; missing: TemplateField[] }`
    - `export function missingFields(template: EmailTemplate, values: Partial<Record<TemplateField, string>>): TemplateField[]`
  - `export function cutSignOff(lines: string[]): string[]` in `email-writer.ts`, used by `parseEmailReply` and `parseTemplate`.
  - `OutreachDeps.template: () => TemplateRead`.
  - `OutreachView.setup.template: { ok: boolean; path: string; problem: string | null }`; `OutreachView.counts.waitingAdded: number` (hand-added addresses with no email written); `DraftView.fromTemplate: boolean`.
  - `OutreachService.states()` gives `'needs_detail'` for a hand-added address with no email written when the template can be read and asks for a detail the address lacks.

- [ ] **Step 1: `parseTemplate`.** Line endings of either kind. Lines whose first character is `#` are dropped. The first line left that is not blank must start `Subject:` (any case); the rest is the body, its blank lines at both ends dropped, runs of three or more line breaks made two, and a sign-off near its end cut with `cutSignOff`. A placeholder is `{name}`, `{company}`, or `{role}`, or one with fallback words after a bar, `{company|your company}` (the words hold no brace, bar, or line break, and may be empty). Problems, exactly, the first that applies:
  - `the first line must be "Subject: ..."`
  - `the subject is empty`
  - `the subject has <n> characters, more than 150`
  - `the body is empty`
  - `the body has <n> characters, more than 5000`
  - `{<word>} is not a placeholder: use {name}, {company}, or {role}` (a braced word that is none of the three)
  - `a { or } that is not part of a placeholder`
  - `a part in [square brackets] is still to be replaced with your own words`
- [ ] **Step 2: `loadTemplate` and `renderTemplate`.** A missing file gives `no template yet: copy profile/email-template.example.txt to <path> and write your email`; one that cannot be read gives `the template could not be read (<why>)`. `renderTemplate` fills each placeholder with its value when one is given and not blank, else its fallback words, else counts the field as missing; with any missing it gives `{ ok: false, missing }` (each field once, in the order name, company, role). A filled-in value is used as typed, also when it holds a brace.
- [ ] **Step 3: The example file**, exactly this, and `!profile/email-template.example.txt` in `.gitignore` under the two other exceptions:

```text
# The email sent to the addresses you add by hand on the dashboard's Emails page.
# Copy this file to profile/email-template.txt and write your own words in it.
# Lines starting with # are notes and are never sent.
#
# The first line is the subject. Everything after it is the body.
# {name}, {company} and {role} are filled from what you typed when you added the address.
# {company|your company} says what to write when you typed none. A placeholder without
# such words, for a detail you did not type, leaves that address's email unwritten.
# Replace every part in [square brackets]: no email is written while one is left.
# Write no sign-off, name, phone, or email address at the end: the tool adds "Best regards,"
# with your name, phone, and address, and attaches your resume PDF.

Subject: Application for {role|a suitable role} at {company|your company}

Hello {name|there},

I am writing about {role|a suitable role} at {company|your company}. [Say in one or two sentences who you are: your title, your years of experience, and what you work with.]

[Say in two or three sentences what you have done that fits: the work, and a result or two.]

My resume is attached. I would be glad to talk at a time that suits you.
```

- [ ] **Step 4: `writeAll`.** The addresses with no outbox entry are split into hand-added and found. The hand-added come first: the template is read through `deps.template()`; when it cannot be used none of them is written; else each is rendered from `{ name, company, role }` and, when nothing is missing, stored as a draft `{ address, status: 'draft', subject, body, title: <role>, company, provider: 'template', writtenAt }`. The writer (`deps.writer()`) is asked for only when there is a found address to write, and after the hand-added are done; its error, or no provider answering, ends the job as today without undoing the template's emails. `total` is all the addresses to write. The closing message says how many were written and how many of those came from the template, and, each only when not zero: how many hand-added addresses wait for the template with its problem; how many need a detail, naming the placeholders (`2 need a detail your template asks for ({company}): add them again with it, or give the placeholder fallback words`); how many the AI could not write. With nothing to write it stays `every address has an email written already`. The log line counts and names no address.
- [ ] **Step 5: The service.** `template: () => loadTemplate(fresh().email.templatePath)`; the view's `setup.template` and `counts.waitingAdded`; `fromTemplate` from `provider === 'template'`; `states()` as above.
- [ ] **Step 6: Document.** `.env.example`: `EMAIL_TEMPLATE_PATH` in the email block with a comment.
- [ ] **Step 7: Verify**

Run: `npm run typecheck`. Expected: exit 0.
Scratch check: the example file parses to the square-brackets problem; the example with its two bracketed parts replaced parses, and renders for `{}` to a subject `Application for a suitable role at your company` and a body starting `Hello there,` with no brace left; for `{ name: 'Asha', company: 'Acme', role: 'Backend Engineer' }` the three show; a template with `{company}` and no fallback gives `missing: ['company']` for `{}`; `{salary}` gives its problem; `Hello {name` gives the stray-brace problem; a template with no `Subject:` line, an empty body, a subject of 151 characters, and a body of 5,001 each give their problem; a body ending `Best regards,` and a name line has both cut; `# note` lines never show; CRLF input parses the same. With a fake writer that counts its calls and a scratch outbox: two hand-added addresses and one found one give three drafts, the writer called once and never with a hand-added address or its details; with `deps.writer` giving an error the two template drafts are still written and the message says so; with a template that cannot be used the found one is still written and the message gives the template's problem; a hand-added address missing a detail is not written and is counted; a second press writes nothing new; the two template drafts have the same body and both are stored.

- [ ] **Step 8: Commit**

```bash
git add src/email src/config/env.ts .env.example .gitignore profile/email-template.example.txt
git commit -m "feat: hand-added addresses get the owner's own template (profile/email-template.txt), written with no AI request"
```

### Task 13: The Emails page, the README, review, and merge

**Files:**
- Modify: `src/dashboard/public/js/pages/contacts-page.js`, `pages/email-outreach.js`, `pages/emails.js`, `src/dashboard/public/css/pages.css` or `components.css`, `README.md`

**Interfaces:**
- Consumes: Tasks 10 to 12's row fields, query parameter, counts, view fields, and routes.

- [ ] **Step 1: The list's actions.** For the email kind only: an action column whose buttons are **Remove** for `waiting`, `needs_detail`, `draft`, `failed`, and `skipped`, **Put back** for `removed`, and, on a hand-added row whose state is not `sent`, `unknown`, or `sending`, **Delete** (it asks to confirm). A row the page never writes to shows no action. A chip shows the state where it helps: `Needs a detail` for `needs_detail` (its title: `Your template asks for a company, role, or name this address was added without: add it again with it, or give the placeholder fallback words`), `Removed`, `Sent`, `Address refused`, `Unknown`. Two view buttons over the table, `In play` and `Removed (<n>)`, kept in the address as `state`. A toolbar button `Remove all <n> shown`, which asks to confirm as Send all does and removes every address the current search and view list, in requests of at most 100.
- [ ] **Step 2: Add email.** A toolbar button **Add email** opens a form in the page (no browser prompt): a box `Email addresses` (several lines; split on line breaks, commas, semicolons, and spaces), and three one-line boxes, `Company`, `Role`, and `Name of the person`, the last one disabled with a title saying why while more than one address is typed. **Add** sends them in requests of at most 100, then says in a toast how many were added and changed, and lists every refused address with its reason under the form, which stays open with only the refused ones left in the box; with none refused the form closes. **Cancel** closes it. A hand-added row's Found in cell reads `Added by hand`, with the role, the company, and the name when typed.
- [ ] **Step 3: The panel.** The note says the AI writes to addresses found in job descriptions and the template writes to the ones added by hand. A setup line for the template, shown when a hand-added address exists or the template is ready: `Template: <path> is used for the addresses you add by hand.` or `Template: <problem>.`. The line that counts addresses without an email adds `, <n> removed` when there are any. A written email from the template is marked `From your template`. After any remove, put back, add, or delete, the panel and the list both reload. While emails are being written or sent the list's buttons and the form's Add are disabled with the title `Press Stop first`.
- [ ] **Step 4: README.** In Emailing the addresses in job descriptions (renamed to cover both kinds): removing addresses before Write emails, what Removed means, that a written email can be removed and an emailed address cannot; adding addresses by hand (the form, what is refused and why, changing and deleting one); the template (copy the example, the subject line, the notes, the three placeholders and their fallback words, what stops an email from being written, that no AI is asked, that the sign-off and signature are added, that a changed template does not change written emails). In Links and Emails: the two views and the Added by hand rows. All settings: `EMAIL_TEMPLATE_PATH`. Where things are: `email-added.jsonl`, `profile/email-template.txt`, `profile/email-template.example.txt`.
- [ ] **Step 5: Verify**

Run: `npm run typecheck`. Expected: exit 0.
Walk, headless, both themes, no console errors, with a made-up data folder, a made-up profile, a made-up template, no Gmail settings, and a fake AI chain or `AI_PROVIDERS=none`: add three addresses with a company; see them listed as Added by hand; press Write emails and see three template emails written; remove one, see the counts change, put it back; delete one; add a refused address and see its reason; remove all shown under a search; the Removed view. Send all and Send me a test are never pressed. The controller then opens the Emails page on the owner's data in both themes and presses nothing.

- [ ] **Step 6: Review and merge**, as Task 9's Step 5.

```bash
git add src/dashboard/public README.md
git commit -m "feat: the Emails page's Remove, Put back, and Delete, its Add email form, and the template's state"
```

---

## Part C: Naukri's refresh timing out (branch `fix/naukri-refresh-timeout`)

### Task 14: Name the step, keep the page, wait for the lazy widget

**Files:**
- Modify: `src/portals/naukri/profile-refresh.ts`, `src/portals/naukri/selectors.ts`, `src/commands/refresh.ts`, `README.md`

**Interfaces:**
- Produces: failures that name their step (`the headline's edit control did not show`, `the headline box did not open`); `NaukriRefreshOptions.captureDir?: string`, set by the command to `<dataDir>/refresh-captures`.

- [ ] **Step 1: Name each wait** in `saveToggledHeadline` by catching its timeout and throwing the step's own line.
- [ ] **Step 2: Keep a copy on failure.** On a failed step, write the page's HTML to `captureDir` as `naukri-<YYYYMMDD-HHmmss>.html`, with email addresses and phone numbers masked as the Indeed captures are, at most 10 files kept (the oldest removed).
- [ ] **Step 3: Bring the widget into view.** Before waiting for the edit control, scroll `#lazyResumeHead` into view and allow 30 seconds; the box's wait stays at 15.
- [ ] **Step 4: Verify (controller).** `npm run typecheck`; then the Naukri refresh twice (`npx tsx .worktrees/naukri-refresh-timeout/src/cli.ts refresh --portal naukri` from the main checkout). Expected: `refreshed` both times. If it fails, read the copy's structure (never its text) and fix what it shows before going on.
- [ ] **Step 5: README** (If something goes wrong: where the copies are), review, merge.

```bash
git add src/portals/naukri src/commands/refresh.ts README.md
git commit -m "fix: the Naukri refresh waits for its lazy headline widget, names the step that timed out, and keeps a copy of the page"
```

---

## Part D: the README in depth (branch `docs/readme-in-depth`, after A, B, and C are merged)

### Task 15: Check the README against the code and write in what is missing

**Files:**
- Modify: `README.md`

- [ ] **Step 1: Take stock, from the code.** List every script in `package.json`; every key of `createEnvSchema` in `src/config/env.ts` with its default; every page under `src/dashboard/public/js/pages`; every file the tool writes in the data folder (`DATA_FILES` in `src/dashboard/records.ts`, and the folders `browser-profile`, `backups`, `job-descriptions`, `refresh-captures`, any captures folder); every file under `profile/`; and every way a run or a command stops and asks something of the owner (`FatalPortalError` messages, the `stoppedBecause` reasons, the refresh results, the Emails panel's setup lines).
- [ ] **Step 2: Compare with the README**, heading by heading, and write the gaps into the report: what is missing, what is thin (named but not explained: what it does, when to use it, what the owner sees, what to do next), and what no longer matches the code.
- [ ] **Step 3: Write them in**, in the README's own voice and layout: plain statements, the owner addressed as "you", each command with what it prints and what to do next, each setting in All settings with its default, each dashboard page with every column, filter, and button it has, each data file in Where things are. A table of contents at the top when the README has none. Nothing is stated that the code does not do; where the code could not settle a claim, the claim is left out and named in the report.
- [ ] **Step 4: Verify**

A scratch script counts: every `package.json` script name and every `createEnvSchema` key appears in `README.md`; every key appears in `.env.example`; every page file has a section that names it; every `DATA_FILES` name appears; every link to a file in the repository exists. Expected: zero missing on each. `npm run typecheck` exits 0 (no code changed).

- [ ] **Step 5: Review and merge.** A fresh reviewer checks a sample of at least 40 statements across the README against the code they describe and reports each that does not hold; fix them; merge into `main`, push, remove the worktree and the branch.

```bash
git add README.md
git commit -m "docs: the README checked against the code and filled in: every command, setting, dashboard page, data file, and stop"
```

---

## Part E: the owner's answers of 2026-11-21 (branch `feat/email-template-page`)

The design's section 9 is the requirement. Same Global Constraints. The owner's `.env` was updated by the controller (section 9); no task touches it.

### Task 16: The template's file routes, addresses typed by hand, and the template when no AI provider answers

**Files:**
- Modify: `src/email/template.ts`, `src/email/recipients.ts`, `src/email/outreach.ts`, `src/email/dashboard-outreach.ts`, `src/dashboard/routes.ts`, `src/dashboard/write-guard.ts`, `src/dashboard/contacts.ts` (only if a row's state for a hand-added role address needs it)

**Interfaces:**
- Produces, in `template.ts`:
  - `export const MAX_TEMPLATE_FILE_CHARS = 10000`
  - `export function readTemplateFile(path: string): { exists: boolean; text: string | null; read: TemplateRead }` (a missing file: `exists: false`, `text: null`, and `loadTemplate`'s missing-file problem; a file that cannot be read: `exists: true`, `text: null`, its problem)
  - `export async function saveTemplate(path: string, text: string): Promise<TemplateRead>`: makes the folder if missing; when a file is there, copies it to `<path>.previous` first (replacing an older `.previous`); writes the text beside the file and renames it over; answers `parseTemplate(text)`. Refuses (throws) a text over `MAX_TEMPLATE_FILE_CHARS` or holding a NUL.
- Produces, on `OutreachService`:
  - `template(): Promise<{ path: string; exists: boolean; text: string | null; example: string | null; ok: boolean; problem: string | null }>` (`example` is the text of `profile/email-template.example.txt` found from the project's own folder, as `src/commands/dashboard.ts` finds `package.json`; null when it cannot be read)
  - `saveTemplate(text: string): Promise<{ ok: boolean; problem: string | null } | { error: string }>` (the path is `settingsNow().email.templatePath`, never one from the request)
- Produces, in `write-guard.ts`: `export function parseTemplateBody(body: unknown): WriteResult<{ text: string }>` (`text` a string of at most `MAX_TEMPLATE_FILE_CHARS` characters with no NUL; anything else refused, an unknown field included).
- Routes: `GET /api/emails/template` answers the service's `template()`; `POST /api/emails/template` of `{ "text": ... }` through the write guard answers `{ saved: true, ok, problem }`. Both listed in the route comment.
- `recipientsFrom`: the no-reply or support kind of address (`isRoleAddress`) is left out only for an address found in a job description; an address added by hand passes.
- `add`: no refusal for a no-reply or support kind of address (`ROLE_ADDRESS` goes); the refusal `FOUND` applies only when the found address is one the page writes to (so a found no-reply or support address can be added by hand). Every other refusal and its order stand.
- `writeAll`: when the writer cannot be set up (`'error' in writer`) or no provider answers (`writer.unavailable`), every found address not yet written is written from the template read at the start of the press (the same read the hand-added ones used, or one read then when there were none), with `{ company: recipient.company, role: recipient.title }` (no name), through `renderTemplate`, stored as a draft with `provider: 'template'`. A found address whose render is not ok waits and is counted with its reason, as a hand-added one is. An email the AI wrote that failed its checks stays as before (it waits for a later press). The closing message adds, only when not zero: `your template wrote <k> for addresses found in job descriptions, since no AI provider answered (<why>)` or `your template wrote <k> for addresses found in job descriptions, since the AI is not set up (<why>)`; when the template cannot be used, the found addresses wait and the message keeps the AI's reason and adds the template's problem. The log line counts and names no address.

- [ ] **Step 1: The template's file and its routes.**
- [ ] **Step 2: Addresses typed by hand.**
- [ ] **Step 3: The template when no AI provider answers.**
- [ ] **Step 4: Verify.** `npm run typecheck`. Scratch checks (made-up `example.com` data, a fake writer and a fake transport, a scratch folder for the template file): `saveTemplate` writes the file, keeps the old one as `.previous`, refuses 10,001 characters and a NUL, and answers the template's problem for an unusable text; the two routes over a made-up data folder (GET with no file gives `exists: false` and the example's text; POST then GET round trip; POST without the write header, with a path field, and with 10,001 characters refused; nothing outside the template's path written); `support@example.com` and `no-reply@example.com` added by hand are accepted and written from the template, and a found `support@example.com` is still never written on its own and can now be added by hand; `writeAll` with a writer that errors, and with one whose every call answers unavailable after one email, writes the remaining found addresses from the template (`{company}` and `{role}` from the job, `{name}` with its fallback or the address waiting), marks them `provider: 'template'`, and says so in the closing message; with the template unusable too, the found addresses wait and the message gives both reasons; an AI email that fails its checks twice still waits; the earlier tasks' checks of this area still pass.
- [ ] **Step 5: Commit.**

### Task 17: The template on the Emails page, and the README

**Files:**
- Modify: `src/dashboard/public/js/pages/email-outreach.js` (or a new `pages/email-template.js` the panel calls, if that keeps the panel's file focused), `src/dashboard/public/css/pages.css`, `README.md`

**Interfaces:**
- Consumes: Task 16's routes and fields.

- [ ] **Step 1: The Template part of the panel.** A heading `Your template`, the template's path, and its state (`Ready` or its problem); a button `Edit template` that opens a box holding the saved text (or, with no file, an empty box and `Start from the example`), with `Save` and `Cancel`. Save posts the text, then shows `Saved. Your template is ready.` or `Saved, but it cannot be used yet: <problem>.`, and the panel reloads. Cancel puts the saved text back and closes the box. Leaving the page or pressing Cancel with unsaved changes asks to confirm. The box shows how many characters are left of 10,000. The Template setup line now reads `Template: <path> writes the emails to the addresses you add by hand, and to the addresses found in job descriptions when no AI provider answers.`, shown always.
- [ ] **Step 2: README.** The emailing section: the template can be written on the Emails page or in the file, Save keeps the old one as `.previous`; an address you type in is accepted even when it is a no-reply or support kind of address; when no AI provider answers, the template writes the emails for addresses found in job descriptions, with the job's company and title; every place that says otherwise brought in line.
- [ ] **Step 3: Verify.** `npm run typecheck`; the headless walk in both themes over made-up data, no Gmail settings, `AI_PROVIDERS=none` (Send all, Send me a test, Send me this one never pressed): open the editor with no file, Start from the example, Save (the problem about square brackets shows), edit the brackets away, Save (ready), Cancel with changes asks; add `support@example.com` by hand and see it listed and written from the template; press Write emails with a found address and `AI_PROVIDERS=none` and see it written from the template and marked so; no console line. Stop the dashboard and confirm the port is free.
- [ ] **Step 4: Commit.**
