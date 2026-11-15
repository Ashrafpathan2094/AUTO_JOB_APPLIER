# AI match (apply only to jobs whose description fits the resume) Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** With `AI_MATCH_JOBS=true`, every run on Naukri, Indeed, and Wellfound scores each job's description against the owner's resume text before the Apply click and applies only when the score reaches `AI_MATCH_MIN_SCORE` (default 60), recording every score for the dashboard and reusing it in later runs.

**Architecture:** A `JobMatcher` (one request to the existing provider chain, an anchored 0 to 100 rubric, a JSON reply parsed as the answers are) sits behind a `matchJob` callback handed to each portal through `PortalDeps`, the way Wellfound's `writeNote` is. Each site's apply calls it at its one pre-apply point, after its free checks and before anything is clicked or filled, and turns the verdict into an ordinary skipped outcome (`low_match:<score>` or `match_unscored: <why>`). Scores live in `data/job-matches.jsonl`, keyed by job id with a hash of the resume text; the runner skips known low scores before opening the page, and the dashboard shows the score on the Skipped page and in the detail panel.

**Tech Stack:** TypeScript on Node 22, tsx, zod (settings), the OpenAI-compatible provider chain in `src/ai/`, Playwright (rebrowser build) for the portals, the plain-JS dashboard under `src/dashboard/public/`.

**Spec:** `docs/superpowers/specs/2026-11-15-ai-jd-match-design.md`

## Global Constraints

