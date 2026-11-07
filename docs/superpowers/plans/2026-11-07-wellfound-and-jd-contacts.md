# Wellfound, the Written Note, apply:all, and Description Links and Emails: Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Wellfound becomes the third site (`apply:wellfound`) whose application boxes the AI answers with a note written per job, `apply:all` starts every site at once, and the links and email addresses in every job description the tool reads are saved and shown on two new dashboard pages.

**Architecture:** A `src/portals/wellfound/` portal beside Naukri's and Indeed's, opened with the same launcher, reading role pages' embedded Apollo data and filling the apply dialog; a note writer beside the answer tiers that the portal calls for open questions, recording notes as answers with the source `note`; a pure description scanner and an append-only store fed by the runner from `ApplyOutcome.description`; a launcher command that opens one console window per site.

**Tech Stack:** Node 22, TypeScript strict ESM run by tsx, Playwright 1.64 (`launchPersistentContext`, installed Chrome), zod settings, node:http dashboard with plain ES modules.

**Spec:** `docs/superpowers/specs/2026-11-07-wellfound-design.md`, with the facts in `docs/superpowers/specs/2026-11-07-wellfound-facts.md`.

## Global Constraints

- No test files in the repository. Each task's checks are scratch scripts in the session's scratch folder (outside the repo) run with `npx tsx`, against the worktree's source by `file:///` import; plus `npm run typecheck`, headless dashboard walks, and capped runs.
- No mention of AI, assistants, or tooling in commits, code comments, or docs; plain conventional commits, no trailers.
- `.env`, `profile/profile.yaml`, `profile/resume.txt`, and `data/` values are never read or printed by hand; data is inspected only as counts and shapes.
- Every run started for a check carries its own dry-run setting or a cap of one, and stdin closed (`< /dev/null`); no timeout kills a run. Runs from the worktree export `DATA_DIR=C:/Users/2094a/Downloads/JOB_AUTO_APPLIER/data`.
- Wellfound is opened only through `launchNaukri` (installed Chrome, maximized, en-IN, Asia/Kolkata, light, saved profile). No stealth; a check is never ticked, solved, or hidden; a whole-page check pauses for the owner; a box in the panel leaves the job unsent; a second check in a run ends it.
- Wellfound is dry when `DRY_RUN` or `WELLFOUND_DRY_RUN` says so (`WELLFOUND_DRY_RUN` defaults to true).
- Email addresses found in descriptions are never sent to an AI service and never logged or printed; logs give counts only. The candidate's own email and phone never come from the AI.
- Dashboard: ASCII-only source, CSP `default-src 'self'`, 4.5:1 contrast in both themes, DOM built with `el()` (no `innerHTML` with data).

## Review Focus

1. A description holding `javascript:`, `data:`, or markup in a link: the scanner keeps only `http`/`https` links, and the pages render values as text, so nothing runs in the dashboard (Task 7 and Task 9 checks).
2. A 7,000-character description against the free providers' token limits: the note prompt carries at most 4,000 characters of it (Task 4 check).
3. A keyword that is not one of Wellfound's role names (`/role/frontend-developer` answers 404): one page load, one log line, the run goes on (Task 3 check).
4. A box whose `maxlength` is below a 70-word note: the word floor shrinks to fit and the note stays within the limit, or the job is skipped as `no_note` (Task 4 check).
5. An email or phone number in a description reaching the AI request or the log: removed before the prompt, counted in the log (Task 4 and Task 7 checks).

---

### Task 1: Wellfound joins the site list, the settings, and the commands

**Files:**
- Modify: `src/portals/sites.ts` (SITES), `src/config/env.ts` (schema, `Config.wellfound`, problems, `siteRunSettings`), `src/commands/browser.ts` (its SITES map), `src/dashboard/public/js/sites.js` (FALLBACK), `package.json` (scripts), `.env.example`, `README.md` (settings table)

**Interfaces:**
- Produces: `SITES` entry `{ id: 'wellfound', name: 'Wellfound', short: 'W', defaultDailyCap: 20, syncs: false }`; `Config['wellfound']`:
  `{ roles: string[]; places: string[]; remote: boolean; maxPages: number; jobAgeDays?: number; maxYearsRequired?: number; jobTypes: string[]; remotePlaces: string[]; excludeTitleKeywords: string[]; requireTitleKeywords: string[]; excludeCompanies: string[]; dryRun: boolean; maxApplicationsPerRun: number; maxApplicationsPerDay: number; minDelayMs: number; maxDelayMs: number; stepDelayMinMs: number; stepDelayMaxMs: number }`;
  `siteRunSettings(config, 'wellfound')` returning `SiteRunSettings` with `dryRun: run.dryRun || wellfound.dryRun` and `filters: { keywords: wellfound.roles, locations: wellfound.places, jobAgeDays: wellfound.jobAgeDays, maxPages: wellfound.maxPages }`.
