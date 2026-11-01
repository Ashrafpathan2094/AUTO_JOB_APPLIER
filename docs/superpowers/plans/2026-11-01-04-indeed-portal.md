# Indeed Portal Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or
> superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Add Indeed as a second job site, one site per run with both runnable at once, and make the dashboard show all sites or
one site at a time.

**Architecture:** A site list (`src/portals/sites.ts`) and per-site run settings let the existing runner, answer pipeline, and
records serve any site. Phase 0 studies Indeed's live pages with the owner logged in; phases 1 and 2 build the multi-site
groundwork and the site-aware dashboard on Naukri alone; phases 3 to 6 build the Indeed portal from phase 0's facts.

**Tech Stack:** Node.js 22, TypeScript strict ESM (extensionless relative imports in `src/`), tsx, Playwright 1.64 persistent
contexts in the installed Google Chrome (`src/core/browser.ts`), zod, the existing node:http dashboard with plain ES modules in
`src/dashboard/public/js/` (`.js` extensions, no build).

**Spec:** `docs/superpowers/specs/2026-11-01-indeed-portal-design.md` (approved by the owner on 2026-11-01, with the owner's answers
in its section 13). Read it before any task.

## Global Constraints

- No tests of any kind and no test files (owner's rule). A task is verified by `npm run typecheck`, by scratch scripts kept in the
  session scratchpad (never committed), by headless dashboard walks, and by capped live runs.
- No mention of AI or workflow tooling in commits, comments, or docs; no co-author trailers.
- Never open or print `.env`, `profile/profile.yaml`, or `profile/resume.txt`; inspect `data/` only as counts and shapes.
- Naukri behaves exactly as before: `npm run apply` still runs Naukri, Naukri keeps `data/browser-profile/`, and every Naukri
  setting keeps its name and default.
- Indeed is opened exactly as Naukri is, with the same launch helper (`launchNaukri` in `src/portals/naukri/session.ts`), visible,
  with a saved profile and no changed flags. No stealth plugins, proxies, or check-solving of any kind. A check pauses for the owner.
- Exact defaults: `INDEED_DOMAIN=in.indeed.com`, `INDEED_MAX_PAGES=3`, `INDEED_LIST_COMPANY_SITE_JOBS=true`,
  `INDEED_DRY_RUN=true`, `INDEED_MAX_APPLICATIONS_PER_RUN=10`, `INDEED_MAX_APPLICATIONS_PER_DAY=25`, `INDEED_MIN_DELAY_MS=8000`,
  `INDEED_MAX_DELAY_MS=20000`. `INDEED_KEYWORDS`, `INDEED_LOCATIONS`, `INDEED_JOB_AGE_DAYS`, and the three `INDEED_*` exclusion
  lines fall back to their `NAUKRI_*` twins when empty.
- Indeed's files: `data/indeed/browser-profile/`, `data/indeed/captures/`, `data/indeed/study/`. Run-in-progress files:
  `data/run-state-naukri.json` and `data/run-state-indeed.json`.
- The company limit counts each site on its own; no rule spans the two sites (owner's decision).
- Git: the working tree is shared with other sessions. Build in the worktree `.worktrees/indeed-portal` on branch
  `feat/indeed-portal` (create it with superpowers:using-git-worktrees), check `git branch --show-current` before every git write,
  and commit with `git commit -m "..." -- <paths>`.
- Dashboard text is ASCII, contrast is at least 4.5:1 in both themes, and the CSP stays `default-src 'self'`.

## Review Focus

1. A second `npm run apply:naukri` while one is running: refused with a message naming the run; a run-state file whose beat is
   older than three heartbeat intervals is stale and does not block. Check in Task 1.2.
2. Naukri and Indeed runs saving `ai-state.json` at the same moment: the file stays valid JSON, neither run's rate-limit rest is
   lost, and totals add up. Check in Task 1.3.
3. An Indeed-only setup (`NAUKRI_KEYWORDS` empty, `INDEED_KEYWORDS` set): `apply:indeed` starts; `apply:naukri` refuses with
   `NAUKRI_KEYWORDS: must list at least one keyword`, word for word as today. Check in Task 1.1.
4. The dashboard with no Indeed data (the owner's data today): the switch shows `Indeed 0`, every page under Indeed shows its empty
   state, and old links with `kind=naukri_only` still work. Check in Tasks 2.1 and 2.3.
5. A `data/run-state.json` left by a run started before the update: the dashboard still shows it as a Naukri run in progress until
   its beat goes stale. Check in Task 1.2.

---

## Phase 0: Study Indeed's live pages (no applying)

### Task 0.1: The study script

**Files:**
- Create: `scripts/indeed-spike.ts`
- Modify: `package.json` (script `"spike:indeed": "tsx scripts/indeed-spike.ts"`)

**Interfaces:**
- Consumes: `launchNaukri({ userDataDir, headless })` from `src/portals/naukri/session.ts`; `describeShape(value)` from
  `src/core/json-fields.ts`; `loadConfig({ requireAi: false, requireKeywords: false })` for `run.dataDir`.
- Produces: files under `<dataDir>/indeed/study/<step>-<YYYYMMDD-HHMMSS>/`, read by Task 0.2 only.

- [ ] **Step 1: Write the script with one sub-command per argument**

`npm run spike:indeed -- <step> [args]`, steps: `login`, `search <keyword> [location]`, `job <jobKey>`, `form <jobKey>`, `record`,
`myjobs`. Each opens `<dataDir>/indeed/browser-profile` with `launchNaukri` and `headless: false`, and closes it at the end.

- `waitForOwner(message)`: prints the message, then waits for Enter when stdin is a terminal, otherwise until the file
  `<dataDir>/indeed/study/continue` exists (it deletes it after), with a 15-minute limit. Used for the login and for checks.
- A check is a page whose title matches `/just a moment|verify|attention required|captcha/i` or whose address holds `challenge`;
  every step calls `waitForOwner('Indeed is showing a check. Pass it in the browser window.')` when it meets one.
- `login`: opens `https://<domain>/`, then `waitForOwner('Log in to Indeed in the browser window.')`, then saves the home page.
- `search`: opens `https://<domain>/jobs?q=<keyword>&l=<location>&sort=date&fromage=7` and then the page-2 address taken from the
  page's own next-page link. For each page it saves the HTML, the final address, and a `summary.json` with: the number of job
  cards, the `data-jk` values seen, the text of every element carrying an Easily-apply label, the `href` of every link whose text
  holds "Easily apply", and `describeShape` of `window.mosaic?.providerData?.['mosaic-provider-jobcards']` (shapes only).
- `job`: opens `https://<domain>/viewjob?jk=<jobKey>`, saves the HTML, and records each button or link whose text matches
  `/apply/i` (text, tag, id, classes, the link's host only) and any element whose text matches `/applied/i`.
- `form`: opens the job, clicks the button whose text matches `/apply now/i`, follows the form into whichever tab it opens, and for
  each step saves the HTML and a summary: address path, headings, every input (tag, type, name, id, aria-label, its label's text,
  `required`), and every button's text. It presses a button only when its text is exactly `Continue` and the step has no empty
  required input. It stops at the first step with an empty required input, or whose buttons match `/review|submit/i`, and closes
  the form's tab. It never types into any field.
- `record`: snapshots the current tab (HTML plus the same summary) whenever its address or main heading changes, every second, until
  `waitForOwner('Press Enter when you have finished.')` returns. The owner fills the form by hand meanwhile.
- `myjobs`: opens the Applied tab of My jobs (`https://myjobs.indeed.com/applied`; if that address redirects, the address reached
  is recorded) and saves the HTML and the visible status texts.

- [ ] **Step 2: Typecheck**

Run: `npm run typecheck`. Expected: no errors.

- [ ] **Step 3: Commit**

```bash
git commit -m "feat: add a study script for Indeed's pages" -- scripts/indeed-spike.ts package.json
```

### Task 0.2: Run the study with the owner and write the facts

**Files:**
- Create: `docs/superpowers/specs/2026-11-01-indeed-facts.md` (the date is the day the study runs)

- [ ] **Step 1: Run the steps with the owner at the machine**

From the worktree, with `DATA_DIR` set to the owner's data folder and `HEADLESS=false`: `login` (the owner logs in), `search`
for two of the owner's keywords, `job` for three Easily-apply and two company-site jobs from those results, `form` for three
Easily-apply jobs, then `record` while the owner applies by hand to one job they want (optional, and the only submission), then
`myjobs`. Expected: a folder per step under `data/indeed/study/`.

- [ ] **Step 2: Write the facts file from the captures, without personal data**

Read the captures with scratch scripts that print structure only (tags, classes, ids, input types, label texts of questions,
address paths, field names), never contact details or resume text. The facts file records, each marked seen or not seen: the
logged-in marker; the check page; the result data source and its job fields (job key, title, company, place, salary text, posting
age, the Easily-apply flag); page size and the next-page address; the Easily-apply filter's address code; the job page's Apply now,
company-site, and applied markers; each form step kind with its address path and heading; how a question's label, type, options,
and required mark appear for radio, checkbox, select, text, textarea, number, and date; the error marker after Continue; the
review step; the confirmation page (from `record`); whether an abandoned form shows as a draft in My jobs; and the status texts on
My jobs.

- [ ] **Step 3: Go or no-go**

Go when a visible, logged-in browser can search, open job pages, and open the form. No-go when Indeed keeps refusing that browser;
then stop the Indeed work after phase 2 and tell the owner, as spec section 9 requires.

- [ ] **Step 4: Commit the facts file**

```bash
git add -- docs/superpowers/specs/2026-11-01-indeed-facts.md
git commit -m "docs: record what Indeed's pages hold" -- docs/superpowers/specs/2026-11-01-indeed-facts.md
```

---

## Phase 1: Several sites, Naukri unchanged

### Task 1.1: The site list and per-site settings

**Files:**
- Create: `src/portals/sites.ts`
- Modify: `src/config/env.ts`, `.env.example`

**Interfaces:**
- Produces, in `src/portals/sites.ts`:
  - `interface SiteInfo { id: PortalId; name: string; short: string; defaultDailyCap: number }`
  - `SITES: readonly SiteInfo[]` with `{ id: 'naukri', name: 'Naukri', short: 'N', defaultDailyCap: 50 }` and
    `{ id: 'indeed', name: 'Indeed', short: 'In', defaultDailyCap: 25 }`. Wellfound is not listed until it is built.
  - `siteInfo(id: PortalId): SiteInfo` (throws for an id not in `SITES`)
  - `isSiteId(value: string): value is PortalId` (true only for ids in `SITES`)
  - `indiaDay(iso: string): string`, the `YYYY-MM-DD` day in India time, moved unchanged from `naukriDay` in `src/runner/run.ts`.
- Produces, in `src/config/env.ts`:
  - `Config.indeed: { domain: string; filters: SearchFilters; excludeTitleKeywords: string[]; requireTitleKeywords: string[];
    excludeCompanies: string[]; listCompanySiteJobs: boolean; dryRun: boolean; maxApplicationsPerRun: number;
    maxApplicationsPerDay: number; minDelayMs: number; maxDelayMs: number }`
  - `ConfigOptions.site?: PortalId` (default `'naukri'`): the site whose keywords `requireKeywords` checks.
  - `interface SiteRunSettings { site: PortalId; filters: SearchFilters; excludeTitleKeywords: string[];
    requireTitleKeywords: string[]; excludeCompanies: string[]; dryRun: boolean; maxApplicationsPerRun: number;
    maxApplicationsPerDay: number; minDelayMs: number; maxDelayMs: number }`
  - `siteRunSettings(config: Config, site: PortalId): SiteRunSettings`

- [ ] **Step 1: Add the `INDEED_*` lines to the schema and `Config.indeed`**

The schema lines and defaults are those in Global Constraints. An empty `INDEED_KEYWORDS`, `INDEED_LOCATIONS`, or exclusion list
takes the `NAUKRI_*` list; an unset `INDEED_JOB_AGE_DAYS` takes `NAUKRI_JOB_AGE_DAYS`; Indeed's `experienceYears` and
`salaryMinLpa` stay unset. `INDEED_MIN_DELAY_MS` above `INDEED_MAX_DELAY_MS` is a configuration problem, worded as the existing
Naukri one.

- [ ] **Step 2: Move the keyword requirement after parsing, per site**

`NAUKRI_KEYWORDS` loses its schema refinement. After parsing, when `requireKeywords` is true and the chosen site's keywords (after
the fallback) are empty, add the problem `NAUKRI_KEYWORDS: must list at least one keyword` for Naukri, word for word as today, or
`INDEED_KEYWORDS: must list at least one keyword (NAUKRI_KEYWORDS is used when it is empty)` for Indeed.

- [ ] **Step 3: Write `siteRunSettings`**

Naukri: `config.naukri` filters and lists, `config.run.dryRun`, `config.run.maxApplicationsPerRun`,
`config.naukri.maxApplicationsPerDay`, `config.run.minDelayMs`, `config.run.maxDelayMs`. Indeed: `config.indeed`, with
`dryRun: config.run.dryRun || config.indeed.dryRun`.

- [ ] **Step 4: Document the lines in `.env.example`**

A new `Indeed` section after the Naukri search lines, one comment line per setting, in the README's plain style.

- [ ] **Step 5: Typecheck, then the scratch check**

Run: `npm run typecheck`. Expected: no errors. Then a scratch script calling `parseConfig` with synthetic env objects (never the
real `.env`) must show: Indeed's lists fall back to Naukri's; `INDEED_DRY_RUN` unset gives Indeed `dryRun: true` with `DRY_RUN=false`;
`site: 'indeed'` with only `INDEED_KEYWORDS` set loads; `site: 'naukri'` with the same env throws with the exact Naukri message
(Review Focus 3); `siteRunSettings(config, 'naukri')` equals the values Naukri used before.

- [ ] **Step 6: Commit**

```bash
git add -- src/portals/sites.ts
git commit -m "feat: add a site list and per-site run settings" -- src/portals/sites.ts src/config/env.ts .env.example
```

### Task 1.2: One site per run, with a run-in-progress file per site

**Files:**
- Create: `src/portals/create-portal.ts`
- Modify: `src/cli.ts`, `src/commands/apply.ts`, `src/commands/check-login.ts`, `src/commands/sync.ts`,
  `src/commands/dashboard.ts`, `src/commands/test-ai.ts`, `src/runner/run.ts`, `src/runner/heartbeat.ts`,
  `src/dashboard/records.ts`, `src/dashboard/routes.ts`, `package.json`

**Interfaces:**
- Consumes: `SITES`, `isSiteId`, `siteInfo`, `indiaDay` and `siteRunSettings` from Task 1.1.
- Produces:
  - In `src/cli.ts`: `interface CommandContext { portal: PortalId }`; every command module exports
    `run(context: CommandContext): Promise<number | void>`; `--portal <id>` or `--portal=<id>` sets it, `naukri` by default, and an
    unknown id exits 2 with `Unknown site "<id>". Sites: naukri, indeed.`
  - In `src/portals/create-portal.ts`: `createPortal(site: PortalId, deps: NaukriPortalDeps): Portal`, which returns a
    `NaukriPortal` for `naukri` and, until phase 3, throws `Error('Indeed is not built yet.')` for `indeed`.
  - In `src/runner/heartbeat.ts`: `readHeartbeat(path: string): Promise<{ runId: string; at: string } | null>` and
    `isFresh(state: { at: string }, now: Date, intervalMs = HEARTBEAT_INTERVAL_MS): boolean`, fresh while
    `now - at <= 3 * intervalMs`.
  - `runStatePath(dataDir: string, site: PortalId): string`, giving `<dataDir>/run-state-<site>.json`, in `src/runner/heartbeat.ts`.
  - In `src/dashboard/records.ts`: `readRunState(dataDir, site: PortalId = 'naukri')` reads that site's file. For Naukri, a missing
    `run-state-naukri.json` falls back to the legacy `run-state.json`. `DATA_FILES` lists `run-state-naukri.json` and
    `run-state-indeed.json` instead of `run-state.json`.

- [ ] **Step 1: The command context, the flag, and the scripts**

Add `"apply:naukri": "tsx src/cli.ts apply --portal naukri"`, `"apply:indeed": "tsx src/cli.ts apply --portal indeed"`, and
`"check-login:indeed": "tsx src/cli.ts check-login --portal indeed"` to `package.json`. `dashboard` and `test-ai` take the context
and ignore it. `check-login` and `sync` refuse `indeed` with `Indeed is not built yet.` until phase 3.

- [ ] **Step 2: The runner reads the running site's settings**

In `runApply`, `const site = siteRunSettings(config, portal.id)` replaces every read of `config.naukri.*`, `config.run.dryRun`,
`config.run.maxApplicationsPerRun`, `config.run.minDelayMs`, `config.run.maxDelayMs`, and `config.naukri.maxApplicationsPerDay`,
including in `runEvent` (filters, caps, `dryRun`). `naukriDay` becomes `indiaDay` from `sites.ts`. The daily-limit stop text
becomes `<Site> daily limit of <cap> reached (<made> applications made today, India time)`, and the refusal stop names the site,
using `siteInfo(portal.id).name`. Naukri's run log keeps every field it writes today.

- [ ] **Step 3: The apply command runs one site, and refuses a second run of it**

`run(context)` loads the config with `site: context.portal`, builds the portal with `createPortal`, passes
`appliedByHandIds(latest)` as today (Task 1.3 adds the site) and `runStatePath(dataDir, context.portal)`, and gates
the closing sync and the final line on `siteRunSettings(...).dryRun`. Before anything opens, `readHeartbeat` on that path: when the
file is fresh, print `A <Site> run is already going (run <runId>, last seen <n> s ago). Wait for it to end, or stop it, before
starting another.` and return 1.

- [ ] **Step 4: The dashboard reads Naukri's run-in-progress file**

`routes.ts` calls `readRunState(deps.dataDir, 'naukri')` in its three places, so the dashboard behaves as today. Phase 2 adds
Indeed's.

- [ ] **Step 5: Typecheck and the live checks**

Run: `npm run typecheck`. Expected: no errors. Then on the owner's machine, with no run going:
- `DRY_RUN=true MAX_APPLICATIONS_PER_RUN=1 npm run apply`: the same lines as before this task, plus `run-state-naukri.json` appears
  during the run and is gone after.
- Start a second `npm run apply:naukri` during that run: refused with the message, exit 1 (Review Focus 1).
- A scratch `run-state-naukri.json` whose `at` is ten minutes old does not block a run.
- A scratch legacy `run-state.json` with a fresh `at` shows as a run in progress on the dashboard (Review Focus 5).
- `npm run apply:indeed`: `Indeed is not built yet.`, exit 1.

- [ ] **Step 6: Commit**

```bash
git add -- src/portals/create-portal.ts
git commit -m "feat: run one site per command and refuse a second run of the same site" -- src/portals/create-portal.ts src/cli.ts src/commands src/runner/run.ts src/runner/heartbeat.ts src/dashboard/records.ts src/dashboard/routes.ts package.json
```

### Task 1.3: Shared files that two runs can write at once

**Files:**
- Modify: `src/ai/provider-state.ts`, `src/ai/provider-chain.ts`, `src/storage/annotation-store.ts`,
  `src/answering/cache-answerer.ts`, `src/dashboard/aggregate.ts`, `src/dashboard/routes.ts`, `src/commands/apply.ts`

**Interfaces:**
- Produces:
  - `mergeProviderStates(file: ProviderStateFile, ours: ProviderStateFile, base: ProviderStateFile): ProviderStateFile`, exported
    from `src/ai/provider-state.ts`.
  - `ProviderStatePersistence.save(state): Promise<ProviderStateFile>`, which returns the merged state the caller adopts.
  - `annotationKey(portal: string | undefined, jobId: string): string`, which is `<portal>:<jobId>` with `naukri` for a missing
    portal, exported from `src/storage/annotation-store.ts`. `mergeAnnotations` keys its map with it.
  - `appliedByHandIds(annotations, portal: PortalId): Set<string>`, the job ids of that site only.

- [ ] **Step 1: Merge `ai-state.json` before each write**

`ProviderStateStore` keeps `base`, the state as last loaded or saved. `save(ours)` reads the file, merges, and writes through a temp
file named `<path>.<process.pid>.tmp`, so two processes never share one. It then sets `base` to the merged state and returns it.
`ProviderChain` assigns the returned state to `this.state`. Merge rules, for each provider id in either file:
- each counter in `totals`: the file's value plus ours minus base's, never below 0;
- `cooldownUntil`: the later of the file's and ours, with null the earliest;
- `consecutiveRateLimits`: ours when it differs from base's, otherwise the file's;
- `lastSuccessAt`: the later of the two.

- [ ] **Step 2: Key annotations by site and job**

Update every reader to `annotationKey`. `aggregate.ts` reads `data.annotations.get(annotationKey(portal, jobId))`, the `annotate`
route reads the merged map by that key, and `flaggedAnswerPairs` and `appliedByHandIds` filter by portal. The apply command now
passes `appliedByHandIds(latest, context.portal)`. Existing lines, which have no portal, keep working as Naukri.

- [ ] **Step 3: The number-or-text fallback in the answer cache**

In `CacheAnswerer.answer`, when no saved answer has the exact key, and the question's type is `number` or `text`, look up
`questionKey(text, <the other of the two>, options)`. Reuse an answer from a `text` question for a `number` question only when its
text matches `/^\d+(\.\d+)?$/`. The eligibility rules (source and confidence) are unchanged.

- [ ] **Step 4: Typecheck and the scratch checks**

Run: `npm run typecheck`. Expected: no errors. Then scratch scripts against scratch files only:
- `mergeProviderStates` keeps the other process's future `cooldownUntil` and adds both processes' totals.
- Two processes each `save` 50 times into one scratch `ai-state.json`: the file parses, and the totals sum to 100 (Review Focus 2).
- A line without a portal reads as `naukri:<id>`, and one job id on two portals stays two annotations.
- A `text` answer `3` serves a `number` question with the same wording; `3 years` does not.

- [ ] **Step 5: Commit**

```bash
git commit -m "feat: let two runs share the AI state, notes, and saved answers safely" -- src/ai/provider-state.ts src/ai/provider-chain.ts src/storage/annotation-store.ts src/answering/cache-answerer.ts src/dashboard/aggregate.ts src/dashboard/routes.ts src/commands/apply.ts
```

### Task 1.4: Phase 1 on the owner's data, and the README

**Files:**
- Modify: `README.md`

- [ ] **Step 1: The README**

Commands: `apply:naukri`, `apply:indeed` (with the note that Indeed arrives in a later release), `check-login:indeed`, and running
two sites in two terminals. All settings: the `INDEED_*` lines. Where things are: `run-state-naukri.json`, `run-state-indeed.json`,
and `data/indeed/`.

- [ ] **Step 2: Live check**

On the owner's machine: a capped Naukri dry run as in Task 1.2. A capped live Naukri run (`MAX_APPLICATIONS_PER_RUN=1`) when the
day's cap allows: one application, recorded as before. The dashboard's Overview, Applications, Skipped, and Runs pages read as
before.

- [ ] **Step 3: Commit, review, merge**

```bash
git commit -m "docs: describe running one site per command" -- README.md
```

Then one whole-branch review, and a fast-forward of `main` once it is green.

---

## Phase 2: A site-aware dashboard

### Task 2.1: The API knows the site

**Files:**
- Modify: `src/dashboard/aggregate.ts`, `src/dashboard/routes.ts`, `src/dashboard/request-guard.ts`, `src/dashboard/server.ts`,
  `src/dashboard/records.ts`, `src/commands/dashboard.ts`

**Interfaces:**
- Consumes: `SITES`, `isSiteId`, `indiaDay`, `siteRunSettings`, and `readRunState(dataDir, site)` from phase 1.
- Produces:
  - `GET /api/sites` returns `Array<{ id: PortalId; name: string; short: string; applications: number }>`. `applications`
    counts tracked rows for all time.
  - An optional `site` query (a `SITES` id), validated with `isSiteId` (otherwise 400 `invalid site`), on `/api/overview`,
    `/api/applications`, `/api/export.csv`, `/api/skipped`, `/api/companies`, and `/api/runs`. It limits rows to that portal.
  - `RowKind` `site_only` replaces `naukri_only`. The `kind` query accepts `naukri_only` as an alias for `site_only`.
  - `SkippedJob.portal: PortalId`; `RunRow.portal: PortalId`, from the run's `started` line or, for old runs, from its records.
  - `CompanyRow.bySite: Partial<Record<PortalId, number>>` and `CompanyRow.capReachedBySite: Partial<Record<PortalId, boolean>>`;
    the cap is counted per site.
  - `AnswerGroup.sites: PortalId[]`, the portals of the applications the question was asked in.
  - `Overview.today: Array<{ site: PortalId; made: number; cap: number }>`: applied plus unknown outcomes, live only, on today's
    India day, with each site's `maxApplicationsPerDay`.
  - `Overview.runsInProgress: Array<RunInProgress & { site: PortalId }>`, from each site's run-in-progress file. `runInProgress`
    stays as Naukri's.
  - `DashboardSettings.sites: Array<{ id: PortalId; name: string; dryRun: boolean; maxApplicationsPerRun: number;
    maxApplicationsPerDay: number; keywords: string[]; locations: string[]; profileExists: boolean }>`.
  - `/api/health` adds `running: Partial<Record<PortalId, boolean>>`. `POST /api/sync` refuses only while Naukri is running.

- [ ] **Step 1: The site filter and the per-site fields**

As in Interfaces. `RowFilter` gains `portals?: ReadonlySet<PortalId>`, applied before every other filter.

- [ ] **Step 2: The kind rename with its alias**

Rename the label too: CSV `kind` values read `site_only`.

- [ ] **Step 3: Typecheck and the API checks**

Run: `npm run typecheck`. Expected: no errors. Then a scratch API check against the owner's data:
- Every list route returns the same rows with `site=naukri` as with no site.
- `site=indeed` returns empty, valid answers.
- `kind=naukri_only` equals `kind=site_only` (Review Focus 4).
- `site=bogus` gives 400.

Then against a scratch copy of the data with two synthetic Indeed applications, one synthetic Indeed company-site skip, and one
synthetic Indeed run line: the counts per site, `bySite`, `sites`, and `today` are right. Delete the copy after.

- [ ] **Step 4: Commit**

```bash
git commit -m "feat: filter the dashboard's data by site" -- src/dashboard src/commands/dashboard.ts
```

### Task 2.2: The site switch, site colours, and run indicators

**Files:**
- Create: `src/dashboard/public/js/sites.js`, `src/dashboard/public/js/components/site-switch.js`
- Modify: `src/dashboard/public/js/state.js`, `src/dashboard/public/js/address.js`, `src/dashboard/public/js/router.js`,
  `src/dashboard/public/js/app.js`, `src/dashboard/public/js/boot.js`, `src/dashboard/public/js/components/shell.js`,
  `src/dashboard/public/js/components/sync.js`, `src/dashboard/public/js/components/chip.js`,
  `src/dashboard/public/css/tokens.css`, `src/dashboard/public/css/components.css`

**Interfaces:**
- Consumes: `GET /api/sites`, `Overview.runsInProgress`, and the `site` query from Task 2.1.
- Produces:
  - `sites.js`: `loadSites(): Promise<void>` (called once at boot), `sites(): Array<{ id, name, short, applications }>`,
    `siteName(id)`, and `siteShort(id)`.
  - `state` key `site`, default `'all'`, remembered. Its cleaner accepts `'all'` or a loaded site id. `siteParams()` returns
    `{ site }`, or `{}` for `'all'`.
  - `bindAddress(ctx, { ..., site: true })` reads and writes `site=<id>` as it does the range, leaving it out for `'all'`.
  - Route flag `site: true` on overview, applications, skipped, pipeline, companies, and runs.
  - `createSiteSwitch()` returns `{ root, setVisible(on: boolean), setCounts(counts: Record<string, number>) }`. It is a row of
    toggle buttons, All first, then one per site, each with its count, using `aria-pressed`.
  - `siteChip(id)` in `chip.js`: the short label in the site's colour, with the full name as its title.
  - CSS tokens `--site-naukri`, `--site-indeed`, and their `-text` and `-fill` forms, in both themes, at 4.5:1 for text.

- [ ] **Step 1: The switch in the top bar**

The switch sits before the date range and shows on routes with `site: true`. A page without it says
`All sites: this page does not split by site.` in a muted line, as pages do for the range.

- [ ] **Step 2: One run indicator per running site, and sidebar counts that follow the switch**

`Naukri running, 3 applied` and `Indeed running, 1 applied`. The Sync button reads `Sync Naukri` and is disabled only while Naukri
is running. The summary poll in `sync.js` adds `siteParams()` to its `/api/overview` request and polls again when the site
changes, so the sidebar's counts follow the switch.

- [ ] **Step 3: Typecheck and the walk**

Run: `npm run typecheck`. Expected: no errors. Then a headless walk on the owner's data, in both themes:
- The switch shows on the six pages and is hidden, with its line, on Answers, Visibility, and Health.
- Clicking Naukri puts `site=naukri` in the address, survives a reload, and Back restores All.
- The counts match `/api/sites`, and `Indeed 0` shows (Review Focus 4).
- Contrast is at least 4.5:1, with no overflow at 1280 and 1000 pixels, no console errors, and no CSP violations.

Then, on a scratch copy holding fresh `run-state-naukri.json` and `run-state-indeed.json` files, two indicators show.

- [ ] **Step 4: Commit**

```bash
git add -- src/dashboard/public/js/sites.js src/dashboard/public/js/components/site-switch.js
git commit -m "feat: add the site switch and a run indicator per site" -- src/dashboard/public
```

### Task 2.3: Every page by site

**Files:**
- Modify: `src/dashboard/public/js/pages/{overview,applications,skipped,pipeline,companies,runs,answers,visibility,health}.js`,
  `src/dashboard/public/js/components/{application-detail,application-sections}.js`, `src/dashboard/public/js/state.js`,
  `src/dashboard/public/js/applications-data.js`, `src/dashboard/public/css/pages.css`

**Interfaces:**
- Consumes: `siteParams()`, `siteChip(id)`, `siteName(id)`, and the fields of Task 2.1.

- [ ] **Step 1: The pages, as spec section 8.3 lists them**

- Every request on the six switch pages adds `siteParams()`.
- Applications: a Site column of `siteChip`, the label `Site status` for the status column, `Outside the tool` for `site_only`
  (and `naukri_only` read from a saved state becomes `site_only`), and the CSV link carries the site.
- Skipped, Pipeline, and Runs: a `siteChip` on each row or card.
- Companies: `Naukri 2, Indeed 1` from `bySite`, with the Cap column naming the site that reached it.
- Answers: a `siteChip` per site in `sites`, and the line `Answers are shared by all sites.`
- Overview: `Naukri 50 of 50 today, Indeed 3 of 25` from `today`.
- Visibility: the title `Naukri profile performance` and the line `Indeed has no profile performance data.`
- Health: one settings block per site in `settings.sites`, with whether its browser profile exists and whether it is running.
- Detail panel: a `siteChip` in the header, `Open on <Site>`, and the match and applicant facts only where `row.naukri` exists.

- [ ] **Step 2: Typecheck and the walks**

Run: `npm run typecheck`. Expected: no errors. Then headless walks in both themes:
- On the owner's data, every page under All, Naukri, and Indeed renders, with Indeed's empty states and no errors.
- The old link `#/applications?kind=naukri_only&range=all` lists the same rows as `kind=site_only`.
- On the scratch copy with synthetic Indeed rows, chips, counts, the companies split, and the today line are right.
- There is no overflow at 1280 and 1000 pixels, contrast stays at least 4.5:1, and there are no CSP violations.

Delete the scratch copy after.

- [ ] **Step 3: Commit**

```bash
git commit -m "feat: show each page by site" -- src/dashboard/public
```

### Task 2.4: Phase 2 docs, review, and merge

**Files:**
- Modify: `README.md`

- [ ] **Step 1: The README's Dashboard section**

Document the site switch, site chips, `Outside the tool`, the today line, run indicators per site, and Visibility staying Naukri's.

- [ ] **Step 2: Commit, review, merge**

```bash
git commit -m "docs: describe the site-aware dashboard" -- README.md
```

Then a whole-branch review, and a fast-forward of `main` once it is green.

---

## Phases 3 to 6: the Indeed portal (outline)

These are planned in full from the facts file of Task 0.2, after phase 0's go. Each keeps the Global Constraints.

- **Phase 3, login and search.** `src/portals/indeed/{selectors,session,search,page-state,indeed-portal}.ts`. `createPortal`
  returns `IndeedPortal`, and `check-login:indeed` works. Search follows spec 7.2, with company-site jobs recorded once through
  `takeLeftOut` when `INDEED_LIST_COMPANY_SITE_JOBS` and the flag allow. Job page states follow spec 7.3. Check: an Indeed dry run
  on the owner's account lists jobs, and the Skipped page under Indeed shows company-site jobs.
- **Phase 4, the form as a dry run.** `src/portals/indeed/apply-form.ts`: the step loop and the question reader of spec 7.4, the
  answer rules of 7.5 (required through the whole pipeline, optional from rules and saved answers only, contact details from the
  profile only), validation retries, `no_resume` and `needs_document`, and a stop at review. Check: dry runs on five or more jobs,
  their questions on the Answers page, and nothing submitted.
- **Phase 5, live applications.** Submit, the confirmation, unknown outcomes, refusals through `ApplyOutcome.refusal`, and captures
  of unseen steps. Live runs first with `INDEED_DRY_RUN=false INDEED_MAX_APPLICATIONS_PER_RUN=1`, then 5, then 10. Check: the
  applications appear on My jobs and on the dashboard.
- **Phase 6, statuses.** `status-sync.ts` reads My jobs and maps Application viewed to Viewed, Not selected by employer to Rejected,
  Interviewing to Interview, and Offer received and Hired to Offer. The rows' site-neutral status block lands here, since only
  Naukri has statuses before it. `sync --portal indeed` and the Sync menu follow. Check: after a sync, Indeed applications show
  their statuses and stages.