- No test files (the owner's rule): each task is verified by `npm run typecheck`, a throwaway script in the session scratchpad (never committed) where a function's logic warrants it, and capped dry runs at the end. Nothing in this plan writes under `tests/`.
- Every live or dry check against the owner's `.env` carries `DRY_RUN=true` and a cap (`MAX_APPLICATIONS_PER_RUN`, `INDEED_MAX_APPLICATIONS_PER_RUN`, `WELLFOUND_MAX_APPLICATIONS_PER_RUN` of 2 or 3) on the command line itself; no timeout kills a run.
- Work on a branch `feat/ai-jd-match` in a worktree. A worktree shares `node_modules` with the main checkout by junction: never run `npm install` inside it. `.env`, `profile/profile.yaml`, and `profile/resume.txt` are gitignored, so the worktree has none: copy the three from the main checkout before any run or `test-match` from it (they stay uncommitted). Commands run from the worktree use its own `./data`; export `DATA_DIR=C:/Users/2094a/Downloads/JOB_AUTO_APPLIER/data` for a dry run against the saved logins.
- Commits name no AI and carry no co-author trailer.
- The owner's contact details never go to an AI service: the candidate text is `candidateFor(profile, resume)` as today; descriptions, titles, and companies pass through `redactContacts` before any request.
- Settings: `AI_MATCH_JOBS` (default `false`), `AI_MATCH_MIN_SCORE` (default `60`, a whole number 0 to 100). Both are documented in `.env.example` and the README's All settings table in the task that adds them.
- Reasons recorded: `low_match:<score>` and `match_unscored: <why>` with the three `<why>` texts of the spec, section 5. Three `match_unscored` skips in a row stop the run (spec, section 5).
- No ceiling on match requests per run beyond the page limits and the caps; check runs keep `*_MAX_PAGES=1`.
- The Links and Emails pages are not changed: a `low_match` job's description feeds them as every outcome's does today (spec, section 10; the owner's decision).
- Only a job applied to on the site itself is scored (the owner's rule): the gate sits after each site's company-site check (Naukri's and Indeed's `detectJobPageState` giving `external_apply`, Wellfound's `record.offsiteUrl`), so a company-site job is skipped as `external_apply` with no request. Tasks 6 to 8 must keep that order.
- With the flag off nothing changes: no callback is passed, no store is read, no new log line.
- Free-tier AI only, through the existing chain; the matcher passes no temperature or token override.

## Review Focus

1. A description that is markup with no text (an image-only Naukri description, an empty Indeed block) must give `match_unscored: no description was read`, never a request with an empty description and never an application. Pinned in Task 4's scratch check: `descriptionText({ html: '<p><img src="x"></p>' })` gives `''`, and `matchJob` with that description is `unscored` without a request.
2. A reply whose score is `"72"` (a string of digits) or `72.4` must be read as 72, and a score of 101, -1, or `NaN` must be an invalid reply that is asked for again. Pinned in Task 3's scratch check.
3. A score equal to `AI_MATCH_MIN_SCORE` applies; one below skips. Pinned in Task 4's scratch check with 60 and 59 against a threshold of 60.
4. A stored score made with another resume (a different `resumeHash`) must neither pre-skip the job nor spare it a request; a stored score made under another threshold must be compared with the run's own. Pinned in Task 4's scratch check.
5. An old record without `match`, and a record whose `match` is not an object, must render on the dashboard as today (no AI match shown), never as a crash or `[object Object]`. Pinned in Task 10's dashboard check.
6. Three `match_unscored` skips in a row (a moved description, a model that never gives usable JSON) must stop the run with a reason that names the last cause, while a scored job in between resets the count. Pinned in Task 5's scratch check.
7. A company-site job must never cost a request: its skip as `external_apply` comes before the gate on every site. Pinned in Task 11's dry runs (an `external_apply` skip in the log is never preceded by a `match` line for that job) and by the gate's place in Tasks 6 to 8.

---

### Task 1: Settings

**Files:**
- Modify: `src/config/env.ts` (the `Config.ai` interface, `createEnvSchema`, `parseConfig`)
- Modify: `.env.example` (the AI providers block)
- Modify: `README.md` (All settings table)

**Interfaces:**
- Produces: `Config['ai'].matchJobs: boolean` and `Config['ai'].matchMinScore: number`; a `ConfigError` whose problems hold `AI_MATCH_JOBS=true needs an AI provider in AI_PROVIDERS` when the flag is on, the command requires the AI tier, and `AI_PROVIDERS` is `none`.

- [ ] **Step 1: Add the two schema lines in `createEnvSchema`**

`AI_MATCH_JOBS: boolOr(false)` and `AI_MATCH_MIN_SCORE: z.preprocess(blankToUndefined, z.coerce.number().int().min(0).max(100).default(60))`, beside `AI_GUESS_WHEN_UNSURE`.

- [ ] **Step 2: Add the fields to `Config['ai']` and fill them in `parseConfig`**

`matchJobs: e.AI_MATCH_JOBS`, `matchMinScore: e.AI_MATCH_MIN_SCORE`, with a doc comment on each naming the line and the spec.

- [ ] **Step 3: Add the validation**

In `parseConfig`, inside `if (parsed.success)`, push the problem `AI_MATCH_JOBS=true needs an AI provider in AI_PROVIDERS` when `requireAi && parsed.data.AI_MATCH_JOBS && requestedProviderNames(env.AI_PROVIDERS).length === 0`. The dashboard, sync, browser, and check-login pass `requireAi: false` and are not held to it.

- [ ] **Step 4: Document the lines**

`.env.example`, after `AI_GUESS_WHEN_UNSURE`, a short block: what `AI_MATCH_JOBS=true` does (scores each job's description against the resume, 0 to 100, skips a job below the threshold as `low_match`, needs an AI provider, a dry run scores too so run one first), then `AI_MATCH_JOBS=false` and `AI_MATCH_MIN_SCORE=60` with one line on choosing it (60 keeps the right role with most must-haves; 70 only when every must-have is met). README All settings: two rows after `AI_GUESS_WHEN_UNSURE`, the same content in the table's voice.

- [ ] **Step 5: Verify**

Run: `npm run typecheck`
Expected: no output (exit 0).

Run from the worktree, with a scratch env: `AI_PROVIDERS=none AI_MATCH_JOBS=true npx tsx -e "import('./src/config/env').then(m => { try { m.parseConfig({ ...process.env, NAUKRI_KEYWORDS: 'x' }); console.log('no error'); } catch (e) { console.log(e.message); } })"`
Expected: a line holding `AI_MATCH_JOBS=true needs an AI provider in AI_PROVIDERS`. The same with `AI_PROVIDERS=none AI_MATCH_JOBS=false` prints `no error`. (On Windows Bash, set the variables with `export` on the line before.)

- [ ] **Step 6: Commit**

```bash
git add src/config/env.ts .env.example README.md
git commit -m "feat: AI_MATCH_JOBS and AI_MATCH_MIN_SCORE settings"
```

### Task 2: The match type and the scores file

**Files:**
- Modify: `src/core/types.ts` (add `JobMatch`; `ApplicationRecord.match?`)
- Create: `src/storage/job-match-store.ts`
- Modify: `src/dashboard/records.ts` (`DATA_FILES`)
- Modify: `README.md` (Where things are)

**Interfaces:**
- Produces, in `src/core/types.ts`:
  ```ts
  export interface JobMatch { score: number; summary: string; met?: string[]; gaps?: string[]; provider: string; model: string }
  // ApplicationRecord gains: match?: JobMatch
  ```
- Produces, in `src/storage/job-match-store.ts`:
  ```ts
  export const JOB_MATCH_FILE = 'job-matches.jsonl';
  export interface JobMatchLine extends JobMatch { applicationId: string; portal: PortalId; jobId: string; resumeHash: string; runId: string; at: string }
  export class JobMatchStore {
    constructor(path: string, log: Logger);
    readAll(): Promise<JobMatchLine[]>;            // lines that do not parse or do not fit are left out with a warning, as CompanySiteStore does
    latestById(): Promise<Map<string, JobMatchLine>>; // the newest line per applicationId (the last in the file)
    append(line: JobMatchLine): Promise<void>;
  }
  ```

- [ ] **Step 1: Add `JobMatch` and `ApplicationRecord.match` to `src/core/types.ts`**

Doc comments: the score is a whole number 0 to 100; `summary` one line of at most 300 characters; `met` and `gaps` at most 5 items of at most 120 characters each; every text with contact details replaced. The record's field: "how the resume fits the job, when the run scored it (AI_MATCH_JOBS); earlier records lack it".

- [ ] **Step 2: Write `src/storage/job-match-store.ts`**

Model it on `src/storage/company-site-store.ts`: an `isLine` guard (strings where strings are expected, `score` a finite number, `met`/`gaps` absent or arrays of strings), `readAll` through `readJsonl` with a warning per bad line that names only the line number, `latestById` built from `readAll` in file order, `append` through `appendJsonl`.

- [ ] **Step 3: List the file for the Health page**

In `src/dashboard/records.ts`, add `JOB_MATCH_FILE` to `DATA_FILES` after `'jd-texts.jsonl'`. README, Where things are, under `data/`: `job-matches.jsonl`: the AI's score of your resume against each job it scored (`AI_MATCH_JOBS`), reused by later runs until your resume text changes.

- [ ] **Step 4: Verify**

Run: `npm run typecheck`
Expected: exit 0.

- [ ] **Step 5: Commit**

```bash
git add src/core/types.ts src/storage/job-match-store.ts src/dashboard/records.ts README.md
git commit -m "feat: the job match type and data/job-matches.jsonl"
```

### Task 3: The matcher

**Files:**
- Create: `src/matching/job-matcher.ts`

**Interfaces:**
- Consumes: `ChainLike` (`src/answering/ai-answerer.ts`), `ProviderSnapshot` (`src/ai/provider-chain.ts`), `AllProvidersExhausted` (`src/ai/types.ts`), `CandidateProfile` (`src/ai/prompt.ts`), `extractJson` (`src/ai/parse-answer.ts`), `redactContacts` (`src/core/contacts.ts`), `JobMatch` (Task 2).
- Produces:
  ```ts
  export const MAX_DESCRIPTION_CHARS = 6000;
  export const MAX_SUMMARY_CHARS = 300;
  export const MAX_LIST_ITEMS = 5;
  export const MAX_ITEM_CHARS = 120;
  /** How long the matcher waits for the soonest provider cooldown before giving the job up as unscored. */
  export const MAX_COOLDOWN_WAIT_MS = 90_000;
  export interface MatchRequest { job: JobRef; description: string; minYears?: number; runId: string }
  export type MatchVerdict = { kind: 'apply'; match: JobMatch } | { kind: 'skip'; match: JobMatch } | { kind: 'unscored'; reason: string };
  export type MatchJob = (request: MatchRequest) => Promise<MatchVerdict>;
  export interface MatchChain extends ChainLike { snapshot(): ProviderSnapshot[] }
  export type ParsedMatch = { ok: true; score: number; summary: string; met: string[]; gaps: string[] } | { ok: false; problem: string };
  export function matchMessages(candidate: CandidateProfile, request: Pick<MatchRequest, 'job' | 'description' | 'minYears'>): ChatMessage[];
  export function parseMatchReply(raw: string): ParsedMatch;
  export function soonestCooldownMs(snapshot: ProviderSnapshot[], now: Date): number | undefined; // ms until the soonest cooldownUntil of a provider not disabled; undefined when none is cooling
  export type ScoreOutcome = { kind: 'scored'; match: JobMatch } | { kind: 'invalid'; provider: string } | { kind: 'unavailable'; reason: string };
  export class JobMatcher {
    constructor(chain: MatchChain, candidate: CandidateProfile, options?: { log?: Logger; sleep?: (ms: number) => Promise<void>; now?: () => Date; shouldStop?: () => boolean });
    score(request: Pick<MatchRequest, 'job' | 'description' | 'minYears'>): Promise<ScoreOutcome>;
  }
  ```

- [ ] **Step 1: Write the prompt**

`MATCH_SYSTEM_PROMPT` as the spec's section 3 words it (the role, what to judge and ignore, never invent, the five rubric bands with their numbers, a stated minimum of years not reached is a missing must-have, reply with one JSON object `{"score", "met", "gaps", "summary"}` and nothing else). `matchMessages` builds the user message like `noteMessages` in `src/answering/note-writer.ts`: the candidate label and text; `Job: <title> at <company>` through `redactContacts`; one line each, only when the job has it, for `Experience asked:` (`experienceText ?? experience`), `Minimum years:` (`minYears`), `Key skills:` (preferred then other, joined by commas), `Role:`, `Industry:`, `Functional area:`; then `Job description:` and the description through `redactContacts`, cut to `MAX_DESCRIPTION_CHARS`, or `(none given)` when empty.

- [ ] **Step 2: Write `parseMatchReply`**

`extractJson`; not an object is `reply is not a JSON object`. `score`: a number, or a string of digits, coerced with `Number`; not finite, below 0, or above 100 is `score must be a number from 0 to 100`; rounded with `Math.round`. `summary`: a non-empty string, else `summary must be a non-empty string`; squashed to one line, through `redactContacts`, cut to `MAX_SUMMARY_CHARS`. `met` and `gaps`: when absent or not arrays, `[]`; the string items, each squashed, redacted, cut to `MAX_ITEM_CHARS`, the first `MAX_LIST_ITEMS` kept.

- [ ] **Step 3: Write `soonestCooldownMs` and `JobMatcher.score`**

`score`: one `chain.complete(messages)`; on an invalid reply, one `chain.completeWith(provider, [...messages, assistant reply, user "That reply was invalid: <problem>. Reply again with only the JSON object in the required shape."])` as `AiAnswerer` corrects; a second invalid reply, or the correction throwing, is `{ kind: 'invalid', provider }`. On `AllProvidersExhausted` from the first call: `soonestCooldownMs(chain.snapshot(), now())`; when it is defined and at most `MAX_COOLDOWN_WAIT_MS`, log at info that every provider is cooling down and the matcher waits that many seconds, wait it out in slices of at most 1,000 ms through `sleep`, ending early when `shouldStop?.()` is true, then one more `chain.complete`; a second `AllProvidersExhausted`, an early end, or no cooldown in reach is `{ kind: 'unavailable', reason: err.message }`. Any other error is thrown. Debug lines as `NoteWriter` writes them (the provider, a shortened raw reply); the candidate text is never logged.

- [ ] **Step 4: Verify with a scratch script**

Write `<scratchpad>/check-matcher.ts` that builds a `JobMatcher` over a fake chain and prints each outcome, and run it with `npx tsx <path>`. Pin:
- `parseMatchReply('{"score":"72","summary":"Fits.","met":["React"],"gaps":[]}')` gives `ok` with score 72; `72.4` gives 72; `101`, `-1`, and `"abc"` give `ok: false` with `score must be a number from 0 to 100`; a summary of 400 characters comes back at 300; six `gaps` come back as five.
- A chain whose first reply is `not json` and whose correction reply is valid gives `scored` with the correction's provider.
- A chain that throws `AllProvidersExhausted` with a snapshot whose only provider has `cooldownUntil` 10 seconds ahead gives `scored` on the retry after a sleep call of about 10,000 ms in slices; with `cooldownUntil` 5 minutes ahead gives `unavailable` without sleeping; with `shouldStop` returning true gives `unavailable` after the first slice.
- The user message holds `[email]` and not the address when the description holds `hr@acme.in`.
Expected: every line printed as pinned.

Run: `npm run typecheck`
Expected: exit 0.

- [ ] **Step 5: Commit**

```bash
git add src/matching/job-matcher.ts
git commit -m "feat: the job matcher: one request scoring the resume against a description"
```

### Task 4: The gate: verdicts, stored scores, and the stop

**Files:**
- Create: `src/matching/run-matching.ts`
- Create: `src/portals/match-gate.ts`
- Modify: `src/portals/portal.ts` (`ApplyOutcome.match?`, the two reasons)
- Modify: `src/portals/create-portal.ts` (`PortalDeps.matchJob?`)

**Interfaces:**
- Consumes: Task 3's `JobMatcher`, `MatchJob`, `MatchVerdict`, `MatchRequest`; Task 2's `JobMatchStore`, `JobMatchLine`, `JobMatch`.
- Produces, in `src/portals/portal.ts`: `export const LOW_MATCH_REASON = 'low_match'; export const MATCH_UNSCORED_REASON = 'match_unscored';` and `ApplyOutcome.match?: JobMatch` ("how the resume fits the job, when the gate scored it; the runner records it").
- Produces, in `src/portals/match-gate.ts`:
  ```ts
  export function lowMatchReason(score: number): string;                // `low_match:<score>`
  export function unscoredReason(why: string): string;                  // `match_unscored: <why>`
  /** The skipped outcome a verdict calls for (nothing clicked or filled), or undefined when the application goes on. */
  export function skipForMatch(verdict: MatchVerdict, job: JobRef, qa?: QaPair[]): ApplyOutcome | undefined;
  ```
- Produces, in `src/matching/run-matching.ts`:
  ```ts
  export interface RunMatching {
    matchJob: MatchJob;
    /** A stored, fresh score below the threshold, for the runner to skip the job before its page is opened; else undefined. */
    knownLowMatch: (job: Pick<JobRef, 'portal' | 'id'>) => JobMatch | undefined;
    /** Why the run stops: set once no AI provider could score a job. */
    stopReason: () => string | undefined;
  }
  export function runMatching(deps: {
    matcher: () => JobMatcher | undefined;   // undefined until the chain is built, as runNotes takes its writer
    store: Pick<JobMatchStore, 'append'>;
    known: Map<string, JobMatchLine>;         // latestById() at the run's start; new scores are added to it
    minScore: number;
    resumeHash: string;
    log: Logger;
    now?: () => Date;
  }): RunMatching;
  ```
- Produces, in `src/portals/create-portal.ts`: `PortalDeps.matchJob?: MatchJob` ("scores a job before its Apply click (AI_MATCH_JOBS); left out, no job is scored").

- [ ] **Step 1: The reasons and the outcome field in `portal.ts`, the dep in `create-portal.ts`**

- [ ] **Step 2: Write `src/portals/match-gate.ts`**

`skipForMatch`: `apply` gives undefined; `skip` gives `{ status: 'skipped', reason: lowMatchReason(match.score), qa: qa ?? [], job, match }`; `unscored` gives `{ status: 'skipped', reason: unscoredReason(reason), qa: qa ?? [], job }`.

- [ ] **Step 3: Write `runMatching`**

`matchJob(request)`: the key is `${job.portal}:${job.id}`. A `known` line with the run's `resumeHash` gives the verdict at once (`apply` when `score >= minScore`, else `skip`), with one info line `match <score> of 100 for <title> at <company> from an earlier run`. Else an empty `description.trim()` is `{ kind: 'unscored', reason: 'no description was read' }`. Else `matcher()`; undefined (no provider set up) sets the stop reason and is `unscored` with `no AI provider could score it`. Else `score(...)`: `scored` appends the line (`applicationId`, `portal`, `jobId`, the match's fields, `resumeHash`, `runId`, `at: now().toISOString()`), puts it in `known`, logs `match <score> of 100 for <title> at <company> (<provider>): <summary>` at info, and gives the verdict by the threshold; `invalid` is `unscored` with `no usable score from <provider>`; `unavailable` sets the stop reason and is `unscored` with `no AI provider could score it`. The stop reason text: `no AI provider can score jobs (<the chain's reasons, one clean line as runNotes cleans them>), so the jobs are left for a later run`. `knownLowMatch`: the `known` line with the run's hash whose `score < minScore`, as a `JobMatch`, else undefined. Titles and companies in log lines pass through `redactContacts`.

- [ ] **Step 4: Verify with a scratch script**

`<scratchpad>/check-run-matching.ts` with a fake matcher (a scripted `score`) and an in-memory store. Pin:
- Threshold 60: a scored 60 is `apply`, 59 is `skip` with reason text `low_match:59`, and the store received one line each.
- A `known` line with the run's hash and score 42 under threshold 60: `knownLowMatch` returns it; `matchJob` returns `skip` without calling the matcher; with `minScore` 40 the same line gives `apply` and `knownLowMatch` undefined.
- A `known` line with another hash: `knownLowMatch` undefined, and `matchJob` calls the matcher.
- `description: ''`, and `description: descriptionText({ html: '<p><img src="x"></p>' })` (the portals' own conversion of an image-only description): `unscored` with `no description was read`, the matcher not called.
- A matcher giving `unavailable`: `unscored`, and `stopReason()` holds `no AI provider can score jobs`; before that it was undefined.
- `skipForMatch` on each verdict kind gives the outcomes of Step 2.
Expected: every line printed as pinned.

Run: `npm run typecheck`
Expected: exit 0.

- [ ] **Step 5: Commit**

```bash
git add src/matching/run-matching.ts src/portals/match-gate.ts src/portals/portal.ts src/portals/create-portal.ts
git commit -m "feat: the match gate: verdicts from stored or fresh scores, and the stop when none can be made"
```

### Task 5: The runner's pre-check and the apply command's wiring

**Files:**
- Modify: `src/runner/run.ts` (`RunDeps`, the job loop around the `excluded` check and the record)
- Modify: `src/commands/apply.ts` (`run`)

**Interfaces:**
- Consumes: Task 4's `runMatching`, `RunMatching`, `lowMatchReason`; Task 3's `JobMatcher`; Task 2's `JobMatchStore`, `JOB_MATCH_FILE`.
- Produces: `RunDeps.knownLowMatch?: (job: Pick<JobRef, 'portal' | 'id'>) => JobMatch | undefined`; records whose `match` is the outcome's match or the pre-skip's.

- [ ] **Step 1: The runner**

In the loop, after `excluded` is computed: `const lowMatch = excluded === undefined ? deps.knownLowMatch?.(job) : undefined;` and the skip reason `excluded ?? (lowMatch && lowMatchReason(lowMatch.score))`; everything that reads `excluded` today (the skipped outcome, the pause after the job) reads this combined reason. The record gets `match: outcome.match ?? lowMatch` (left out when both are undefined, as the other optional fields are). A pre-skip loads no page and waits no pause, as an excluded job.

The unscored stop: `const UNSCORED_IN_A_ROW_TO_STOP = 3;` beside `REFUSALS_IN_A_ROW_TO_STOP`, and a counter `unscoredInARow` beside `refusedInARow`. After the record is written: a skipped outcome whose `reasonKey(outcome.reason) === MATCH_UNSCORED_REASON` adds one; an outcome carrying `match`, or a skipped `low_match` from the portal, sets it to 0; anything else (a pre-skip from a stored score included) leaves it. At `UNSCORED_IN_A_ROW_TO_STOP`, `summary.stoppedBecause` is `` `${count} jobs in a row could not be scored (last: ${detail}): the site's description may have moved, or the AI gives no usable reply` `` where `detail` is the text after the reason's colon (`describeFailure`-clean, as the consecutive-failures stop cuts its reason), logged at error, and the loop breaks. It is checked after the refusal and failure checks and before `outcome.stopRequested`, and it touches neither `consecutiveFailures` nor `refusedInARow`.

- [ ] **Step 2: The apply command**

In `run`: `const candidate = candidateFor(profile, resume)` once (reused for the answer tiers and the note writer; `candidateFor` moves to `src/ai/prompt.ts` in Task 9, so define it there now as `export function candidateFor(profile: Profile, resume?: ResumeText): CandidateProfile` and import it); `resumeHash` as the first 12 hex characters of `createHash('sha256').update(candidate.text).digest('hex')` (`node:crypto`). Declare `let interrupted = false` before `createPortal` and leave the `process.once('SIGINT', ...)` registration where it is. When `config.ai.matchJobs`: a `JobMatchStore` on `join(dataDir, JOB_MATCH_FILE)`, `known = await store.latestById()`, `let matcher: JobMatcher | undefined`, `const matching = runMatching({ matcher: () => matcher, store, known, minScore: config.ai.matchMinScore, resumeHash, log })`, `matchJob: matching.matchJob` in `createPortal`'s deps, and after the chain is built `matcher = new JobMatcher(chain, candidate, { log, shouldStop: () => interrupted })`. `runApply` gets `knownLowMatch: matching?.knownLowMatch` and `stopReason: () => notes.stopReason() ?? matching?.stopReason()`. One info line at the start when the flag is on: `AI match is on: a job scoring below <minScore> of 100 is skipped as low_match (AI_MATCH_MIN_SCORE); <known.size> score(s) from earlier runs are reused`. With the flag off: no line, no store, no callback.

- [ ] **Step 3: Verify**

Run: `npm run typecheck`
Expected: exit 0.

Write `<scratchpad>/check-runner-unscored.ts`: `runApply` with a fake portal (`search` yields six jobs with distinct ids, `apply` returns `{ status: 'skipped', reason: unscoredReason('no description was read'), qa: [] }` for the first three), in-memory stores (`append` pushes to arrays; the count and id readers return empty maps and sets), a scratch `runStatePath`, `sleep: async () => {}`, a config from `parseConfig` over a scratch env with `DRY_RUN=true`, and `knownLowMatch` returning a match of score 30 for the sixth job. Run with `npx tsx <path>` and print the summary and the records. Pin:
- The summary's `stoppedBecause` starts with `3 jobs in a row could not be scored (last: no description was read)`, `skipped` is 3, and no fourth job was applied to.
- A second run of the script where the second job's outcome carries `match: { score: 70, ... }` with reason `dry_run`: no stop, six records, the sixth skipped as `low_match:30` with `match.score` 30 and no `apply` call for it.
Expected: both as pinned. No portal calls the gate yet, so the site checks wait for Task 11.

- [ ] **Step 4: Commit**

```bash
git add src/runner/run.ts src/commands/apply.ts src/ai/prompt.ts
git commit -m "feat: runs skip known low-match jobs before their page, stop after three unscored, and wire the matcher into apply"
```

### Task 6: Naukri's gate

**Files:**
- Modify: `src/portals/naukri/apply.ts` (`ApplyOptions`, `applyToJob`, `applyOnPage`)
- Modify: `src/portals/naukri/naukri-portal.ts` (`NaukriPortalDeps`, `apply`)

**Interfaces:**
- Consumes: `MatchJob` (Task 3), `skipForMatch` (Task 4), `descriptionText` (`src/core/jd-contacts.ts`).
- Produces: `ApplyOptions.matchJob?: MatchJob`; `NaukriPortalDeps.matchJob?: MatchJob` (passed from `PortalDeps`); every outcome of a scored job carries `match`.

- [ ] **Step 1: The option and the dep**

`ApplyOptions.matchJob?: MatchJob`; `NaukriPortalDeps.matchJob?: MatchJob`, set in `apply`'s `options` from `this.deps.matchJob`.

- [ ] **Step 2: The gate in `applyOnPage`**

The `read` object gains `match?: JobMatch`. After `if (state !== 'can_apply') return ...` and before the dry-run check: when `options.matchJob` is set, `const verdict = await options.matchJob({ job: detailed, description: read.description === undefined ? '' : descriptionText({ html: read.description }), runId: options.runId })`; `const skip = skipForMatch(verdict, detailed)`; `if (skip) return skip`; `if (verdict.kind === 'apply') read.match = verdict.match`. In `applyToJob`, spread `match: read.match` onto the outcome when defined, as `description` is.

- [ ] **Step 3: Verify**

Run: `npm run typecheck`
Expected: exit 0. The dry run comes in Task 11.

- [ ] **Step 4: Commit**

```bash
git add src/portals/naukri/apply.ts src/portals/naukri/naukri-portal.ts
git commit -m "feat: Naukri scores the job before its Apply click when AI_MATCH_JOBS is on"
```

### Task 7: Indeed's gate

**Files:**
- Modify: `src/portals/indeed/apply.ts` (`ApplyOptions`, `applyToJob`, `applyOnPage`)
- Modify: `src/portals/indeed/indeed-portal.ts` (`IndeedPortalDeps`, `apply`)

**Interfaces:**
- Consumes and produces as Task 6, for Indeed.

- [ ] **Step 1: The option and the dep**, as Task 6.

- [ ] **Step 2: The gate in `applyOnPage`**

After `read.description = await readDescriptionHtml(page)` and `if (state !== 'can_apply') return ...`, before `await options.pace?.()` and the Apply now click: the same four lines as Naukri's, with `job` (Indeed has no enriched job) and `descriptionText({ html: read.description })`. `applyToJob` spreads `match: read.match` as Naukri's does.

- [ ] **Step 3: Verify**

Run: `npm run typecheck`
Expected: exit 0.

- [ ] **Step 4: Commit**

```bash
git add src/portals/indeed/apply.ts src/portals/indeed/indeed-portal.ts
git commit -m "feat: Indeed scores the job before Apply now when AI_MATCH_JOBS is on"
```

### Task 8: Wellfound's gate

**Files:**
- Modify: `src/portals/wellfound/apply.ts` (`WellfoundApplyOptions`, `applyToWellfoundJob`, `applyInPopup`)
- Modify: `src/portals/wellfound/wellfound-portal.ts` (`WellfoundPortalDeps`, `apply`)

**Interfaces:**
- Consumes and produces as Task 6, for Wellfound.

- [ ] **Step 1: The option and the dep**, as Task 6.

- [ ] **Step 2: The gate in `applyInPopup`**

After the no-form check (`if (!popup.hasSubmit && popup.fields.length === 0) ...`) and after `const description = ...` is computed, before the fill loop: when `options.matchJob` is set, `const verdict = await options.matchJob({ job, description, minYears: record.yearsExperienceMin, runId: options.runId })`; `const skip = skipForMatch(verdict, job, qa)`; `if (skip) return leave(skip)` (the popup closed, nothing filled); `if (verdict.kind === 'apply') read.match = verdict.match`. `read` gains `match?: JobMatch`, and `applyToWellfoundJob` spreads it onto the outcome when defined.

- [ ] **Step 3: Verify**

Run: `npm run typecheck`
Expected: exit 0.

- [ ] **Step 4: Commit**

```bash
git add src/portals/wellfound/apply.ts src/portals/wellfound/wellfound-portal.ts
git commit -m "feat: Wellfound scores the job in its popup before filling the form when AI_MATCH_JOBS is on"
```

### Task 9: `npm run test-match`

**Files:**
- Create: `src/commands/test-match.ts`
- Modify: `src/cli.ts` (`CommandContext`, `COMMANDS`, `parseArguments`, `usage`)
- Modify: `package.json` (scripts)
- Modify: `README.md` (Commands table)

**Interfaces:**
- Consumes: Task 3's `JobMatcher`; the chain setup of `src/commands/test-ai.ts`; `candidateFor` from `src/ai/prompt.ts` (Task 5 put it there); `loadProfile` and `loadResumeText` as `apply.ts` uses them.
- Produces: `CommandContext.file?: string` (the first argument without a leading `--`, accepted only for commands in `COMMANDS_WITH_FILE = new Set(['test-match'])`; any other command still refuses it with today's message); `npm run test-match -- <file>`; `export async function runTestMatch(deps: { matcher: JobMatcher; minScore: number; title: string; company: string; description: string; out: (line: string) => void }): Promise<number>`.

- [ ] **Step 1: The CLI**

`parseArguments(args, { takesFile })` (or read the command name first): a positional argument goes to `file` when the command takes one; a second positional is `Only one file can be given.`; usage mentions `test-match <file>`.

- [ ] **Step 2: The command**

`run(context)`: `loadConfig({ requireKeywords: false })`; no `context.file` prints `Give the path of a text file: its first line is the job title (with " at <company>" after it when there is one), the rest the description.` and returns 2; an unreadable file prints why and returns 1; no providers prints `NO_PROVIDERS_LINE` from `test-ai` and returns 1. The first line splits on its last ` at ` into title and company (no ` at `: company `(not given)`); the rest is the description. The chain is built as `test-ai` builds it; `runTestMatch` scores once and prints `Provider: <provider> (<model>)`, `Score: <score> of 100`, `Summary: <summary>`, `Met: ...` and `Gaps: ...` (one line each, `-` when empty), and `Verdict: apply (at or above AI_MATCH_MIN_SCORE=<n>)` or `skip (below AI_MATCH_MIN_SCORE=<n>)`; on `invalid` or `unavailable` it prints the reason and returns 1. Every printed reply text passes through `stripTerminalControls`. Nothing is stored.

- [ ] **Step 3: The script and the README row**

`"test-match": "tsx src/cli.ts test-match"` in `package.json`. README Commands: `npm run test-match -- path/to/job.txt`: scores your resume text against a job description in a text file, without a browser, and says whether a run would apply at the current `AI_MATCH_MIN_SCORE`; the first line of the file is the title, with ` at <company>` after it when you have one.

- [ ] **Step 4: Verify**

Run: `npm run typecheck`
Expected: exit 0.

Write `<scratchpad>/jd-fit.txt` (a frontend role matching the owner's stack, invented, no real names) and `<scratchpad>/jd-miss.txt` (a Java backend lead role asking 8 years), then run `npm run test-match -- <path>` on each from the main checkout (the owner's keys).
Expected: a score and a verdict for each, the first clearly above the second; `npm run test-match` with no file prints the usage line and exits 2; `npm run apply -- somefile` still prints `Unknown argument "somefile"`.

- [ ] **Step 5: Commit**

```bash
git add src/commands/test-match.ts src/cli.ts package.json README.md
git commit -m "feat: npm run test-match scores the resume against a description in a file"
```

### Task 10: The dashboard

**Files:**
- Modify: `src/dashboard/aggregate.ts` (`Row`, `buildDataset`, `SkippedJob`, `skippedPostingOf`, `Detail`, `buildDetail`)
- Modify: `src/dashboard/public/js/pages/skipped.js` (`REASONS`, `reasonText`)
- Modify: `src/dashboard/public/js/components/application-sections.js` (`overviewSection`)
- Modify: `src/dashboard/public/js/components/chip.js` (`matchBar`)
- Modify: `README.md` (Application details, Skipped reasons table)

**Interfaces:**
- Produces, in `aggregate.ts`: `Row.match: { score: number; summary: string } | null`; `SkippedJob.match: { score: number; summary: string } | null` (the row's newest posting's, through `openingRow`'s spread); `Detail.match: { score: number; summary: string; met: string[]; gaps: string[]; provider: string | null; model: string | null } | null`.

- [ ] **Step 1: The rows**

A `rowMatch(record)` reader beside `rowBlockedBy`: `record.match` must be an object with a finite `score` (clamped 0 to 100, rounded) and a non-empty `summary`, else null; texts through `redactContacts`. `Row.match` in `buildDataset` (null for a row the tool did not make); `SkippedJob.match: entry.row.match` in `skippedPostingOf`; `Detail.match` in `buildDetail` with `met` and `gaps` through `stringList(..., 5)` and `redactContacts`, `provider`/`model` through `textOrNull`.

- [ ] **Step 2: The Skipped page**

`REASONS.low_match = { label: 'Low AI match', text: (detail, site, row) => 'The AI scored your resume against the job description at ' + detail + ' of 100, below AI_MATCH_MIN_SCORE.' + (row.match ? ' ' + row.match.summary : '') }` and `REASONS.match_unscored = { label: 'Not scored by the AI', text: (detail) => 'The AI could not score this job (' + detail + '), so nothing was sent. A later run tries it again.' }`; `reasonText(row)` passes `row` as the third argument.

- [ ] **Step 3: The detail panel**

`matchBar(score, title = 'Naukri match score')` and the title used in its tooltip. In `overviewSection`, after "Where the profile matches": when `detail.match` is set, `section('AI match', ...)` with `matchBar(detail.match.score, 'The AI\u2019s score of your resume against this job')`, the summary as a `hint` paragraph, then chips: each `met` item with `tone: 'ok'` and `iconName: 'check'`, each `gaps` item with `iconName: 'close'`, and a muted line `via <provider> · <model>` when known.

- [ ] **Step 4: The README**

Application details, Overview bullet: "a job the run scored (`AI_MATCH_JOBS`) also shows the AI's match: the score out of 100, its one-line reason, and what the resume meets and misses". Skipped table: `Low AI match`: the AI scored your resume against the job description below `AI_MATCH_MIN_SCORE`; the tooltip holds the score and the reason, and the detail panel the full match; `Not scored by the AI`: no description was read, the AI gave no usable score, or no provider could score it; nothing was sent, and a later run tries again.

- [ ] **Step 5: Verify**

Run: `npm run typecheck`
Expected: exit 0.

Make `<scratchpad>/dash-data/applications.jsonl` with three synthetic records (no real names): a skipped `low_match:42` with a `match` object, a skipped `match_unscored: no description was read` without one, and an applied record whose `match` is the string `"bad"`. Start `DATA_DIR=<that folder> DASHBOARD_PORT=3123 npm run dashboard` in the background, then `curl -s http://127.0.0.1:3123/api/skipped?state=pending` and `curl -s http://127.0.0.1:3123/api/applications/<the applied id>`.
Expected: the skipped list has the two rows, the first with `reasonKey: "low_match"`, `reasonDetail: "42"`, and `match.score` 42, the second with `match: null`; the detail of the applied record has `match: null` and status 200. Stop the dashboard.

- [ ] **Step 6: Commit**

```bash
git add src/dashboard/aggregate.ts src/dashboard/public/js/pages/skipped.js src/dashboard/public/js/components/application-sections.js src/dashboard/public/js/components/chip.js README.md
git commit -m "feat: the AI match on the Skipped page and in the detail panel"
```

### Task 11: The README's narrative, and the dry runs

**Files:**
- Modify: `README.md` (AI answers: a new part "AI match"; During a run: one bullet)

- [ ] **Step 1: The README**

Under AI answers, a part headed in the section's style: what `AI_MATCH_JOBS=true` does and at which point on each site (after the page's own checks, before the Apply click; on Wellfound before the form is filled); the rubric in five lines; the default 60 and when to choose 70; that a dry run scores and records, so the way to pick a threshold is a dry run with the flag on and a read of the scores in the log and on the Skipped page; what is sent (the resume text as always, the title, company, and description with contact details replaced) and the cost (one request per job that reaches the apply step, none for excluded, capped, or company-site jobs); that a score is kept in `data/job-matches.jsonl` and reused until the resume text changes; `npm run test-match`. Under During a run, one bullet: with the flag on, a job below the threshold is skipped as `low_match` with its score, a job that cannot be scored as `match_unscored` and left for a later run, three unscored jobs in a row stop the run (the site's description may have moved, or the model gives no usable reply), and when no AI provider can score at all the run waits out a short cooldown and otherwise stops, as it does when no provider can write Wellfound's notes; a low-match job's description still feeds the Links and Emails pages, as every job's does.

- [ ] **Step 2: Dry runs, one per site, from the worktree against the saved logins**

With `export DATA_DIR=C:/Users/2094a/Downloads/JOB_AUTO_APPLIER/data` and the owner's `.env` keys (one page each, so the requests stay few):
- `DRY_RUN=true AI_MATCH_JOBS=true MAX_APPLICATIONS_PER_RUN=2 NAUKRI_MAX_PAGES=1 npm run apply`
- `DRY_RUN=true AI_MATCH_JOBS=true INDEED_MAX_APPLICATIONS_PER_RUN=2 INDEED_MAX_PAGES=1 npm run apply:indeed`
- `DRY_RUN=true AI_MATCH_JOBS=true WELLFOUND_MAX_APPLICATIONS_PER_RUN=2 WELLFOUND_MAX_PAGES=1 npm run apply:wellfound`
Expected, in each log: the start line `AI match is on: a job scoring below 60 of 100 ...`; one `match <n> of 100 for ...` line per job reached; a job below 60 ends `skipped: ... (low_match:<n>)` with no Apply click (Naukri), no form opened (Indeed), or the popup closed unfilled (Wellfound); a job at or above 60 ends in the site's usual `dry_run` skip; `data/job-matches.jsonl` gains one line per scored job; a second dry run of the same site logs `from an earlier run` for those jobs and makes no new request for them. Then `DRY_RUN=true MAX_APPLICATIONS_PER_RUN=1 npm run apply` with the flag off: no match line at all.

- [ ] **Step 3: Commit**

```bash
git add README.md
git commit -m "docs: AI match in the README: what is scored, the rubric, choosing the threshold, and the dry run"
```

### Task 12: Review and merge

- [ ] **Step 1: Review the branch**

Run the repo's review (`/code-review` on the branch's diff against `main`), fix what it finds, and re-run the typecheck and the Task 4 scratch script after any change to the matcher or the gate.

- [ ] **Step 2: Diff the settings against the example**

Every key the schema in `src/config/env.ts` reads must be a line of `.env.example`, and every line of the example a key of the schema (the two new ones included).

- [ ] **Step 3: Merge**

From the main checkout: `git merge --no-ff feat/ai-jd-match -m "Merge branch 'feat/ai-jd-match': apply only to jobs whose description fits the resume, scored by the AI (AI_MATCH_JOBS)"`, then `git push`. Never force-push main. Remove the worktree afterwards.