- Settings and defaults (spec section 6): `WELLFOUND_ROLES` (csv, empty: `NAUKRI_KEYWORDS`), `WELLFOUND_LOCATIONS` (csv, empty: `NAUKRI_LOCATIONS`, and empty again: `india`), `WELLFOUND_REMOTE` (true), `WELLFOUND_MAX_PAGES` (3), `WELLFOUND_JOB_AGE_DAYS` (optional, empty: `NAUKRI_JOB_AGE_DAYS`), `WELLFOUND_MAX_YEARS_REQUIRED` (optional), `WELLFOUND_JOB_TYPES` (`full-time,contract`), `WELLFOUND_REMOTE_PLACES` (csv, empty: `India` plus the places), `WELLFOUND_EXCLUDE_TITLE_KEYWORDS`, `WELLFOUND_REQUIRE_TITLE_KEYWORDS`, `WELLFOUND_EXCLUDE_COMPANIES` (each empty: the `NAUKRI_*` twin), `WELLFOUND_DRY_RUN` (true), `WELLFOUND_MAX_APPLICATIONS_PER_RUN` (10), `WELLFOUND_MAX_APPLICATIONS_PER_DAY` (20), `WELLFOUND_MIN_DELAY_MS` (10000), `WELLFOUND_MAX_DELAY_MS` (25000), `WELLFOUND_STEP_DELAY_MIN_MS` (3000), `WELLFOUND_STEP_DELAY_MAX_MS` (8000). Problems: each MIN above its MAX; `WELLFOUND_MAX_PAGES` below 1.
- Scripts: `"apply:wellfound": "tsx src/cli.ts apply --portal wellfound"`, `"check-login:wellfound": "tsx src/cli.ts check-login --portal wellfound"`, `"browser:wellfound": "tsx src/cli.ts browser --portal wellfound"`. The browser command's home for Wellfound: `https://wellfound.com/jobs`.

- [ ] **Step 1: Write the scratch check `check-wf-1.mts`**

```ts
const config = parseConfig({ ...minimalEnv, NAUKRI_KEYWORDS: 'Full Stack Developer', NAUKRI_LOCATIONS: 'mumbai' }, {});
check('defaults', [config.wellfound.dryRun, config.wellfound.maxApplicationsPerDay, config.wellfound.maxPages, config.wellfound.stepDelayMinMs], [true, 20, 3, 3000]);
check('roles and places fall back to Naukri', [config.wellfound.roles, config.wellfound.places], [['Full Stack Developer'], ['mumbai']]);
check('no place anywhere means india', parseConfig({ ...minimalEnv, NAUKRI_KEYWORDS: 'x' }, {}).wellfound.places, ['india']);
check('remote places default', config.wellfound.remotePlaces, ['India', 'mumbai']);
check('dry when DRY_RUN says so', siteRunSettings(parseConfig({ ...minimalEnv, NAUKRI_KEYWORDS: 'x', DRY_RUN: 'true', WELLFOUND_DRY_RUN: 'false' }, {}), 'wellfound').dryRun, true);
check('a step minimum above its maximum is refused', problemsOf({ ...minimalEnv, WELLFOUND_STEP_DELAY_MIN_MS: '9000', WELLFOUND_STEP_DELAY_MAX_MS: '100' }).some((p) => p.startsWith('WELLFOUND_STEP_DELAY_MIN_MS')), true);
check('site id and profile folder', [isSiteId('wellfound'), browserProfileDir('D', 'wellfound').replace(/\\/g, '/')], [true, 'D/wellfound/browser-profile']);
check('--portal wellfound parses', 'context' in parseArguments(['--portal', 'wellfound']), true);
```

- [ ] **Step 2: Run it to see it fail**

Run: `npx tsx <scratch>/check-wf-1.mts` from the worktree. Expected: FAIL (no `wellfound` in the config; `isSiteId('wellfound')` false).

- [ ] **Step 3: Implement the site entry, the settings, the scripts, the browser map, and the README rows**

`createPortal('wellfound')` keeps throwing "Wellfound is not built yet." until Task 5, so `apply:wellfound` refuses cleanly. The dashboard's FALLBACK gains the third site with `syncs: false`.

- [ ] **Step 4: Run the check and typecheck**

Run: `npx tsx <scratch>/check-wf-1.mts && npm run -s typecheck`. Expected: all PASS; typecheck clean.

- [ ] **Step 5: Commit**

`git commit -m "feat: add Wellfound to the site list, its settings, and its commands"`

---

### Task 2: Wellfound's session: the login check, checks, and the applied list

**Files:**
- Create: `src/portals/wellfound/selectors.ts`, `src/portals/wellfound/apollo.ts`, `src/portals/wellfound/session.ts`, `src/portals/wellfound/applied.ts`
- Modify: `src/commands/check-login.ts` (a Wellfound branch)

