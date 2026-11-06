# Indeed Portal, Phases 3 to 6: Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or
> superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Build the Indeed portal end to end: the login check and the search (phase 3), the application form filled as a dry run
(phase 4), live applications (phase 5), and the statuses from My jobs (phase 6), so that `npm run apply:indeed`,
`npm run check-login:indeed`, and `npm run sync:indeed` work and the dashboard shows Indeed's rows and statuses.

**Architecture:** `src/portals/indeed/` mirrors `src/portals/naukri/` behind the same `Portal` interface: `selectors.ts`,
`page-state.ts`, `session.ts`, `search.ts`, `apply.ts`, `indeed-portal.ts`, plus two pieces Naukri has no need of, a reader of
one form step's fields (`form-read.ts`, `form-fill.ts`) and the step loop (`apply-form.ts`), and in phase 6 a My jobs reader
(`myjobs-parse.ts`, `status-sync.ts`). Phase 0 saw the search data, the job page, and the logged-out markers; the form, the
applied marker, and My jobs were not seen (the owner's login went into Naukri's profile). So the form reader rests on standard
HTML semantics (labels, legends, `required`, `aria-invalid`, button texts) rather than Indeed's generated class names, every
selector phase 0 did not see is marked `hypothesis` in `selectors.ts`, and every step the loop cannot place is saved to
`data/indeed/captures/` before the job fails, so the first logged-in dry run teaches the tool instead of guessing twice. Phase 6
makes the dashboard's status block site-neutral, with Naukri's extras left in its own block.

**Tech Stack:** Node.js 22, TypeScript strict ESM (extensionless relative imports in `src/`), tsx, Playwright 1.64 persistent
contexts in the installed Google Chrome through `launchNaukri` (`src/portals/naukri/session.ts`), zod, the node:http dashboard
with plain ES modules.

**Spec:** `docs/superpowers/specs/2026-11-01-indeed-portal-design.md` sections 7 to 11, with the facts of
`docs/superpowers/specs/2026-11-06-indeed-facts.md` and the outline in `docs/superpowers/plans/2026-11-01-04-indeed-portal.md`
under "Phases 3 to 6". The ledger of the outline plan (`.superpowers/sdd/2026-11-01-04-indeed-portal/progress.md`) carries the
rulings of phases 0 to 2; this plan's ledger is its own.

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
- Indeed's files: `data/indeed/browser-profile/`, `data/indeed/captures/`, `data/indeed/study/`, and (phase 6)
  `data/indeed-status.jsonl`. Run-in-progress files: `data/run-state-naukri.json` and `data/run-state-indeed.json`. Failure
  screenshots stay in `data/screenshots/`, named `indeed-<runId>-<jobKey>.png`.