**Interfaces:**
- Produces in `apollo.ts`: `type ApolloData = Record<string, Record<string, unknown>>`; `apolloFromHtml(html: string): ApolloData` (from `__NEXT_DATA__.props.pageProps.apolloState.data`, `{}` when absent or unparsable); `readApollo(page: Page): Promise<ApolloData>`; `entriesOf(data: ApolloData, typename: string): Array<Record<string, unknown>>`; `refId(value: unknown): string | undefined` (`{ __ref: 'JobListing:123' }` gives `'123'`).
- Produces in `selectors.ts`: `WELLFOUND_URLS = { origin: 'https://wellfound.com', jobs: 'https://wellfound.com/jobs', applications: 'https://wellfound.com/jobs/applications', job: (id, slug) => \`https://wellfound.com/jobs/${id}-${slug}\` }`, `WELLFOUND_HOST = 'wellfound.com'`, `SELECTORS` (`dialog: '[role="dialog"]'`, `sendButton: 'button[data-test="JobApplicationModal--SubmitButton"]'`, `description: '[class^="styles_description"], [class*=" styles_description"]'`, `turnstile: 'iframe[src*="challenges.cloudflare.com"]'`, `recaptchaBox` as Indeed's), `TEXT` (`apply: /^apply( now)?$/i`, `applied: /^applied\b/i`, `send: /^send application$/i`, `cancel: /^cancel$/i`, `forbidden: /send|submit/i`, `checkTitle` and `checkPath` as Indeed's, `sent: /application (was )?sent|you('ve| have) applied|applied to/i`), `BEHAVIOUR` (`settleMs: 1500`, `afterSendMs: 30000`).
- Produces in `session.ts`: `launchWellfound = launchNaukri`; `probeSession(page): Promise<boolean>` (loads `/jobs`; logged in when the Apollo data holds a `User` entry or `ROOT_QUERY.currentUser` is a reference); `isCheckPage(page): Promise<boolean>` (title or path as `TEXT`, or a visible Turnstile frame); `passCheck(page, options: CheckOptions)` and `ensureLoggedIn(page, options)` with Indeed's semantics and messages "Wellfound is showing a check. Pass it in the browser window." and "Log in to Wellfound in the browser window."; it reuses `CheckCounter`, `CheckOptions`, `RepeatedCheckError`, `SessionLostError` from the Indeed modules.
- Produces in `applied.ts`: `appliedIdsFrom(data: ApolloData): Set<string>` (the `jobListing` reference id of every `JobApplication`); `readAppliedIds(page: Page): Promise<Set<string>>` (loads the applications page once; an error gives an empty set and a warning).

- [ ] **Step 1: Write `check-wf-2.mts`** on the saved study copies (counts only):

```ts
const jobs = apolloFromHtml(readFileSync(`${STUDY}/phase0-*/jobs.html`));
check('the feed copy has 15 job results', entriesOf(jobs, 'JobListingSearchResult').length, 15);
check('applied ids from the applications copy', appliedIdsFrom(apolloFromHtml(readFileSync(`${STUDY}/phase0-*/applications.html`))).size, 5);
check('refId', [refId({ __ref: 'JobListing:4981464' }), refId('x')], ['4981464', undefined]);
check('a page with no data', apolloFromHtml('<html></html>'), {});
```
plus synthetic pages through routing: a page titled "Just a moment..." is a check; a page with a Turnstile frame is a check; a plain page is not.

- [ ] **Step 2: Run it to see it fail** (modules missing).
- [ ] **Step 3: Implement the four modules and the check-login branch.**
- [ ] **Step 4: Run the check, typecheck, and `DATA_DIR=<main> npm run -s check-login:wellfound < /dev/null`.** Expected: PASS; clean; "Wellfound: logged in".
- [ ] **Step 5: Commit** `feat: check Wellfound's login and read the jobs already applied to`

---

### Task 3: The search: role pages, Apollo listings, and what is left out

**Files:**
- Create: `src/portals/wellfound/search.ts`

**Interfaces:**
- Consumes: Task 2's `ApolloData`, `entriesOf`, `refId`, `readApollo`, `WELLFOUND_URLS`; Task 1's `Config['wellfound']`.
- Produces:
  - `interface WellfoundListing { id: string; slug: string; title: string; company: string; description: string; locationNames: string[]; remote: boolean; acceptedRemoteLocationNames: string[]; jobType?: string; yearsExperienceMin?: number; liveStartAt?: number; compensation?: string }`
  - `roleSlug(text: string): string` (lower case, every run of characters outside a-z and 0-9 becomes one hyphen, no hyphen at either end)
  - `rolePageUrls(settings: Pick<Config['wellfound'], 'roles' | 'places' | 'remote' | 'maxPages'>): Array<{ url: string; group: string }>` (for each role: each place `/role/l/<role>/<place>?page=N` for N in 1..maxPages, then with `remote` `/role/r/<role>?page=N`; page 1 has no `?page=`; `group` is the address without the page, so a 404 or an empty page ends its group)
  - `parseRolePage(data: ApolloData): WellfoundListing[]` (every `JobListingSearchResult`; the company is the `name` of the `StartupResult` whose `highlightedJobListings` names the job, else `''`)
  - `type LeaveOut = 'too_old' | 'too_senior' | 'job_type' | 'remote_place'`
  - `leaveOutReason(listing: WellfoundListing, rules: { jobAgeDays?: number; maxYearsRequired?: number; jobTypes: string[]; remotePlaces: string[] }, now: Date): LeaveOut | undefined` (job types compared with `_` read as `-`, lower case; a remote job with a non-empty accepted list is kept when one accepted name contains one of `remotePlaces`, case-insensitive)
  - `toJobRef(listing: WellfoundListing): JobRef` (`portal: 'wellfound'`, `url: WELLFOUND_URLS.job(id, slug)`, `location: locationNames.join(', ')` or `'Remote'`, `salaryText: compensation`, `descriptionExcerpt` as Naukri's `excerptOf` of the description)
  - `searchWellfound(page: Page, settings: Config['wellfound'], options: { applied: ReadonlySet<string>; years?: number; log: Logger; onListing?: (listing: WellfoundListing) => void }): AsyncIterable<JobRef>` (each job once; applied ids skipped; `maxYearsRequired` falls back to `options.years`; when the pages run out it logs one line with the left-out counts by reason, such as `wellfound: left out 12 jobs (too_old 5, too_senior 4, job_type 1, remote_place 2)`)

- [ ] **Step 1: Write `check-wf-3.mts`**

```ts
check('roleSlug', ['Full Stack Developer', 'Node.js  Developer', ' React '].map(roleSlug), ['full-stack-developer', 'node-js-developer', 'react']);
check('urls', rolePageUrls({ roles: ['Software Engineer'], places: ['india'], remote: true, maxPages: 2 }).map((u) => u.url), [
  'https://wellfound.com/role/l/software-engineer/india', 'https://wellfound.com/role/l/software-engineer/india?page=2',
  'https://wellfound.com/role/r/software-engineer', 'https://wellfound.com/role/r/software-engineer?page=2']);
const listings = parseRolePage(apolloFromHtml(readFileSync(`${STUDY}/roles-*/role-place.html`)));
check('the saved role page', [listings.length, listings.every((l) => l.company !== '' && l.description.length > 500)], [37, true]);
const now = new Date('2026-11-07T00:00:00Z');
const base = { id: '1', slug: 's', title: 'T', company: 'C', description: 'd', locationNames: ['Mumbai'], remote: false, acceptedRemoteLocationNames: [], jobType: 'full-time', yearsExperienceMin: 2, liveStartAt: Date.parse('2026-11-05T00:00:00Z') / 1000 };
const rules = { jobAgeDays: 7, maxYearsRequired: 4, jobTypes: ['full-time', 'contract'], remotePlaces: ['India', 'mumbai'] };
check('kept', leaveOutReason(base, rules, now), undefined);
check('too old', leaveOutReason({ ...base, liveStartAt: Date.parse('2026-10-01T00:00:00Z') / 1000 }, rules, now), 'too_old');
check('too senior', leaveOutReason({ ...base, yearsExperienceMin: 6 }, rules, now), 'too_senior');
check('internship', leaveOutReason({ ...base, jobType: 'internship' }, rules, now), 'job_type');
check('full_time is full-time', leaveOutReason({ ...base, jobType: 'full_time' }, rules, now), undefined);
check('remote, Dubai only', leaveOutReason({ ...base, remote: true, acceptedRemoteLocationNames: ['Dubai, United Arab Emirates'] }, rules, now), 'remote_place');
check('remote, Mumbai among them', leaveOutReason({ ...base, remote: true, acceptedRemoteLocationNames: ['Ahmedabad, Gujarat', 'Mumbai, Maharashtra'] }, rules, now), undefined);
check('remote, open everywhere', leaveOutReason({ ...base, remote: true, acceptedRemoteLocationNames: [] }, rules, now), undefined);
```
plus a routed run of `searchWellfound` over three synthetic pages: a role page with two listings (one applied), the same job again on its remote page, and a 404 group: yields the one job once, logs the 404 once, and loads nothing more from the 404 group.

- [ ] **Step 2: Run it to see it fail.**
- [ ] **Step 3: Implement `search.ts`.**
- [ ] **Step 4: Run the check and typecheck.** Expected: PASS; clean.
- [ ] **Step 5: Commit** `feat: search Wellfound's role pages and leave out old, senior, and closed jobs`

---

### Task 4: The note writer and the `note` answer source

**Files:**
- Create: `src/answering/note-writer.ts`
- Modify: `src/core/types.ts` (`AnswerSource` adds `'note'`), `src/dashboard/request-guard.ts`, `src/dashboard/routes.ts` (CSV sources), `src/dashboard/aggregate.ts` (Answers: `note` answers are not rule suggestions and do not count as answered-by-rule), `src/dashboard/public/js/components/chip.js` (order and the label "Note"), `src/dashboard/public/js/pages/answers.js`, `src/dashboard/public/js/pages/applications.js`, `src/dashboard/public/js/state.js`

**Interfaces:**
- Consumes: `ChainLike` (`src/answering/ai-answerer.ts`), `CandidateProfile` (`src/ai/prompt.ts`), `redactContacts` (`src/core/contacts.ts`).
- Produces:
  - `interface NoteRequest { question: string; job: Pick<JobRef, 'title' | 'company'>; description: string; maxLength?: number }`
  - `interface NoteResult { text: string; provider: string; model: string }`
  - `type WriteNote = (request: NoteRequest) => Promise<NoteResult | undefined>`
  - `isOpenQuestion(label: string): boolean` (false when the label asks for a short fact: link, url, github, portfolio, linkedin, website, salary, ctc, compensation, notice, years, how many, number, date, start, city, location, phone, email; true otherwise, the empty label included)
  - `noteProblem(text: string, maxLength: number | undefined, earlier: ReadonlySet<string>): string | undefined` (words between `min(40, floor(maxLength / 8))` and 200; length within `maxLength`; no `[ ] { } < >`; no email address or phone number; no `http`, `https`, or `www.`; not an earlier note, compared lower case with spaces squashed)
  - `class NoteWriter { constructor(chain: ChainLike, candidate: CandidateProfile, earlier: Iterable<string>, log?: Logger); write: WriteNote }` (one request; on a problem one correction to the same provider naming the problem; a second problem, or every provider resting, gives `undefined`; an accepted note joins `earlier`)
- The prompt (spec section 7): the system message says the note answers the box's question in the first person, 70 to 150 words (or under the box's limit), from the resume only, two or three specific matches with the description, no salary, notice period, links, or contact details, no placeholders, no greeting to an unnamed person, no sign-off, plain text only; the user message carries the candidate block, `Job: <title> at <company>`, the description after `redactContacts` and cut to its first 4,000 characters, `Question: <label>`, and the limit.