- The company limit counts each site on its own; no rule spans the two sites (owner's decision).
- Git: the working tree is shared with other sessions. Build in the worktree `.worktrees/indeed-portal` on branch
  `feat/indeed-portal`, check `git branch --show-current` before every git write, and commit with `git commit -m "..." -- <paths>`.
- Dashboard text is ASCII, contrast is at least 4.5:1 in both themes, and the CSP stays `default-src 'self'`.
- Every selector and text marker lives in `src/portals/indeed/selectors.ts`, each marked `seen <date>` (from the facts file) or
  `hypothesis <date>`, as `naukri/selectors.ts` does. A hypothesis is replaced from a capture, never from a second guess.
- The owner is not logged in to Indeed's own profile in this session. Every check that needs the login is written against
  synthetic pages (`page.setContent`) in a scratch script; the live checks the spec names (dry runs on five jobs, the first live
  run at a cap of 1) are listed for the owner in the final message and in the README, not claimed.
- Reasons: the shared constants `DRY_RUN_REASON` (`dry_run`) and `EXTERNAL_APPLY_REASON` (`external_apply`); new skip reasons
  `no_resume` and `needs_document`; new failure reasons `unknown_step: <heading>` and `no_outcome`; `apply_refused: <text>` with
  `ApplyOutcome.refusal` as Naukri does.

## Review Focus

1. A results page whose embedded job model is missing or shaped differently (Indeed changes its page): the search logs one
   line and goes on with the next keyword, never throws or loops. Test: Task 3.2's check gives `parseResults` `undefined`, an
   array, and a model without `results`, and expects `[]` each time; `searchJobs` on a page with no model yields nothing.
2. A form step that comes back unchanged after Continue with no visible error (silent validation): one more Continue, then the
   end `timeout` with a capture, never a second round of answers and never an endless loop. Test: Task 4.3's synthetic form has
   a step whose Continue does nothing; the loop ends `timeout` after exactly two Continue presses.
3. Apply now opens the form in a new tab: the form page is that tab, a lost session there is reported as on the job page, and
   the tab is closed at the end with the job page left where it was. Test: Task 4.4's check uses an Apply now link with
   `target="_blank"` and expects the popup read and closed.
4. A My jobs status the tool has never seen ("Application viewed by employer", say): stored as it comes and placed by
   `classifyStatus`, never dropped. Test: Task 6.1's check classifies four Indeed status texts and one unseen text.
5. The dashboard refuses a site's sync only while that site runs, and an Indeed sync never opens Naukri's profile. Test: Task
   6.3's API check with a synthetic `run-state-naukri.json` alone expects `POST /api/sync {site:"indeed"}` to be accepted and
   `{site:"naukri"}` to be 409.

---

## Phase 3: login and search

### Task 3.1: Selectors, page state, and the session

**Files:**
- Create: `src/portals/indeed/selectors.ts`
- Create: `src/portals/indeed/page-state.ts`
- Create: `src/portals/indeed/session.ts`

**Interfaces:**
- Consumes: `launchNaukri`, `SessionOptions` from `src/portals/naukri/session.ts`; `FatalPortalError` from `src/portals/portal.ts`;
  `anyVisible`, `firstVisible` from `src/portals/naukri/page-state.ts` (re-exported here so Indeed's modules import one place).
- Produces:
  ```ts
  // selectors.ts
  export const INDEED_HOSTS = { apply: 'smartapply.indeed.com', myJobs: 'myjobs.indeed.com', accounts: 'secure.indeed.com' } as const;
  export interface IndeedUrls { origin: string; home: string; sessionProbe: string; myJobsApplied: string; viewJob(jobKey: string): string }
  export function indeedUrls(domain: string): IndeedUrls;   // origin https://<domain>; sessionProbe <origin>/jobs?q=software; viewJob <origin>/viewjob?jk=<encoded key>
  export const SELECTORS: { signInLink; accountMenu; jobCard; paginationNext; applyNow; companySiteApply; appliedMarker; continueButton; submitButton; formAlert; resumeChoice; fileInput };
  export const TEXT: { continueButton; submitButton; reviewButton; applied; companySite; checkTitle; checkUrl; loginPath; submitted; refusal; requiredMark; optionalMark; statusWords };
  export type StepKind = 'phone' | 'contact' | 'resume' | 'experience' | 'questions' | 'documents' | 'review' | 'confirmation' | 'unknown';
  export const STEP_RULES: ReadonlyArray<{ kind: Exclude<StepKind, 'unknown'>; path?: RegExp; heading?: RegExp }>;
  export const BEHAVIOUR: { settleMs: 1500; maxStepsPerJob: 15; afterContinueMs: 8000; dateInputFormat: 'YYYY-MM-DD'; myJobsMaxPages: 10 };
  // page-state.ts
  export class SessionLostError extends Error { readonly kind: 'login' | 'check'; readonly submitAttempted: boolean; constructor(kind?, options?: { submitAttempted?: boolean }) }
  export class RepeatedCheckError extends FatalPortalError;   // 'Indeed showed a second check in this run. Wait a while and run again.'
  export function isIndeedUrl(url: string, domain: string): boolean;   // https and the host is domain, indeed.com, or *.indeed.com
  export function isApplyFormUrl(url: string): boolean;   // https and the host is INDEED_HOSTS.apply
  export function isLoginUrl(url: string): boolean;   // the host is INDEED_HOSTS.accounts, or the path matches TEXT.loginPath
  export async function isCheckPage(page: Page): Promise<boolean>;   // TEXT.checkTitle on the title, or TEXT.checkUrl on the address
  export type JobPageState = 'already_applied' | 'external_apply' | 'no_apply_button' | 'can_apply';
  export async function detectJobPageState(page: Page): Promise<JobPageState>;
  export { anyVisible, firstVisible };
  // session.ts
  export const launchIndeed: typeof launchNaukri;
  export async function readLoggedInFlag(page: Page): Promise<boolean | undefined>;   // window.mosaic.providerData['mosaic-provider-jobcards'].metaData.mosaicProviderJobCardsModel.loggedIn when boolean
  export async function probeSession(page: Page, options: { domain: string; log?: Logger }): Promise<boolean>;
  export interface CheckCounter { seen: number }
  export async function passCheck(page: Page, options: { waitForEnter: (m: string) => Promise<void>; log?: Logger; checks: CheckCounter }): Promise<void>;
  export async function ensureLoggedIn(page: Page, options: { domain: string; waitForEnter; log: Logger; checks: CheckCounter; probe?: () => Promise<boolean> }): Promise<void>;
  ```

- [ ] **Step 1: Write `selectors.ts`** with these values and marks:
  - `signInLink: '[data-gnav-element-name="SignIn"]'` (seen 2026-11-06, logged out);
    `accountMenu: '[data-gnav-element-name="AccountMenu"], [aria-label*="account" i][aria-haspopup]'` (hypothesis);
    `jobCard: '[data-jk]'` (seen); `paginationNext: 'a[data-testid="pagination-page-next"]'` (seen);
    `applyNow: 'a[data-testid="viewjob-indeed-apply"], button[data-testid="viewjob-indeed-apply"]'` (seen, the link form);
    `companySiteApply: 'button[data-testid="viewjob-apply"], a[data-testid="viewjob-apply"]'` (seen, the button form);
    `appliedMarker: '[data-testid="viewjob-applied"], [data-testid*="applied" i]'` (hypothesis);
    `continueButton: 'button[data-testid="continue-button"], button[data-testid="ia-continueButton"]'` (hypothesis; TEXT.continueButton is the fallback by role and name);
    `submitButton: 'button[data-testid="ia-SubmitButton"], button[data-testid="submit-button"]'` (hypothesis; TEXT.submitButton is the fallback);
    `formAlert: '[role="alert"], [aria-live="assertive"], [data-testid*="error" i]'` (hypothesis; only visible matches with text count);
    `resumeChoice: '[data-testid*="ResumeCard" i], [data-testid*="resume" i] input[type="radio"], input[name*="resume" i]'` (hypothesis);
    `fileInput: 'input[type="file"]'`.
  - TEXT: `continueButton: /^continue$/i`, `submitButton: /^submit( your)? application$/i`, `reviewButton: /^review( your)? application$/i`,
    `applied: /^applied\b/i`, `companySite: /apply on company site/i`, `checkTitle: /just a moment|verify you are|attention required|captcha|access denied/i`,
    `checkUrl: /challenge|captcha/i`, `loginPath: /\/account\/(login|signin)|\/auth\b/i`,
    `submitted: /application (has been |was )?(submitted|sent)|you('ve| have) applied|applied to this job/i`,
    `refusal: /no longer (accepting|available)|already applied|cannot be submitted|could not submit|limit/i`,
    `requiredMark: /\(required\)|\*\s*$/i`, `optionalMark: /\(optional\)/i`,
    `statusWords: /application viewed|not selected|interviewing|offer received|hired|applied|submitted|draft/i` (the help-page words, seen in the spec).
  - STEP_RULES, in this order (the first match wins; a path match outranks a heading match across rules):
    `phone: path /phone|verify/, heading /verify.*phone|phone (number )?verification|enter the code/`;
    `confirmation: path /post-?apply|confirmation|success/, heading TEXT.submitted`;
    `review: path /review/, heading /review your application/`;
    `contact: path /contact/, heading /contact information/`;
    `resume: path /resume/, heading /\bresume\b|\bcv\b/`;
    `experience: path /experience|work-?history/, heading /relevant experience|past job|work experience/`;
    `questions: path /question/, heading /question/`;
    `documents: path /document|cover-?letter|supporting/, heading /cover letter|supporting document|document/`.
    All case-insensitive; every rule is a hypothesis except the apply host, dated.
- [ ] **Step 2: Write `page-state.ts`.** `detectJobPageState`: an `appliedMarker` visible, or an `applyNow`/`companySiteApply` control whose text matches `TEXT.applied`, gives `already_applied`; a visible `companySiteApply`, or an `applyNow` whose text matches `TEXT.companySite` or whose `href` host is outside Indeed (`isIndeedUrl` false, apply host included), gives `external_apply`; no visible `applyNow` gives `no_apply_button`; else `can_apply`. Read the first visible match only (`firstVisible`).
- [ ] **Step 3: Write `session.ts`.** `probeSession`: `about:blank`, then `sessionProbe` with `domcontentloaded`; `isCheckPage` → `SessionLostError('check')`; `isLoginUrl` → false; `readLoggedInFlag` when boolean (debug-log the source); else wait 1500 ms and answer "no visible `signInLink` and a visible `accountMenu`". `ensureLoggedIn`: probe (a thrown `SessionLostError('check')` runs `passCheck` and probes again; any other failure counts as logged out unless the page is closed or the error is a `FatalPortalError`); when logged out, open `home` and loop `waitForEnter('Log in to Indeed in the browser window, then press Enter.')` → probe, warning `indeed: still not logged in`. `passCheck`: not a check → return; `checks.seen += 1`; a second one (`seen > 1`) throws `RepeatedCheckError`; else `waitForEnter('Indeed is showing a check. Pass it in the browser window, then press Enter.')`, wait `BEHAVIOUR.settleMs`, and a check still showing throws `SessionLostError('check')`.
- [ ] **Step 4: Typecheck.** Run: `npm run typecheck`. Expected: `> tsc --noEmit` and nothing else.
- [ ] **Step 5: Scratch check** `check-task-3-1.mts` in the scratchpad: `isIndeedUrl` (https://in.indeed.com/viewjob → true; https://smartapply.indeed.com/x → true; http://in.indeed.com → false; https://indeed.com.evil.com → false; https://evil.com/?in.indeed.com → false), `isLoginUrl` (https://secure.indeed.com/auth → true; https://in.indeed.com/jobs → false), `detectJobPageState` on four `setContent` pages (an Apply now link to smartapply → can_apply; a company-site button → external_apply; an Apply now link to https://careers.example.com → external_apply; a page with neither → no_apply_button; an applied marker → already_applied), `isCheckPage` on a page titled "Just a moment..." → true, `readLoggedInFlag` with `window.mosaic` set by an init script to true, false, and absent → true, false, undefined. Expected: every line `PASS`, 14 of 14.
- [ ] **Step 6: Commit.** `git commit -m "feat: add Indeed's selectors, page states, and session check" -- src/portals/indeed/selectors.ts src/portals/indeed/page-state.ts src/portals/indeed/session.ts`

### Task 3.2: Search

**Files:**
- Create: `src/portals/indeed/search.ts`

**Interfaces:**
- Consumes: Task 3.1's `indeedUrls`, `SELECTORS`, `isCheckPage`, `isLoginUrl`, `SessionLostError`, `readLoggedInFlag`; `JobRef`, `SearchFilters` from `src/core/types.ts`; `httpsUrlOf`, `isRecord` from `src/core/json-fields.ts`; `describeFailure`.
- Produces:
  ```ts
  export const FROMAGE_STEPS = [1, 3, 7, 14] as const;
  export function fromageFor(days: number | undefined): number | undefined;   // the first step >= days; above 14 gives undefined (no age filter)
  export function buildSearchUrl(domain: string, keyword: string, location: string, options: { fromage?: number; start: number }): string;
  export interface JobCardsModel { loggedIn?: boolean; results: unknown[] }
  export async function readJobCardsModel(page: Page): Promise<JobCardsModel | undefined>;
  export function parseResults(model: unknown, domain: string): { jobs: JobRef[]; leftOutApplied: number; leftOutExpired: number };
  export interface SearchOptions { domain: string; log?: Logger; onSessionLost?: (error: SessionLostError) => Promise<void>; settleMs?: number }
  export async function* searchJobs(page: Page, filters: SearchFilters, options: SearchOptions): AsyncGenerator<JobRef>;
  ```

- [ ] **Step 1: Write `buildSearchUrl` and `fromageFor`.** The address is `https://<domain>/jobs?q=<keyword>&l=<location>&sort=date` (seen), with `&fromage=<n>` when given and `&start=<n>` when `start > 0`; `l` is left out when the location is empty. The location `remote` (any case) is sent as `Remote`.
- [ ] **Step 2: Write `readJobCardsModel` and `parseResults`.** The model is `window.mosaic.providerData['mosaic-provider-jobcards'].metaData.mosaicProviderJobCardsModel` (seen); `readJobCardsModel` returns undefined unless it is an object with a `results` array. `parseResults` maps each result that is an object: `jobkey` (non-empty string, else the result is skipped) → `id`; `title` (else `displayTitle`, else skipped) → `title`; `company` → `company` (else `Unknown`); `formattedLocation` → `location`; `salarySnippet.text` → `salary` and `salaryText`; `pubDate` (else `createDate`, epoch milliseconds) → `postedAt` ISO; `indeedApplyEnabled === true` → `applyType: 'portal'`, `redirectToThirdPartySite === true || indeedApplyEnabled === false` → `'company_site'`, else undefined; `jobTypes` (strings) → `tags`; `remoteLocation === true` → `workMode: 'Remote'`; `snippet` (HTML) → `descriptionExcerpt` (tags stripped, whitespace collapsed, 600 characters); `url` is `indeedUrls(domain).viewJob(jobkey)` and nothing else from the result is ever opened (`thirdPartyApplyUrl` is ignored). A result with `expired === true` is left out and counted; one with `appliedOrGreater === true` is left out and counted (the account already applied; the ledger keeps the tool's own records).
- [ ] **Step 3: Write `searchJobs`.** For each keyword, for each location (one search per place, spec 7.2; no locations means one search with an empty place), pages `start = (pageNo - 1) * 10` (seen: the next link carries `start=10`) while `pageNo <= filters.maxPages`: log `indeed: searching "<keyword>" in <place or 'any place'> page <n>`, `goto` with `domcontentloaded`, wait `settleMs` (default `BEHAVIOUR.settleMs`), `isLoginUrl` → `SessionLostError('login')`, `isCheckPage` → `SessionLostError('check')`, read the model; `loggedIn === false` → `SessionLostError('login')`; no model → warn `indeed: no job data on the results page for ... , going on with the next search` and end this keyword-and-place; log the counts left out at debug; a page with no job not yet seen (by id, across the whole search) ends the keyword-and-place. A `SessionLostError` goes to `onSessionLost` once and the same page is loaded again; a second loss reaches the caller. Any other navigation error is warned and ends the keyword-and-place, unless the page is closed.
- [ ] **Step 4: Typecheck.** Run: `npm run typecheck`. Expected: clean.
- [ ] **Step 5: Scratch check** `check-task-3-2.mts`: `fromageFor` (1→1, 2→3, 7→7, 10→14, 14→14, 15→undefined, undefined→undefined); `buildSearchUrl` with a keyword with spaces and `remote`; `parseResults` on undefined, `[]`, `{}` → empty with zero counts; on a model of four results (one portal, one company-site, one expired, one applied) → one portal job with the right url/applyType, one company-site, counts 1 and 1; `searchJobs` on a `setContent` page where an init script sets a model with two results and the next page has the same two → two jobs yielded, then the keyword ends (`maxPages: 3`, but only two loads happen: count the `goto` calls through `page.on('framenavigated')`). Expected: every line `PASS`.
- [ ] **Step 6: Commit.** `git commit -m "feat: read Indeed's search results" -- src/portals/indeed/search.ts`

### Task 3.3: The portal, `createPortal`, and `check-login:indeed`

**Files:**
- Create: `src/portals/indeed/indeed-portal.ts`
- Modify: `src/portals/create-portal.ts`, `src/commands/check-login.ts`, `src/commands/apply.ts` (the `buildAnswerer` warning's `naukri:` prefix becomes site-neutral), `src/dashboard/records.ts` (DATA_FILES gains nothing yet)

**Interfaces:**
- Consumes: Tasks 3.1 and 3.2; `Portal`, `ApplyOutcome`, `ApplyRunContext` from `src/portals/portal.ts`; `browserProfileDir` from `src/portals/sites.ts`.
- Produces:
  ```ts
  export function indeedPaths(dataDir: string): { userDataDir: string; screenshotDir: string; captureDir: string };   // browserProfileDir(dataDir,'indeed'), <dataDir>/screenshots, <dataDir>/indeed/captures
  export interface IndeedPortalDeps { config: Config; log: Logger; waitForEnter: (m: string) => Promise<void>; launch?: typeof launchIndeed; applyJob?: typeof applyToJob; probe?: () => Promise<boolean> }
  export class IndeedPortal implements Portal { readonly id = 'indeed'; ensureLoggedIn(); search(filters); apply(job, answer, run); takeLeftOut(); stats(); close() }
  // create-portal.ts
  export interface PortalDeps { config: Config; log: Logger; waitForEnter: (message: string) => Promise<void> }
  export function createPortal(site: PortalId, deps: PortalDeps): Portal;
  ```

- [ ] **Step 1: Write `indeed-portal.ts`.** `ensureLoggedIn` launches `launchIndeed({ userDataDir, headless, handleSignals: false })` once and calls the session's `ensureLoggedIn` with `config.indeed.domain`, the portal's `CheckCounter` (one per run), and `deps.probe`. `search` wraps `searchJobs` as Naukri's `trustedJobs` does: a job whose url fails `isIndeedUrl` is dropped and counted (`leftOutUntrusted`); a `company_site` job is counted (`leftOutCompanySite`) and, when `config.indeed.listCompanySiteJobs`, kept for `takeLeftOut`; an `applyType` of undefined goes on to the job page. `apply` throws `new Error('IndeedPortal.apply arrives with Task 4.4')` for now, after checking `isIndeedUrl`. `stats()` returns `{ leftOutCompanySite, leftOutUntrusted }`. `close` closes the context.
- [ ] **Step 2: `createPortal`** takes `PortalDeps` and returns `new IndeedPortal(deps)` for `indeed`; `wellfound` still throws `<Site> is not built yet.`.
- [ ] **Step 3: `check-login.ts`** takes the site from the context: for Indeed it launches `indeedPaths(...).userDataDir`, probes with `probeSession(page, { domain, log })`, prints `Indeed session is valid.` / `No Indeed session yet.` / `Logged in. The session is saved in the browser profile for future runs.`, and asks through the session's `ensureLoggedIn`; Naukri keeps its lines word for word. The `is not built yet` refusal stays for `wellfound`.
- [ ] **Step 4: Typecheck.** Run: `npm run typecheck`. Expected: clean.
- [ ] **Step 5: Live logged-out check (no login needed).** Run: `npm run check-login:indeed < /dev/null` (a window opens on the Indeed profile for a few seconds). Expected: `No Indeed session yet.` then the prompt fails on the closed input (exit 1), and no Naukri window. Then a scratch script `live-task-3-3.mts` that launches the Indeed profile with `launchIndeed`, loads `buildSearchUrl(domain, <first INDEED/NAUKRI keyword>, <first location>, { fromage: 7, start: 0 })`, runs `readJobCardsModel` and `parseResults`, prints the counts only (jobs, portal, company-site, left out), and closes. Expected: `loggedIn: false`, about 15 results, more than zero of each apply type; nothing personal printed.
- [ ] **Step 6: Commit.** `git commit -m "feat: add the Indeed portal with its login check and search" -- src/portals/indeed/indeed-portal.ts src/portals/create-portal.ts src/commands/check-login.ts src/commands/apply.ts`

## Phase 4: the form as a dry run

### Task 4.1: Reading one form step

**Files:**
- Create: `src/portals/indeed/form-read.ts`

**Interfaces:**
- Consumes: Task 3.1's `STEP_RULES`, `TEXT`, `SELECTORS`, `StepKind`; `questionKey` from `src/core/question-key.ts`; `Question`, `QuestionType` from `src/core/types.ts`; `stripTerminalControls`.
- Produces:
  ```ts
  export type FieldKind = 'radio' | 'checkbox' | 'select' | 'text' | 'textarea' | 'number' | 'date' | 'tel' | 'email' | 'file' | 'other';
  export interface FormOption { text: string; selector: string }   // selector: one input (radio/checkbox) or one option value (select)
  export interface FormField { selector: string; kind: FieldKind; label: string; required: boolean; empty: boolean; invalid: boolean; options?: FormOption[]; placeholder?: string; prefilled: boolean }
  export interface FormStep { url: string; path: string; headings: string[]; kind: StepKind; fields: FormField[]; buttons: string[]; alerts: string[] }
  export async function readFormStep(page: Page): Promise<FormStep>;
  export function classifyStep(path: string, headings: string[], buttons: string[]): StepKind;
  export function questionOf(field: FormField): Question;
  export function describeStep(step: FormStep): string;   // '<kind> at <path>: "<first heading>", <n> fields, buttons <...>' for the log, text sanitized
  ```

- [ ] **Step 1: Write the in-page reader** (one `page.evaluate`, no named functions inside it, every selector it builds is `#<CSS.escape(id)>` when the element has an id, else `[name="..."]` with an index, else a path of `:nth-child` from `body`). For every visible `input` (not `hidden`, `submit`, `button`), `select`, and `textarea`: the own label is `label[for=id]`, else the wrapping `label`, else `aria-label`, else `aria-labelledby` texts. Radio and checkbox inputs sharing a `name` (or a `fieldset`) form one field whose `options` are the inputs' own labels in DOM order and whose `label` is the `fieldset`'s `legend`, else the `aria-label`/`aria-labelledby` of the closest `[role="group"]` or `[role="radiogroup"]`, else the text of the nearest preceding element among `label, legend, h1, h2, h3, p, span, div` that has text, is not inside the group, and is not an option label. `required` is `required`, `aria-required="true"`, or `TEXT.requiredMark` on the label, and false when `TEXT.optionalMark` matches. `empty` is no checked input in a group, an empty value otherwise, or for a select a chosen option with an empty value or a placeholder text (`TEXT.selectPlaceholder` from Naukri's selectors, reused). `prefilled` is `!empty` at read time. `invalid` is `aria-invalid="true"` or a visible alert whose `id` the input's `aria-describedby` names. `kind` is the input's own `type` (`number`, `date`, `tel`, `email`, `file`, `radio`, `checkbox`), `select`, `textarea`, `text` for `text`/`search`/`url`/no type, else `other`. `headings` are the visible `h1, h2, h3` texts; `buttons` the visible button and `input[type=submit]` texts; `alerts` the visible texts under `SELECTORS.formAlert`. Texts are collapsed and cut to 300 characters; the reader never throws (a closed page gives an empty step).
- [ ] **Step 2: Write `classifyStep`.** A visible button matching `TEXT.submitButton` makes the step `review` (the surest sign); otherwise the first `STEP_RULES` rule whose `path` matches the path, else the first whose `heading` matches any heading; else `unknown`.
- [ ] **Step 3: Write `questionOf`.** `radio` → `single`, `checkbox` → `multi`, `select` → `select`, `number` → `number`, `date` → `date` with `dateFormat: BEHAVIOUR.dateInputFormat`, everything else → `text`; `text` is the label (else the placeholder, else `Question <n>` is never used: a field with no label and no placeholder keeps `label: ''` and the loop skips it when optional, fails `unanswered_question` when required); `options` the option texts; `required` as read; `key` from `questionKey(text, type, options)`.
- [ ] **Step 4: Typecheck.** Expected: clean.
- [ ] **Step 5: Scratch check** `check-task-4-1.mts` with one `setContent` page holding: a radio group in a fieldset (legend "Are you authorized to work in India? (required)"), a checkbox group under a `[role=group][aria-label]`, a `select` with a placeholder option, a required `input[type=number]` with a label, an optional textarea "(optional)", a `date` input, a prefilled text input, a file input, and one `[role=alert]`; headings and a Continue button. Expected: 8 fields with the kinds, labels, required flags, empties, and option counts asserted one by one; `classifyStep('/beta/indeedapply/form/questions', [...], ['Continue'])` → `questions`; `classifyStep('/x', ['Please review your application'], ['Submit your application'])` → `review`; `classifyStep('/x', ['Something new'], ['Continue'])` → `unknown`; `questionOf` of the radio field has type `single`, two options, `required: true`. Every line `PASS`.
- [ ] **Step 6: Commit.** `git commit -m "feat: read the fields of one Indeed form step" -- src/portals/indeed/form-read.ts`

### Task 4.2: Filling a field, pressing Continue, reading errors, profile fields

**Files:**
- Create: `src/portals/indeed/form-fill.ts`

**Interfaces:**
- Consumes: Task 4.1's `FormField`, `FormStep`; `Answer` from `src/core/types.ts`; `Profile` from `src/config/profile.ts`; `ResumeText` from `src/config/resume.ts`; `formatDate` from `src/answering/guess-answerer.ts`.
- Produces:
  ```ts
  export async function fillField(page: Page, field: FormField, answer: Answer): Promise<void>;   // throws with a one-line reason when the answer does not fit the field
  export async function pressContinue(page: Page): Promise<boolean>;   // SELECTORS.continueButton, else getByRole('button', { name: TEXT.continueButton }), else a button matching TEXT.reviewButton; false when none is visible
  export async function pressSubmit(page: Page): Promise<boolean>;     // SELECTORS.submitButton, else getByRole('button', { name: TEXT.submitButton })
  export function profileValueFor(field: FormField, profile: Profile, resume?: ResumeText): string | undefined;
  export function stepSignature(step: FormStep): string;   // path + first heading + the fields' selectors, to tell whether Continue moved on
  ```

- [ ] **Step 1: Write `fillField`.** `radio`: click the chosen option's input (`optionIndexes[0]`) unless checked; `checkbox`: check every chosen option, leave the rest; `select`: `selectOption` by the option's value; `text`/`textarea`/`number`/`tel`/`email`: `fill(answer.text)` with line breaks and tabs turned to spaces, and for `number` only the digits and one dot kept; `date`: an `input[type=date]` gets the text if it is already `YYYY-MM-DD`, else the date parsed from `DD/MM/YYYY` and reformatted; `file` and `other` throw `cannot fill a <kind> field`. An answer with no option index for a choice field, or no text for a text field, throws before anything is clicked.
- [ ] **Step 2: Write `profileValueFor`** by label, case-insensitive, first match wins: `/first name|given name/` → the first word of `personal.fullName`; `/last name|surname|family name/` → the rest (the first word again when there is only one); `/^(full )?name$|your name/` → `fullName`; `/e-?mail/` → `personal.email`; `/phone|mobile/` → `personal.phone`; `/city|location|where do you live/` → `personal.currentLocation`; `/job title|current title|position|role/` → `resume?.currentTitle ?? profile.experience.currentTitle`; `/company|employer/` → `profile.experience.currentCompany`; else undefined. Phone and email never go anywhere but the field.
- [ ] **Step 3: Write `pressContinue`, `pressSubmit`, `stepSignature`.** Clicks use the first visible match with a 5-second timeout.
- [ ] **Step 4: Typecheck.** Expected: clean.
- [ ] **Step 5: Scratch check** `check-task-4-2.mts`: on a `setContent` page, fill a radio, a checkbox pair, a select, a number ("3 years" → "3"), a date input from `15/08/2020` → value `2020-08-15`, read the values back; `pressContinue` returns true on a page with a `Continue` button, false without; `profileValueFor` on nine labels with a synthetic profile (the example profile's shape with placeholder values, never the owner's) gives the expected fields. Every line `PASS`.
- [ ] **Step 6: Commit.** `git commit -m "feat: fill Indeed's form fields and press Continue" -- src/portals/indeed/form-fill.ts`

### Task 4.3: The step loop

**Files:**
- Create: `src/portals/indeed/apply-form.ts`

**Interfaces:**
- Consumes: Tasks 3.1, 4.1, 4.2; `QaPair` from `src/portals/portal.ts`; `QuestionAnswerer`, `JobRef`, `Question` from `src/core/types.ts`; `passCheck`, `CheckCounter` from Task 3.1; `isLoginUrl`, `isIndeedUrl`, `isApplyFormUrl`, `SessionLostError`.
- Produces:
  ```ts
  export type FormEnd = 'submitted' | 'dry_run' | 'skip_job' | 'stop_run' | 'unanswered' | 'fill_not_accepted' | 'no_resume' | 'needs_document' | 'unknown_step' | 'external' | 'refused' | 'timeout';
  export interface FormResult { end: FormEnd; qa: QaPair[]; unanswered?: Question; refusal?: string; step?: string; submitPressed: boolean }
  export interface FormOptions { answer: QuestionAnswerer; job: JobRef; dryRun: boolean; profile: Profile; resume?: ResumeText; domain: string; waitForEnter: (m: string) => Promise<void>; checks: CheckCounter; log?: Logger; captureDir?: string; stepTimeoutMs?: number }
  export async function runApplyForm(page: Page, options: FormOptions): Promise<FormResult>;
  export async function captureStep(page: Page, step: FormStep, options: Pick<FormOptions, 'captureDir' | 'job' | 'log'>, tag: string): Promise<void>;   // <captureDir>/<jobKey>-<n>-<tag>.html plus a .json of the FormStep, never throws
  ```

- [ ] **Step 1: Write the loop.** For `n` from 1 to `BEHAVIOUR.maxStepsPerJob`: wait `settleMs`, `passCheck`; `isLoginUrl(url)` → throw `SessionLostError('login', { submitAttempted: submitPressed })`; a url outside Indeed (`!isIndeedUrl(url, domain)`) → `external`; read the step, log `indeed: step <n> <describeStep>`. Then by kind:
  `confirmation` → `submitted`.
  `phone` → the first time in this job: `waitForEnter('Indeed asks you to verify your phone number. Do it in the browser window, then press Enter.')`, then read again (no Continue); the second time → `unknown_step` with a capture.
  `review` → `dryRun` ? `dry_run` : `pressSubmit` (false → capture, `timeout`), `submitPressed = true`, and the next read decides (a `submitted` or a `refused` end, else `timeout` after the loop).
  `resume` → no `SELECTORS.resumeChoice` checked/selected (`aria-checked`, `checked`, or `[aria-pressed=true]`) and no field prefilled → `no_resume`; else Continue.
  `documents` → a required empty `file` field → `needs_document`; else Continue (optional ones left empty).
  `contact`, `experience` → every required empty field gets `profileValueFor`; a field with none → `unanswered` with that field's question; then Continue.
  `questions` → every field in order: prefilled → left as it is (Indeed fills past answers); `file` → treated as `documents`; else `questionOf` → `options.answer(question, { job })`: `skip_job`/`stop_run` end the job so; `unanswered` on a required question → `unanswered`; on an optional one → left empty; an answer is filled (`fillField`; a throw → `fill_not_accepted` with the pair marked rejected) and pushed to `qa`. Then Continue.
  `unknown` → capture with tag `unknown`; no required empty field → Continue; else `unknown_step` with `step` set to the first heading.
  After Continue (or Submit): wait up to `BEHAVIOUR.afterContinueMs` for the signature to change or an alert to show. Alerts or invalid fields on the same step: each invalid field answered this step is marked `rejected` in `qa` and asked once more (the pipeline may give the same answer); a second rejection of the same field → `fill_not_accepted`. The same signature with no alert: one more Continue; the same again → capture with tag `stuck`, `timeout`. A visible alert matching `TEXT.refusal` after Submit → `refused` with its text.
  The loop running out → `timeout`.
- [ ] **Step 2: Write `captureStep`**: `mkdir -p`, `<jobKey>-<n>-<tag>.html` (outerHTML of `body`, scripts stripped as the study script does, emails and Indian mobile numbers masked with the study script's patterns) and `.json` (the FormStep), one info line with the path.
- [ ] **Step 3: Typecheck.** Expected: clean.
- [ ] **Step 4: Scratch check** `check-task-4-3.mts`: a `setContent` single-page form driven by an inline script (the CSP does not apply to `setContent` pages) whose Continue swaps steps: contact (prefilled) → questions (a required radio, an optional text, a required number) → review (Submit button) and, when Submit is pressed, a confirmation heading. The answerer is a scripted map. Expected: (a) dry run: end `dry_run`, 2 qa pairs (the optional text unanswered: the scripted answerer returns `unanswered` for it), `submitPressed: false`; (b) live: `submitted`, `submitPressed: true`; (c) a form whose questions step marks the number field `aria-invalid` after the first Continue and accepts the second: `submitted` with the first pair rejected and the second kept; (d) a step whose Continue does nothing: `timeout` after exactly two Continue clicks (count the clicks through a `data-clicks` attribute); (e) a resume step with nothing selected: `no_resume`; (f) a documents step with a required file input: `needs_document`; (g) an unknown heading with no required field: continues to the next step. Every line `PASS`.
- [ ] **Step 5: Commit.** `git commit -m "feat: walk Indeed's application form step by step" -- src/portals/indeed/apply-form.ts`

### Task 4.4: Applying to one job, the portal's `apply`, optional questions, and the Skipped page

**Files:**
- Create: `src/portals/indeed/apply.ts`
- Modify: `src/portals/indeed/indeed-portal.ts` (`apply`, the deps gain `profile` and `resume`), `src/portals/create-portal.ts` (`PortalDeps` gains `profile: Profile; resume?: ResumeText`), `src/commands/apply.ts` (passes them; the `naukri:` prefix of `buildAnswerer`'s warning becomes `<site>:`), `src/answering/ai-answerer.ts`, `src/answering/guess-answerer.ts`, `src/answering/human-answerer.ts` (an optional question returns undefined at once), `src/dashboard/public/js/pages/skipped.js` (two reasons), `src/portals/naukri/naukri-portal.ts` (none: Naukri ignores the new deps)

**Interfaces:**
- Consumes: Tasks 3.1, 3.3, 4.3; `DRY_RUN_REASON`, `EXTERNAL_APPLY_REASON`, `ApplyOutcome`; `captureScreenshot` from `src/portals/naukri/apply.ts` (exported there already).
- Produces:
  ```ts
  export interface ApplyOptions { answer: QuestionAnswerer; dryRun: boolean; profile: Profile; resume?: ResumeText; domain: string; screenshotDir: string; captureDir?: string; runId: string; waitForEnter; checks: CheckCounter; log?: Logger; navigationTimeoutMs?: number }
  export async function applyToJob(page: Page, context: BrowserContext, job: JobRef, options: ApplyOptions): Promise<ApplyOutcome>;
  export function outcomeFromForm(result: FormResult, job: JobRef): ApplyOutcome;
  ```

- [ ] **Step 1: Write `outcomeFromForm`**: `submitted` → `applied` (`submitAttempted: true`); `dry_run` → skipped `DRY_RUN_REASON`; `skip_job` → skipped `skipped_by_user`; `stop_run` → skipped `stopped_by_user` with `stopRequested`; `unanswered` → failed `unanswered_question` with `blockedBy`; `fill_not_accepted` → failed `fill_not_accepted`; `no_resume` → skipped `no_resume`; `needs_document` → skipped `needs_document`; `external` → skipped `EXTERNAL_APPLY_REASON`; `unknown_step` → failed `unknown_step: <step>`; `refused` → failed `apply_refused: <text>` with `refusal`; `timeout` → failed `no_outcome`. Every outcome after a Submit press carries `submitAttempted: true` except `refused`; every one carries `qa` and `job`.
- [ ] **Step 2: Write `applyToJob`.** `goto(job.url)` with `domcontentloaded` (30 s); `isLoginUrl` → `SessionLostError('login')`; `passCheck`; a landing outside Indeed → skipped `redirected_off_site`; wait for any of `applyNow`, `companySiteApply`, `appliedMarker` up to 10 s; `detectJobPageState` other than `can_apply` → skipped with that state. Then Apply now: listen for a new page (`context.waitForEvent('page', { timeout: 8000 })`) before the click; the form page is the popup when one opened (wait for `domcontentloaded`), else the same page. `runApplyForm(formPage, ...)` → `outcomeFromForm`. A failed outcome takes a screenshot `indeed-<runId>-<jobKey>.png` of the form page and, for `no_outcome`, a capture with tag `end`. In `finally`: a popup is closed unless the session was lost on it; the job page goes to `about:blank` unless the session was lost. A thrown `SessionLostError` or `FatalPortalError` passes through; any other error gives failed `error: <reason>` with a screenshot, `submitAttempted` when Submit was pressed.
- [ ] **Step 3: The portal's `apply`** mirrors Naukri's: a lost session (`login` → `ensureLoggedIn`; `check` → `passCheck` on the page, which throws `RepeatedCheckError` on the second check of the run) is put right once and the job tried again; a second loss fails the job as `session_lost` (with `submitAttempted` carried); a session that cannot be put right returns `stopRequested`.
- [ ] **Step 4: Optional questions.** In `AiAnswerer.answer`, `GuessAnswerer.answer`, and `HumanAnswerer.answer`: `if (!question.required) return undefined;` first, with a one-line comment (spec 7.5: optional questions are answered from rules and saved answers only). Naukri's questions are always required, so nothing changes there.
- [ ] **Step 5: Skipped reasons** in `pages/skipped.js`'s reason table: `no_resume: { label: 'No resume on Indeed', text: () => 'Indeed had no resume chosen for the application. Add a resume to your Indeed profile, then run again.' }`, `needs_document: { label: 'Needs a document', text: () => 'The application asks for a file (a cover letter or another document). The tool uploads nothing; apply by hand if you want this job.' }`.
- [ ] **Step 6: Typecheck.** Expected: clean.
- [ ] **Step 7: Scratch check** `check-task-4-4.mts`: `outcomeFromForm` for every `FormEnd` (12 lines); `applyToJob` against a local job page served from `setContent` whose Apply now is a link with `target="_blank"` to a second `setContent`-able page is not possible, so instead: a `page.route` of `https://smartapply.indeed.com/**` answers a form page and the job page's link opens it in a popup; expected `dry_run` outcome with the popup closed (`context.pages().length` back to 1) and the job page on `about:blank`; the same with a company-site button → `external_apply`; an applied marker → `already_applied`. Then the three answer tiers with `required: false` → undefined each. Every line `PASS`.
- [ ] **Step 8: Dry-run gate check (no login).** Run: `DRY_RUN=true INDEED_MAX_APPLICATIONS_PER_RUN=1 npm run apply:indeed < /dev/null`. Expected: the run line names Indeed and DRY RUN, then `No Indeed session` handling ends on the closed input (exit 1) with no application record written (count `applications.jsonl` lines before and after).
- [ ] **Step 9: Commit.** `git commit -m "feat: apply to an Indeed job through its form, stopping at review in a dry run" -- src/portals/indeed/apply.ts src/portals/indeed/indeed-portal.ts src/portals/create-portal.ts src/commands/apply.ts src/answering/ai-answerer.ts src/answering/guess-answerer.ts src/answering/human-answerer.ts src/dashboard/public/js/pages/skipped.js`

## Phase 5: live applications

### Task 5.1: Confirmation, refusal, unknown outcome, and the applied check after a reload

**Files:**
- Modify: `src/portals/indeed/apply.ts`, `src/portals/indeed/apply-form.ts` (refusal detection is in 4.3; this task adds the reload check and the end-state capture), `src/portals/indeed/page-state.ts` (`isApplySuccessVisible`)

**Interfaces:**
- Produces: `export async function confirmAppliedAfterReload(page, job, options): Promise<boolean>` in `apply.ts` (loads the job page again and reads `detectJobPageState === 'already_applied'`); `export async function isApplySuccessVisible(page): Promise<boolean>` in `page-state.ts` (`TEXT.submitted` on the title, the first heading, or the path).

- [ ] **Step 1: In `applyToJob`**, a `no_outcome` or `refused` end checks the job page again with `confirmAppliedAfterReload`: applied → the outcome becomes `applied` with `submitAttempted`; the `no_outcome` capture (tag `end`) is taken before the reload. The log line `indeed: job <key> shows as applied after a reload` / `does not show as applied` matches Naukri's wording with the site changed.
- [ ] **Step 2: In the loop**, after Submit the confirmation is also accepted from `isApplySuccessVisible` (not only the step kind), so a confirmation page with an unexpected path still ends `submitted`.
- [ ] **Step 3: Typecheck.** Expected: clean.
- [ ] **Step 4: Scratch check** `check-task-5-1.mts`: a routed job page that shows the applied marker on its second load → `applyToJob` after a form that ends `timeout` gives `applied` with `submitAttempted: true`; a confirmation page titled "Your application has been submitted - Indeed" with an unknown path ends `submitted`. Every line `PASS`.
- [ ] **Step 5: Commit.** `git commit -m "feat: confirm an Indeed application after an unknown outcome" -- src/portals/indeed/apply.ts src/portals/indeed/apply-form.ts src/portals/indeed/page-state.ts`

### Task 5.2: Phases 3 to 5 in the docs

**Files:**
- Modify: `README.md` (an Indeed section: the commands, the first dry run, `INDEED_DRY_RUN=false INDEED_MAX_APPLICATIONS_PER_RUN=1` for the first live run, then 5, then 10; where captures go; the Skipped reasons), `docs/superpowers/specs/2026-11-06-indeed-facts.md` (a section "Hypotheses the first logged-in dry run must confirm", listing every `hypothesis` of `selectors.ts` and the capture that confirms each)

- [ ] **Step 1: Write both.** The README's Troubleshooting table gains rows for `no_resume`, `needs_document`, `unknown_step`, and `Indeed showed a second check`.
- [ ] **Step 2: Commit.** `git commit -m "docs: describe applying on Indeed" -- README.md docs/superpowers/specs/2026-11-06-indeed-facts.md`

## Phase 6: statuses

### Task 6.1: Site-neutral status snapshots, the store, and the stage rules

**Files:**
- Modify: `src/core/types.ts` (`StatusSnapshot` with `portal: PortalId`; `NaukriStatusSnapshot` stays as an alias), `src/storage/naukri-status-store.ts` (the class becomes `StatusStore`, `NaukriStatusStore` an alias), `src/dashboard/aggregate.ts` (`classifyStatus` gains `not selected` under rejected and an `offer` class for `/offer|hired/`; `resolveStage` ranks `offer`; `RowStatus` and `Row.status`), `src/dashboard/records.ts` (`DATA_FILES` gains `indeed-status.jsonl`; the snapshot guard accepts any `PortalId`), `src/dashboard/server.ts` (`statuses` becomes `Array<Pick<StatusStore, 'readAll'>>`), `src/dashboard/routes.ts` (`loadDataset` reads every store), `src/commands/dashboard.ts` (both stores)

**Interfaces:**
- Produces:
  ```ts
  export interface StatusSnapshot { portal: PortalId; jobId; syncedAt; title; company; location?; isOpen?; arsScore?; jobActivity?; logoUrl?; statuses: NaukriStatusEntry[]; totalApplicants?; matchScore?; matching? }
  export type NaukriStatusSnapshot = StatusSnapshot;
  export class StatusStore { constructor(path, log?) ... }  export { StatusStore as NaukriStatusStore };   // one alias for the value and the type
  export interface RowStatus { site: PortalId; text: string | null; at: string | null; history: Array<{ value: string; at: string }> }
  // Row gains status: RowStatus | null; Row.naukri keeps its fields and is null for an Indeed row
  ```

- [ ] **Step 1: Types and store.** Rename with aliases so no import breaks; the guard in `records.ts` keeps requiring `jobId`, `syncedAt`, `title`, `company`, `statuses`.
- [ ] **Step 2: Stage rules.** `REJECTED = /reject|not shortlisted|not selected|declined/i`; `OFFER = /\boffer\b|\bhired\b/i` classified before interview; `resolveStage` gives `progress = RANK.offer` for it. `Row.status` is filled from the newest snapshot whatever its site; `Row.naukri` only when `portal === 'naukri'`.
- [ ] **Step 3: Loading.** `buildDashboardDeps` makes `statuses: [new StatusStore(naukri-status.jsonl), new StatusStore(indeed-status.jsonl)]`; `loadDataset` concatenates their guarded reads. `/api/health`'s file list shows both files.
- [ ] **Step 4: Typecheck.** Expected: clean.
- [ ] **Step 5: Scratch check** `check-task-6-1.mts`: `classifyStatus` on `Application viewed` → viewed, `Not selected by employer` → rejected, `Interviewing` → interview, `Offer received` → offer, `Hired` → offer, `Application viewed by employer` → viewed; `resolveStage` with an Indeed `Offer received` → stage `offer`, reached `offer`; `buildDataset` on two synthetic Indeed records plus an `indeed-status.jsonl` snapshot gives rows with `status.site === 'indeed'`, `naukri === null`, and the stages. Every line `PASS`.
- [ ] **Step 6: Commit.** `git commit -m "feat: give dashboard rows a site-neutral status block" -- src/core/types.ts src/storage/naukri-status-store.ts src/dashboard/aggregate.ts src/dashboard/records.ts src/dashboard/server.ts src/dashboard/routes.ts src/commands/dashboard.ts`

### Task 6.2: Reading My jobs and syncing Indeed's statuses

**Files:**
- Create: `src/portals/indeed/myjobs-parse.ts`, `src/portals/indeed/status-sync.ts`
- Modify: `src/portals/indeed/indeed-portal.ts` (`syncStatuses`), `src/commands/sync.ts` (per site), `package.json` (`"sync:indeed": "tsx src/cli.ts sync --portal indeed"`), `src/commands/apply.ts` (the closing sync's wording names the site)

**Interfaces:**
- Produces:
  ```ts
  export interface MyJobsEntry { jobKey: string; title: string; company: string; status: string }
  export async function readMyJobsPage(page: Page): Promise<MyJobsEntry[]>;   // every link whose address carries jk=<key>, with the status text (TEXT.statusWords) nearest inside its card
  export interface IndeedSyncDeps { statuses: Pick<StatusStore, 'append' | 'latestByJob'>; applications: Pick<ApplicationStore, 'appliedIds'>; log: Logger; now?: () => Date }
  export async function syncIndeed(page: Page, deps: IndeedSyncDeps, options: { domain: string; checks: CheckCounter; waitForEnter }): Promise<SyncSummary>;
  // sync.ts
  export async function runSync(config: Config, log: Logger, site: PortalId, options?: RunSyncOptions): Promise<SyncSummary>;
  export function syncSummaryLines(summary: SyncSummary, siteName: string): string[];
  ```

- [ ] **Step 1: `readMyJobsPage`** in one `page.evaluate`: for each `a[href*="jk="]` (deduplicated by key) the card is the closest ancestor among `li, article, [data-testid*="job" i], [class*="card" i]` (else the link's parent's parent); `title` is the link's text; `company` the first text of the card matching none of the status words and not the title (hypothesis); `status` the first leaf text in the card matching `TEXT.statusWords`, else `Applied`. The page may load more on scroll: `syncIndeed` scrolls to the bottom and reads again until the count stops growing, at most `BEHAVIOUR.myJobsMaxPages` times.
- [ ] **Step 2: `syncIndeed`.** Opens `myJobsApplied`; `isLoginUrl` → `SessionLostError('login')`; `passCheck`. For every entry: the newest snapshot of the job; `statuses` is the old list plus `{ id: 0, value: status, at: now }` when the newest value differs (or the first entry when there is none); a snapshot `{ portal: 'indeed', jobId, syncedAt, title, company, statuses }` is appended (the store drops an unchanged one). `SyncSummary`: `applications` the entries' count, `recruiterActions` the entries whose status is not `Applied`/`Submitted`, `changed` the jobs whose newest value changed (`from`, `to`, `title`, `company`), `performance: false`. No entry at all on a page that loaded → one warning and a capture `myjobs-<time>.html` in the capture folder, since the markup is a hypothesis.
- [ ] **Step 3: `IndeedPortal.syncStatuses`** mirrors Naukri's (one session recovery, then again). `runSync(config, log, site)` launches the site's profile and calls its sync; the `sync` command passes `context.portal` and prints `syncSummaryLines(summary, siteName)` (`Indeed knows N applications; ...`, with `Profile performance` lines only for Naukri). The apply command's closing sync says `syncing what <Site> says about your applications`.
- [ ] **Step 4: Typecheck.** Expected: clean.
- [ ] **Step 5: Scratch check** `check-task-6-2.mts`: `readMyJobsPage` on a `setContent` My jobs page of three cards (statuses `Applied`, `Application viewed`, `Not selected by employer`) → three entries with their keys and statuses; `syncIndeed` with an in-memory store twice (the second time one status changed) → `changed` has one entry, the store holds two lines for that job; a page with no `jk=` links → zero entries and a capture written. Every line `PASS`.
- [ ] **Step 6: Commit.** `git commit -m "feat: sync Indeed's application statuses from My jobs" -- src/portals/indeed/myjobs-parse.ts src/portals/indeed/status-sync.ts src/portals/indeed/indeed-portal.ts src/commands/sync.ts src/commands/apply.ts package.json`

### Task 6.3: The dashboard: Site status, the timeline, and Sync per site

**Files:**
- Modify: `src/dashboard/sync-runner.ts` (a runner per site: `SyncRunner` takes `site` and names it in its messages), `src/dashboard/server.ts` (`sync: Record<PortalId, Pick<SyncRunner,'start'|'status'>>`), `src/dashboard/routes.ts` (`POST /api/sync` takes `{ site }`, refuses 409 while that site runs or syncs; `GET /api/sync/status?site=`), `src/commands/dashboard.ts` (`LOGIN_NEEDED_MESSAGE(site)` naming the site's check-login command; one runner per site), `src/dashboard/public/js/components/sync.js` (a `Sync` button with a menu: Naukri, Indeed, Both; Both runs the two in turn; the running toast and the result toast name the site), `src/dashboard/public/js/pages/applications.js` and `components/application-sections.js` / `application-detail.js` (the `Site status` column and the timeline read `row.status`; Naukri's match and applicants stay on `row.naukri`), `src/dashboard/public/js/pages/health.js` (last sync per site from each status file's newest `syncedAt`, through `/api/health`'s `sites[].lastSyncAt`), `src/dashboard/public/js/pages/pipeline.js` (cards read `row.status`)

- [ ] **Step 1: Server side.** `SyncRunner` constructor `(site: PortalId, run, options)`; `status()` adds `site`. Routes: a body `site` not in `isSiteId` → 400 `invalid site`; the site's run in progress → 409 `{ running: false, runInProgress: true }`; its sync running → 409 `{ running: true }`. Health's `sites[]` entries gain `lastSyncAt: string | null`.
- [ ] **Step 2: Front end.** The button label `Sync`, a chevron, and a small menu (`popover.js`) with one item per site from `sites()` plus `Both`; the item is disabled while that site runs. The caption shows the newest sync of any site. The detail panel's status section is titled `Site status` and lists `row.status.history` with the site chip; the Naukri extras keep their section for Naukri rows. The job facts gain one line from `RowJob.applyType` (`aggregate.ts`'s `rowJob` passes `job.applyType` through): `Applies on Indeed` for `portal`, `Applies on the company site` for `company_site`, nothing when unknown (spec 8.3: the Easily-apply mark).
- [ ] **Step 3: Typecheck.** Expected: clean.
- [ ] **Step 4: API and walk checks.** `check-task-6-3.mts` against a scratch copy with a synthetic `run-state-naukri.json` alone: `POST /api/sync {site:"naukri"}` → 409 with `runInProgress: true`; `{site:"indeed"}` → 202/200 accepted (the sync itself fails fast on the copy's missing profile, and its status carries the error, never a hang); `{site:"bogus"}` → 400; `GET /api/sync/status?site=indeed` → `site: "indeed"`. Then the Phase 2 walk script on the owner's data and on the scratch copy (with an `indeed-status.jsonl` added by `make-indeed-scratch-data.mts`). Expected: `WALK CLEAN` twice.
- [ ] **Step 5: Commit.** `git commit -m "feat: show each site's statuses and sync one site at a time from the dashboard" -- src/dashboard/sync-runner.ts src/dashboard/server.ts src/dashboard/routes.ts src/commands/dashboard.ts src/dashboard/public/js/components/sync.js src/dashboard/public/js/pages/applications.js src/dashboard/public/js/components/application-sections.js src/dashboard/public/js/components/application-detail.js src/dashboard/public/js/pages/health.js src/dashboard/public/js/pages/pipeline.js`

### Task 6.4: Phase 6 in the docs

**Files:**
- Modify: `README.md` (`npm run sync:indeed`, the Sync menu, `indeed-status.jsonl` in "Where things are", the stage mapping of Indeed's statuses), `docs/superpowers/specs/2026-11-06-indeed-facts.md` (My jobs: what is a hypothesis)

- [ ] **Step 1: Write both.**
- [ ] **Step 2: Commit.** `git commit -m "docs: describe Indeed's statuses and the sync per site" -- README.md docs/superpowers/specs/2026-11-06-indeed-facts.md`

## After the last task

A whole-branch review by a fresh reviewer, the fix pass, then a fast-forward of `main` and a push. The final message lists, for the
owner: `npm run browser:indeed` to log in to Indeed's own profile (their earlier login went into Naukri's), then
`npm run check-login:indeed`, then the first dry run (`npm run apply:indeed`, dry by default) whose captures under
`data/indeed/captures/` confirm or correct the hypotheses, and only then `INDEED_DRY_RUN=false INDEED_MAX_APPLICATIONS_PER_RUN=1`.