- [ ] **Step 1: Write `check-wf-4.mts`**

```ts
check('open or short', ['What interests you about working for this company?', 'Link to your GitHub', 'Expected CTC', 'Notice period (days)', ''].map(isOpenQuestion), [true, false, false, false, true]);
const words = (n: number) => Array.from({ length: n }, (_, i) => `word${i}`).join(' ');
check('fine', noteProblem(words(90), undefined, new Set()), undefined);
check('too short', typeof noteProblem(words(20), undefined, new Set()), 'string');
check('an address', typeof noteProblem(`${words(80)} me@x.io`, undefined, new Set()), 'string');
check('a link', typeof noteProblem(`${words(80)} https://x.io`, undefined, new Set()), 'string');
check('a placeholder', typeof noteProblem(`${words(80)} [Company]`, undefined, new Set()), 'string');
check('a small box shrinks the floor', noteProblem(words(30), 300, new Set()), undefined);
check('over the box', typeof noteProblem(words(90), 300, new Set()), 'string');
check('the same as an earlier note', typeof noteProblem(words(90), undefined, new Set([words(90).toLowerCase()])), 'string');
// A fake chain records what it was sent.
const sent: string[] = [];
const chain = fakeChain([`${words(80)} me@x.io`, words(90)], sent);
const writer = new NoteWriter(chain, { label: 'Candidate resume:', text: 'Resume text' }, []);
const note = await writer.write({ question: 'Why us?', job: { title: 'Dev', company: 'Acme' }, description: `Mail hr@acme.io or call 9876543210. ${'x'.repeat(20000)}` });
check('corrected once, then accepted', note?.text, words(90));
check('no address or phone in the request', sent.some((m) => /hr@acme\.io|9876543210/.test(m)), false);
check('the description is cut', sent[0].length < 6000, true);
check('two bad replies give nothing', await new NoteWriter(fakeChain(['bad [x]', 'bad [y]'], []), cand, []).write(req), undefined);
```

- [ ] **Step 2: Run it to see it fail.**
- [ ] **Step 3: Implement `note-writer.ts` and add `note` to the source lists** (the dashboard's chip shows "Note"; the Answers page counts notes and never offers them as rules).
- [ ] **Step 4: Run the check, typecheck, and the scratch `dashboard-walk.mts` on a scratch copy holding one `note` answer.** Expected: PASS; clean; WALK CLEAN.
- [ ] **Step 5: Commit** `feat: write a note for each open question from the resume and the job description`

---

### Task 5: The apply panel and the Wellfound portal, up to Send in a dry run

**Files:**
- Create: `src/portals/wellfound/job-page.ts`, `src/portals/wellfound/panel.ts`, `src/portals/wellfound/apply.ts`, `src/portals/wellfound/wellfound-portal.ts`
- Modify: `src/portals/create-portal.ts` (`PortalDeps` gains `writeNote?: WriteNote`; `'wellfound'` builds `WellfoundPortal`), `src/commands/apply.ts` (builds `NoteWriter` when AI providers exist, with the earlier notes from `qaStore.readAll()` whose source is `note`, and passes `writeNote`), `README.md` (a Wellfound section: commands, what the search leaves out, the panel, the note, dry run)

**Interfaces:**
- Consumes: Tasks 2 to 4; Indeed's `FormField`, `questionOf` (`src/portals/indeed/form-read.ts`) and `fillField` (`src/portals/indeed/form-fill.ts`), imported as they are.
- Produces:
  - `readJobPage(page: Page, jobId: string): Promise<{ state: 'can_apply' | 'already_applied' | 'external_apply' | 'no_apply_button'; descriptionHtml?: string }>` (the `JobListing:<id>` entry's `descriptionHtml`; the first visible button or link whose text matches `TEXT.apply` or `TEXT.applied`; a link to a host other than wellfound.com is `external_apply`)
  - `openPanel(page: Page): Promise<boolean>` (clicks the first visible `button` matching `TEXT.apply`, never one matching `TEXT.forbidden`, and waits up to 10 seconds for `SELECTORS.dialog`)
  - `readPanel(page: Page): Promise<{ fields: FormField[]; box: boolean; heading: string }>` (inside the dialog only; `box` is a visible reCAPTCHA `size=normal` frame or Turnstile frame)
  - `closePanel(page: Page): Promise<void>` (Cancel, else Escape; never a control matching `TEXT.forbidden`)
  - `pressSend(page: Page): Promise<boolean>`; `awaitSendOutcome(page: Page, ms: number): Promise<'sent' | 'refused' | 'timeout'>` (only reads: the dialog gone and `TEXT.sent` on the page, or the job page's Apply reading "Applied" after a reload, is `sent`; a new alert in the dialog is `refused`)
  - `applyToWellfoundJob(page: Page, job: JobRef, options: { answer: QuestionAnswerer; writeNote?: WriteNote; description: string; dryRun: boolean; checks: CheckCounter; waitForEnter: (m: string) => Promise<void>; captureDir: string; screenshotDir: string; pace?: () => Promise<void>; log?: Logger }): Promise<ApplyOutcome>`
  - `class WellfoundPortal implements Portal` (`id = 'wellfound'`; `ensureLoggedIn` launches, checks the login, and reads the applied ids once; `search` runs `searchWellfound` and keeps each listing's description by job id; `apply` calls `applyToWellfoundJob` with that description; `close`; no `syncStatuses`); `wellfoundPaths(dataDir)` (profile `browserProfileDir(dataDir, 'wellfound')`, captures `data/wellfound/captures`, screenshots `data/screenshots`)
- Outcomes (reasons as on the other sites): a job page check paused for; `already_applied`, `external_apply`, `no_apply_button` skipped; an open question with no `writeNote`, or `writeNote` giving nothing: skipped `no_note`; a required empty `file` field: skipped `needs_document`; `box`: skipped `captcha_box`, counted as a check (a second check in the run also sets `stopRequested` with `CAPTCHA_BOX_STOP`); a short or other field the pipeline cannot answer: failed `unanswered_question` with `blockedBy`; a panel that does not open, a field that cannot be filled, or (live) a Send button that is missing or stays disabled, as a panel asking for Wellfound's AI assessment may be: capture `data/wellfound/captures/<job>-panel.html` (stripped as Indeed's captures) and failed `unknown_step: <heading>`; dry run: the fills read back, Cancel, skipped `dry_run`; live: `sent` applied, `refused` failed `apply_refused`, `timeout` failed `no_outcome` with `submitAttempted`. Every outcome carries the answers given (notes as `{ text, source: 'note', provider, model }`).

- [ ] **Step 1: Write `check-wf-5.mts`** with routed synthetic pages (as check-captcha-box.mts):

```ts
// one open question: the note is written, filled, read back; Cancel pressed; Send never pressed
check('dry run with a note', [o.status, o.reason, o.qa[0].answer.source, sends, cancels], ['skipped', 'dry_run', 'note', 0, 1]);
check('a short question goes to the pipeline, not the note writer', [o.qa[0].answer.source, notesAsked], ['rule', 0]);
check('no note: skipped, nothing filled', [o.reason, filledValue], ['no_note', '']);
check('a required file', o.reason, 'needs_document');
check('a reCAPTCHA box in the panel', [o.reason, checks.seen, o.stopRequested ?? false], ['captcha_box', 1, false]);
check('live, the dialog closes with a confirmation', [o.status, o.submitAttempted], ['applied', true]);
check('live, nothing after Send', [o.status, o.reason, o.submitAttempted], ['failed', 'no_outcome', true]);
check('an Applied button', o.reason, 'already_applied');
check('Apply leaves Wellfound', o.reason, 'external_apply');
check('the pause before Apply and Send', paces, 2);
```

- [ ] **Step 2: Run it to see it fail.**
- [ ] **Step 3: Implement the four modules, the factory, and the apply command's note writer; write the README section.**
- [ ] **Step 4: Run the check, typecheck, then a dry run of five:** `DATA_DIR=<main> WELLFOUND_DRY_RUN=true WELLFOUND_MAX_APPLICATIONS_PER_RUN=5 npm run -s apply:wellfound < /dev/null`. Expected: PASS; clean; up to five `dry_run` records and their notes in `qa-log.jsonl` (counted by source); the applications page still lists 5 applications.
- [ ] **Step 5: Commit** `feat: apply to Wellfound jobs with a written note, stopping before Send in a dry run`

---

### Task 6: One live Wellfound application

**Files:**
- Modify: `docs/superpowers/specs/2026-11-07-wellfound-facts.md` (section 6: what the page showed after Send), `src/portals/wellfound/selectors.ts` (`TEXT.sent` if the page said otherwise)

- [ ] **Step 1: Run one capped live application:** `DATA_DIR=<main> WELLFOUND_DRY_RUN=false DRY_RUN=false WELLFOUND_MAX_APPLICATIONS_PER_RUN=1 MAX_CONSECUTIVE_FAILURES=1 npm run -s apply:wellfound < /dev/null`.
  Expected: one `applied` record (or `no_outcome` with a capture of what followed Send), and the applications page lists 6.
- [ ] **Step 2: Record what followed Send in the facts file, and correct `TEXT.sent` from the capture if it differs.**
- [ ] **Step 3: Run Task 5's check again and typecheck.** Expected: PASS; clean.
- [ ] **Step 4: Commit** `docs: record what Wellfound shows after Send application`

---

### Task 7: The description scanner and its store, fed by the runner

**Files:**
- Create: `src/core/jd-contacts.ts`, `src/storage/jd-contacts-store.ts`
- Modify: `src/portals/portal.ts` (`ApplyOutcome.description?: { html?: string; text?: string }`), `src/runner/run.ts` (`RunDeps.jdContacts?: Pick<JdContactsStore, 'record'>`; after an outcome is recorded, its description is scanned and stored; the log gives counts; an error is a warning and changes nothing), `src/commands/apply.ts` (passes `new JdContactsStore(join(dataDir, 'jd-contacts.jsonl'), log)`)

**Interfaces:**
- Produces:
  - `interface FoundContact { kind: 'link' | 'email'; value: string; text?: string }`
  - `extractContacts(input: { html?: string; text?: string }): FoundContact[]` (links: `href`s and addresses in the text, `www.` read as `https://www.`, `http` and `https` only, trailing `.,;:!?)]}'"` trimmed, a markdown `[text](url)` keeps its text; left out: hosts ending in naukri.com, naukimg.com, indeed.com, wellfound.com, angel.co, and paths ending in .png .jpg .jpeg .gif .svg .webp .ico .css .js; emails: addresses in the text and in `mailto:`, lower case, without example.com, example.org, example.net, domain.com, email.com, test.com, company.com, yourcompany.com, or the local parts yourname, name, xyz, abc, username; each kind and value once, the first text kept)
  - `interface JdContactLine { kind: 'link' | 'email'; value: string; text?: string; site: PortalId; jobId: string; title: string; company: string; applicationId: string; at: string }`
  - `class JdContactsStore { constructor(path: string, log: Logger); readAll(): Promise<JdContactLine[]>; record(job: JobRef, found: FoundContact[], at: string): Promise<{ links: number; emails: number }> }` (writes only site, job, kind, and value tuples not yet in the file; returns how many it wrote)

- [ ] **Step 1: Write `check-wf-7.mts`**

```ts
const found = extractContacts({ html: '<p>Apply at <a href="https://forms.acme.io/x">our form</a> or https://acme.io/careers). Mail HR@Acme.io. <a href="javascript:alert(1)">x</a> <a href="https://www.naukri.com/job">n</a> <img src="https://cdn.acme.io/logo.png"> mailto:jobs@acme.io me@example.com</p>' });
check('links', found.filter((f) => f.kind === 'link').map((f) => [f.value, f.text ?? null]), [['https://forms.acme.io/x', 'our form'], ['https://acme.io/careers', null]]);
check('emails', found.filter((f) => f.kind === 'email').map((f) => f.value), ['hr@acme.io', 'jobs@acme.io']);
check('markdown and www', extractContacts({ text: 'See [the brief](https://acme.io/brief) and www.acme.io.' }).map((f) => f.value), ['https://acme.io/brief', 'https://www.acme.io']);
// store: two records of the same job write its tuples once
check('first record', await store.record(job, found, at1), { links: 2, emails: 2 });
check('second record', await store.record(job, found, at2), { links: 0, emails: 0 });
// runner: a fake portal whose outcome carries a description; the log holds counts and no address
check('the run stored them', (await store.readAll()).length, 4);
check('the log names no address', logLines.some((l) => /@acme\.io/.test(l)), false);
```

- [ ] **Step 2: Run it to see it fail.**
- [ ] **Step 3: Implement the scanner, the store, the outcome field, and the runner's step.**
- [ ] **Step 4: Run the check and typecheck.** Expected: PASS; clean.
- [ ] **Step 5: Commit** `feat: save the links and email addresses in the job descriptions the tool reads`

---

### Task 8: Each site hands over its description

**Files:**
- Modify: `src/portals/naukri/job-details.ts` (`descriptionHtmlOf(body: unknown, jobId: string): string | undefined`, the details reply's `jobDetails.description` for this job), `src/portals/naukri/apply.ts` (every outcome returned after the reply is read carries `description: { html }`), `src/portals/indeed/page-state.ts` (`readDescriptionHtml(page: Page): Promise<string | undefined>`: the inner HTML of the description under `#vj-job-description-heading` in `#viewjob-job-content`, else `#jobDescriptionText`, at most 200,000 characters), `src/portals/indeed/apply.ts` (read after the job page's markers, before its state; every later outcome carries it), `src/portals/wellfound/wellfound-portal.ts` (the search's description as `text`, the job page's `descriptionHtml` as `html`)

- [ ] **Step 1: Write `check-wf-8.mts`**: `descriptionHtmlOf` on a synthetic reply (and `undefined` for another job's reply); `readDescriptionHtml` on a routed Indeed job page with the heading and a following section holding a link; Indeed's `applyToJob` on a routed job page and a review step in a dry run returns `description.html` holding that link; Wellfound's dry run outcome carries `text`.
- [ ] **Step 2: Run it to see it fail.**
- [ ] **Step 3: Implement the three hand-overs.**
- [ ] **Step 4: Run the check, typecheck, and one dry run per site with a cap of two** (`DRY_RUN=true MAX_APPLICATIONS_PER_RUN=2 npm run -s apply:naukri`, `INDEED_DRY_RUN=true INDEED_MAX_APPLICATIONS_PER_RUN=2 npm run -s apply:indeed`, `WELLFOUND_DRY_RUN=true WELLFOUND_MAX_APPLICATIONS_PER_RUN=2 npm run -s apply:wellfound`, each with `DATA_DIR=<main>` and `< /dev/null`), then count `jd-contacts.jsonl` lines by site and kind. Expected: PASS; clean; lines from the sites whose descriptions held any (counts only).
- [ ] **Step 5: Commit** `feat: hand each site's job description to the scanner`

---

### Task 9: The Links and Emails pages

**Files:**
- Create: `src/dashboard/contacts.ts`, `src/dashboard/public/js/pages/contacts-page.js`, `src/dashboard/public/js/pages/links.js`, `src/dashboard/public/js/pages/emails.js`
- Modify: `src/dashboard/records.ts` (`readJdContacts(dataDir): Promise<JdContactLine[]>`, `DATA_FILES` adds `jd-contacts.jsonl`), `src/dashboard/routes.ts` (`GET /api/contacts`), `src/dashboard/public/js/router.js` (routes `links` "Links" and `emails` "Emails", after Skipped, `range: true, site: true`), `src/dashboard/public/js/icons.js` (`links`, `emails`), `README.md` (the two pages)

**Interfaces:**
- Produces in `contacts.ts`: `interface ContactRow { value: string; kind: 'link' | 'email'; text: string | null; firstSeenAt: string; jobs: Array<{ applicationId: string; title: string; company: string; site: PortalId }> }`; `contactRows(lines: readonly JdContactLine[], query: { kind: 'link' | 'email'; site?: PortalId; from?: number; search?: string }): ContactRow[]` (one row per value, newest first by first seen; `site` keeps lines of that site; `from` keeps values first seen at or after it; `search` matches the value, the text, titles, and companies, case-insensitive).
- `GET /api/contacts?kind=link|email&site=&range=&search=&page=&pageSize=` answers `{ rows, total }` (the dashboard's page size rules); `&format=csv` answers `contacts-<kind>.csv` with the header `value,text,jobs,first_seen,sites,titles,companies`.
- The page module: one table (value, how many jobs, the jobs as title and company with a site chip linking to `#/applications/<id>`, first seen, a Copy button), the search box, Export; a link value is an `<a>` only when it starts with `http://` or `https://` (`target="_blank" rel="noopener noreferrer"`), an email value is `mailto:` only when it is one address; everything else is text. Empty state: "No links found yet" / "No email addresses found yet", with a line on where they come from.

- [ ] **Step 1: Write `check-wf-9.mts`** on a scratch copy with synthetic `jd-contacts.jsonl` lines (two sites, one value on two jobs, one `javascript:` value written by hand):

```ts
check('one row per value', rows.map((r) => [r.value, r.jobs.length]), [['https://b.io', 1], ['https://a.io/x', 2]]);
check('site filter', (await get('/api/contacts?kind=link&site=indeed')).body.total, 1);
check('search', (await get('/api/contacts?kind=email&search=acme')).body.total, 1);
check('csv header and escaping', csv.split('\n')[0], 'value,text,jobs,first_seen,sites,titles,companies');
check('a link with a comma is quoted', csv.includes('"https://a.io/x,y"'), true);
```
then the scratch `dashboard-walk.mts` over every page, the two new ones included, both themes, 1280 and 1000 px, plus: no `<a>` on the `javascript:` row.

- [ ] **Step 2: Run it to see it fail.**
- [ ] **Step 3: Implement the aggregation, the route, the pages, the icons, and the README part.**
- [ ] **Step 4: Run the check, typecheck, and the walk.** Expected: PASS; clean; WALK CLEAN.
- [ ] **Step 5: Commit** `feat: show the links and email addresses from job descriptions on two pages`

---

### Task 10: `apply:all`

**Files:**
- Create: `src/commands/apply-all.ts`
- Modify: `src/cli.ts` (`'apply-all': () => import('./commands/apply-all')`), `package.json` (`"apply:all": "tsx src/cli.ts apply-all"`), `README.md` (running every site at once)

**Interfaces:**
- Produces: `launchPlan(platform: NodeJS.Platform, sites: readonly SiteInfo[]): { windows: Array<{ title: string; command: string }> } | { lines: string[] }` (win32: one window per site, title the site's name, command `npm run apply:<id>`; else the lines to run in separate terminals); `run()` starts each window with `spawn('cmd.exe', ['/d', '/c', 'start', '"<title>"', 'cmd.exe', '/k', 'npm run apply:<id>'], { detached: true, stdio: 'ignore', windowsVerbatimArguments: true }).unref()`, prints one line per window, and returns at once. The windows inherit the environment, so a check run's `DRY_RUN=true` reaches all three.

- [ ] **Step 1: Write `check-wf-10.mts`**: `launchPlan('win32', SITES)` gives three windows titled Naukri, Indeed, Wellfound with their commands; `launchPlan('linux', SITES)` gives three lines.
- [ ] **Step 2: Run it to see it fail.**
- [ ] **Step 3: Implement the command and the README part.**
- [ ] **Step 4: Run the check, typecheck, and** `DRY_RUN=true MAX_APPLICATIONS_PER_RUN=1 INDEED_MAX_APPLICATIONS_PER_RUN=1 WELLFOUND_MAX_APPLICATIONS_PER_RUN=1 DATA_DIR=<main> npm run -s apply:all`. Expected: PASS; clean; three windows run and end, each leaving `dry_run` or skip records for its own site.
- [ ] **Step 5: Commit** `feat: start every site's run at once with apply:all`
