# Naukri Portal and Runner Implementation Plan (plan 2 of 3)

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Make the bot work end to end on Naukri: a discovery spike that captures real page fixtures, a portal that searches and applies, a runner that enforces caps and logs every attempt, and the `apply` and `check-login` commands.

**Architecture:** `portals/portal.ts` is the contract the runner programs against. `portals/naukri/*` implements it with Playwright: `selectors.ts` holds every DOM hypothesis in one place, `session.ts` owns the persistent browser profile and login, `search.ts` captures Naukri's search API response (DOM cards as fallback), `page-state.ts` reads job-page markers, `questionnaire.ts` drives the chatbot drawer, `apply.ts` runs one application, `naukri-portal.ts` wires them. `runner/run.ts` loops jobs, writes records, and never lets one job kill the run. Fixture HTML captured during the spike makes the DOM logic testable offline.

**Tech Stack:** Node.js 22+, TypeScript, Playwright (persistent Chromium context), Vitest. Everything from plan 1.

**Spec:** `docs/superpowers/specs/2026-10-25-naukri-auto-applier-design.md`

**Prerequisite:** plan 1 (`2026-10-25-01-foundation-and-ai-answering.md`) complete: every module it names exists and `npm test` passes.

## Global Constraints

- Same as plan 1: Node 22+, ESM, strict TypeScript, no AI SDKs, secrets only via env, `.env`/`data/`/`profile/` gitignored, conventional commits, `npm test` and `npm run typecheck` green before every commit.
- Every CSS selector and text matcher for Naukri lives in `src/portals/naukri/selectors.ts`. No other file contains a Naukri selector string.
- Every selector in `selectors.ts` is a hypothesis until Task 4's spike confirms it. Tasks 5 to 9 are written against the names in `selectors.ts`, not the values, so updating a value never changes code.
- Fixture HTML under `tests/fixtures/naukri/` must have `<script>` tags removed and must not contain the user's name, email, or phone. Grep before committing.
- Headed browser by default (`HEADLESS=false`). The first real run uses `DRY_RUN=true`, then `MAX_APPLICATIONS_PER_RUN=1`.
- The dependency direction from the spec holds: `portals` imports only `core`; `runner` imports `portals`, `storage`, `config`, `core`; `commands` may import anything.

## File Structure

| File | Responsibility |
| --- | --- |
| `src/portals/portal.ts` | `Portal`, `ApplyOutcome`, `QaPair`, `ApplyRunContext` contract |
| `src/runner/delays.ts` | Random human-like delay and sleep |
| `src/runner/pause.ts` | Terminal prompt and wait-for-Enter helpers over readline |
| `src/runner/run.ts` | The orchestration loop, run id, exclusions, record writing |
| `src/answering/cache-answerer.ts` (modify) | Add `remember()` so answers given during a run are reused in the same run |
| `scripts/naukri-spike.ts` | Interactive fixture capture tool used once in Task 4 |
| `src/portals/naukri/selectors.ts` | URLs, selectors, text matchers, behaviour flags |
| `src/portals/naukri/session.ts` | Launch persistent context, detect login, ensure login |
| `src/portals/naukri/page-state.ts` | Job page state, success marker, captcha, login redirect |
| `src/portals/naukri/search.ts` | Search URL, API response parsing, DOM fallback, pagination generator |
| `src/portals/naukri/questionnaire.ts` | Read the current drawer question, fill, submit, loop |
| `src/portals/naukri/apply.ts` | One job: open, detect, click, questionnaire, outcome, screenshot |
| `src/portals/naukri/naukri-portal.ts` | `NaukriPortal implements Portal` |
| `src/commands/apply.ts`, `src/commands/check-login.ts` | CLI commands |
| `tests/helpers/browser.ts` | Shared Playwright browser for fixture tests |
| `tests/fixtures/naukri/*` | Captured HTML and JSON from the spike |

---

### Task 1: Portal contract, delays, and pause helpers

**Files:**
- Create: `src/portals/portal.ts`, `src/runner/delays.ts`, `src/runner/pause.ts`
- Test: `tests/unit/runner/delays.test.ts`, `tests/unit/runner/pause.test.ts`

**Interfaces:**
- Consumes: `ApplicationStatus`, `Answer`, `JobRef`, `PortalId`, `Question`, `QuestionAnswerer`, `SearchFilters` from `src/core/types`.
- Produces:

```ts
interface QaPair { question: Question; answer: Answer }
interface ApplyOutcome { status: ApplicationStatus; reason?: string; qa: QaPair[]; screenshot?: string; stopRequested?: boolean }
interface ApplyRunContext { runId: string }
interface Portal {
  readonly id: PortalId;
  ensureLoggedIn(): Promise<void>;
  search(filters: SearchFilters): AsyncIterable<JobRef>;
  apply(job: JobRef, answer: QuestionAnswerer, run: ApplyRunContext): Promise<ApplyOutcome>;
  close(): Promise<void>;
}
randomDelayMs(minMs: number, maxMs: number, random?: () => number): number
sleep(ms: number): Promise<void>
type PromptFn = (text: string) => Promise<string>   // same shape as plan 1's HumanAnswerer PromptFn
createTerminalPrompt(input?: Readable, output?: Writable): PromptFn
waitForEnter(message: string, prompt: PromptFn): Promise<void>
```

- [ ] **Step 1: Create src/portals/portal.ts**

```ts
import type { Answer, ApplicationStatus, JobRef, PortalId, Question, QuestionAnswerer, SearchFilters } from '../core/types';

export interface QaPair {
  question: Question;
  answer: Answer;
}

export interface ApplyOutcome {
  status: ApplicationStatus;
  reason?: string;
  qa: QaPair[];
  screenshot?: string;
  stopRequested?: boolean;
}

export interface ApplyRunContext {
  runId: string;
}

export interface Portal {
  readonly id: PortalId;
  ensureLoggedIn(): Promise<void>;
  search(filters: SearchFilters): AsyncIterable<JobRef>;
  apply(job: JobRef, answer: QuestionAnswerer, run: ApplyRunContext): Promise<ApplyOutcome>;
  close(): Promise<void>;
}
```

- [ ] **Step 2: Write the failing delays test**

`tests/unit/runner/delays.test.ts`:

```ts
import { describe, expect, it } from 'vitest';
import { randomDelayMs, sleep } from '../../../src/runner/delays';

describe('randomDelayMs', () => {
  it('spans the inclusive range', () => {
    expect(randomDelayMs(100, 200, () => 0)).toBe(100);
    expect(randomDelayMs(100, 200, () => 0.999999)).toBe(200);
    expect(randomDelayMs(100, 200, () => 0.5)).toBe(150);
  });
  it('tolerates swapped bounds', () => {
    expect(randomDelayMs(200, 100, () => 0)).toBe(100);
  });
});

describe('sleep', () => {
  it('resolves after the delay', async () => {
    const start = Date.now();
    await sleep(20);
    expect(Date.now() - start).toBeGreaterThanOrEqual(15);
  });
});
```

- [ ] **Step 3: Write the failing pause test**

`tests/unit/runner/pause.test.ts`:

```ts
import { describe, expect, it } from 'vitest';
import { PassThrough } from 'node:stream';
import { createTerminalPrompt, waitForEnter } from '../../../src/runner/pause';

describe('createTerminalPrompt', () => {
  it('writes the prompt and resolves with the typed line', async () => {
    const input = new PassThrough();
    const output = new PassThrough();
    let written = '';
    output.on('data', (chunk) => (written += chunk.toString()));
    const prompt = createTerminalPrompt(input, output);
    const pending = prompt('Answer? ');
    input.write('30 days\n');
    expect(await pending).toBe('30 days');
    expect(written).toContain('Answer? ');
  });
});

describe('waitForEnter', () => {
  it('shows the message and resolves on any line', async () => {
    const seen: string[] = [];
    await waitForEnter('Log in now.', async (text) => {
      seen.push(text);
      return '';
    });
    expect(seen[0]).toContain('Log in now.');
    expect(seen[0]).toContain('Enter');
  });
});
```

- [ ] **Step 4: Run the tests to verify they fail**

Run: `npx vitest run tests/unit/runner`
Expected: FAIL, cannot find modules `delays` and `pause`.

- [ ] **Step 5: Create src/runner/delays.ts**

```ts
export function randomDelayMs(minMs: number, maxMs: number, random: () => number = Math.random): number {
  const lo = Math.min(minMs, maxMs);
  const hi = Math.max(minMs, maxMs);
  return Math.floor(lo + random() * (hi - lo + 1));
}

export function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}
```

- [ ] **Step 6: Create src/runner/pause.ts**

```ts
import { createInterface } from 'node:readline/promises';
import type { Readable, Writable } from 'node:stream';

export type PromptFn = (text: string) => Promise<string>;

export function createTerminalPrompt(input: Readable = process.stdin, output: Writable = process.stdout): PromptFn {
  return async (text) => {
    const rl = createInterface({ input, output });
    try {
      return await rl.question(text);
    } finally {
      rl.close();
    }
  };
}

export async function waitForEnter(message: string, prompt: PromptFn): Promise<void> {
  await prompt(`${message}\nPress Enter to continue... `);
}
```

- [ ] **Step 7: Run the tests to verify they pass**

Run: `npx vitest run tests/unit/runner`
Expected: PASS (5 tests).

- [ ] **Step 8: Typecheck and commit**

```bash
npm run typecheck
git add src/portals/portal.ts src/runner/delays.ts src/runner/pause.ts tests/unit/runner
git commit -m "feat: add portal contract, delays, and terminal pause helpers"
```

---

### Task 2: In-run cache memory

**Files:**
- Modify: `src/answering/cache-answerer.ts`
- Test: `tests/unit/answering/cache-answerer.test.ts` (add one test)

**Interfaces:**
- Produces: `CacheAnswerer.remember(question: Question, answer: Answer): void`. Answers whose source is `cache` are ignored.

- [ ] **Step 1: Add the failing test**

Append inside the `describe('CacheAnswerer', ...)` block of `tests/unit/answering/cache-answerer.test.ts`:

```ts
  it('remembers answers given during the run', async () => {
    const answerer = new CacheAnswerer(new Map(), 0.6);
    expect(await answerer.answer(text, context)).toBeUndefined();
    answerer.remember(text, { text: 'Because', source: 'ai', confidence: 0.9 });
    expect(await answerer.answer(text, context)).toEqual({ kind: 'answer', answer: { text: 'Because', source: 'cache' } });
    answerer.remember(text, { text: 'ignored', source: 'cache' });
    expect(await answerer.answer(text, context)).toEqual({ kind: 'answer', answer: { text: 'Because', source: 'cache' } });
  });
```

- [ ] **Step 2: Run the test to verify it fails**

Run: `npx vitest run tests/unit/answering/cache-answerer.test.ts`
Expected: FAIL, `answerer.remember is not a function`.

- [ ] **Step 3: Add remember() to src/answering/cache-answerer.ts**

Add this method to the class, after the constructor:

```ts
  remember(question: Question, answer: Answer): void {
    if (answer.source === 'cache') return;
    this.latestByKey.set(question.key, {
      applicationId: '',
      runId: '',
      question,
      answer,
      at: new Date().toISOString(),
    });
  }
```

and extend the import line to `import { CHOICE_TYPES, type Answer, type AnswerResult, type QaRecord, type Question } from '../core/types';`.

- [ ] **Step 4: Run the test to verify it passes**

Run: `npx vitest run tests/unit/answering/cache-answerer.test.ts`
Expected: PASS (5 tests).

- [ ] **Step 5: Typecheck and commit**

```bash
npm run typecheck
git add src/answering/cache-answerer.ts tests/unit/answering/cache-answerer.test.ts
git commit -m "feat: let the cache tier remember answers given during a run"
```

---

### Task 3: Runner

**Files:**
- Create: `src/runner/run.ts`
- Test: `tests/unit/runner/run.test.ts`

**Interfaces:**
- Consumes: `Config` (plan 1 Task 3), `Logger`, `ApplicationRecord`, `JobRef`, `QaRecord`, `QuestionAnswerer`, `Portal`, `ApplyOutcome` (Task 1), `ApplicationStore`, `QaStore` (plan 1 Task 6), `randomDelayMs`, `sleep` (Task 1).
- Produces:

```ts
interface RunDeps {
  config: Config; portal: Portal; answer: QuestionAnswerer;
  applications: Pick<ApplicationStore, 'append' | 'appliedIds'>; qaStore: Pick<QaStore, 'append'>;
  log: Logger; sleep?: (ms: number) => Promise<void>; now?: () => Date; shouldStop?: () => boolean;
}
interface RunSummary { runId: string; applied: number; skipped: number; failed: number; stoppedBecause?: string }
makeRunId(now: Date): string                       // "YYYYMMDD-HHmmss" in local time
exclusionReason(job: JobRef, excludeTitleKeywords: string[], excludeCompanies: string[]): string | undefined
runApply(deps: RunDeps): Promise<RunSummary>
```

- [ ] **Step 1: Write the failing test**

`tests/unit/runner/run.test.ts`:

```ts
import { describe, expect, it } from 'vitest';
import { parseConfig } from '../../../src/config/env';
import { createLogger } from '../../../src/core/logger';
import type { ApplicationRecord, JobRef, QaRecord, QuestionAnswerer, SearchFilters } from '../../../src/core/types';
import type { ApplyOutcome, Portal } from '../../../src/portals/portal';
import { exclusionReason, makeRunId, runApply, type RunDeps } from '../../../src/runner/run';

const silent = createLogger('error', { debug() {}, info() {}, warn() {}, error() {} });
const answer: QuestionAnswerer = async () => ({ kind: 'unanswered' });

function job(id: string, title = 'Developer', company = 'Co'): JobRef {
  return { portal: 'naukri', id, title, company, url: `https://example.com/${id}` };
}

class FakePortal implements Portal {
  readonly id = 'naukri' as const;
  applied: string[] = [];
  closed = false;
  loggedIn = false;
  constructor(
    private readonly jobs: JobRef[],
    private readonly outcomes: Record<string, ApplyOutcome | Error> = {},
    private readonly searchError?: Error,
  ) {}
  async ensureLoggedIn() {
    this.loggedIn = true;
  }
  async *search(_filters: SearchFilters) {
    if (this.searchError) throw this.searchError;
    for (const j of this.jobs) yield j;
  }
  async apply(j: JobRef): Promise<ApplyOutcome> {
    this.applied.push(j.id);
    const outcome = this.outcomes[j.id];
    if (outcome instanceof Error) throw outcome;
    return outcome ?? { status: 'applied', qa: [] };
  }
  async close() {
    this.closed = true;
  }
}

function config(overrides: Record<string, string> = {}) {
  return parseConfig({
    NAUKRI_KEYWORDS: 'dev',
    AI_PROVIDERS: 'groq',
    AI_GROQ_API_KEY: 'k',
    AI_GROQ_MODEL: 'm',
    MIN_DELAY_MS: '0',
    MAX_DELAY_MS: '0',
    ...overrides,
  });
}

function stores(appliedBefore: string[] = []) {
  const applications: ApplicationRecord[] = [];
  const qa: QaRecord[] = [];
  return {
    applications,
    qa,
    applicationStore: {
      append: async (r: ApplicationRecord) => {
        applications.push(r);
      },
      appliedIds: async () => new Set(appliedBefore),
    },
    qaStore: {
      append: async (r: QaRecord) => {
        qa.push(r);
      },
    },
  };
}

function deps(portal: FakePortal, cfg = config(), s = stores(), extra: Partial<RunDeps> = {}): RunDeps {
  return {
    config: cfg,
    portal,
    answer,
    applications: s.applicationStore,
    qaStore: s.qaStore,
    log: silent,
    sleep: async () => {},
    now: () => new Date('2026-10-25T10:00:00Z'),
    ...extra,
  };
}

describe('makeRunId', () => {
  it('formats local date and time', () => {
    expect(makeRunId(new Date(2026, 9, 25, 9, 5, 7))).toBe('20261025-090507');
  });
});

describe('exclusionReason', () => {
  it('matches title keywords and company names case-insensitively', () => {
    expect(exclusionReason(job('1', 'Senior React Dev'), ['senior'], [])).toBe('excluded_title:senior');
    expect(exclusionReason(job('1', 'Dev', 'Bad Corp Ltd'), [], ['bad corp'])).toBe('excluded_company:bad corp');
    expect(exclusionReason(job('1'), ['senior'], ['bad corp'])).toBeUndefined();
  });
});

describe('runApply', () => {
  it('logs in, applies up to the cap, records outcomes, and closes the portal', async () => {
    const portal = new FakePortal([job('1'), job('2'), job('3')]);
    const s = stores();
    const summary = await runApply(deps(portal, config({ MAX_APPLICATIONS_PER_RUN: '2' }), s));
    expect(portal.loggedIn).toBe(true);
    expect(portal.applied).toEqual(['1', '2']);
    expect(summary).toMatchObject({ applied: 2, skipped: 0, failed: 0, stoppedBecause: 'cap reached' });
    expect(s.applications.map((r) => [r.id, r.status, r.runId])).toEqual([
      ['naukri:1', 'applied', summary.runId],
      ['naukri:2', 'applied', summary.runId],
    ]);
    expect(portal.closed).toBe(true);
  });

  it('skips ids applied in earlier runs without calling apply or writing a record', async () => {
    const portal = new FakePortal([job('old'), job('new')]);
    const s = stores(['old']);
    await runApply(deps(portal, config(), s));
    expect(portal.applied).toEqual(['new']);
    expect(s.applications.map((r) => r.id)).toEqual(['naukri:new']);
  });

  it('writes a skipped record for exclusions without calling apply', async () => {
    const portal = new FakePortal([job('1', 'Senior Dev'), job('2')]);
    const s = stores();
    const summary = await runApply(deps(portal, config({ NAUKRI_EXCLUDE_TITLE_KEYWORDS: 'senior' }), s));
    expect(portal.applied).toEqual(['2']);
    expect(s.applications[0]).toMatchObject({ id: 'naukri:1', status: 'skipped', reason: 'excluded_title:senior' });
    expect(summary).toMatchObject({ applied: 1, skipped: 1 });
  });

  it('turns a thrown error into a failed record and continues', async () => {
    const portal = new FakePortal([job('1'), job('2')], { '1': new Error('boom') });
    const s = stores();
    const summary = await runApply(deps(portal, config(), s));
    expect(s.applications[0]).toMatchObject({ status: 'failed', reason: 'unexpected error: boom' });
    expect(summary).toMatchObject({ applied: 1, failed: 1 });
  });

  it('aborts after the consecutive failure limit', async () => {
    const failed: ApplyOutcome = { status: 'failed', reason: 'no_outcome', qa: [] };
    const portal = new FakePortal([job('1'), job('2'), job('3')], { '1': failed, '2': failed, '3': failed });
    const summary = await runApply(deps(portal, config({ MAX_CONSECUTIVE_FAILURES: '2' })));
    expect(portal.applied).toEqual(['1', '2']);
    expect(summary.stoppedBecause).toContain('2 consecutive failures');
  });

  it('resets the failure counter after a success', async () => {
    const failed: ApplyOutcome = { status: 'failed', reason: 'no_outcome', qa: [] };
    const portal = new FakePortal([job('1'), job('2'), job('3'), job('4')], { '1': failed, '3': failed });
    const summary = await runApply(deps(portal, config({ MAX_CONSECUTIVE_FAILURES: '2' })));
    expect(summary.stoppedBecause).toBeUndefined();
    expect(summary).toMatchObject({ applied: 2, failed: 2 });
  });

  it('stops when the portal requests a stop', async () => {
    const portal = new FakePortal([job('1'), job('2')], {
      '1': { status: 'skipped', reason: 'stopped_by_user', qa: [], stopRequested: true },
    });
    const summary = await runApply(deps(portal, config()));
    expect(portal.applied).toEqual(['1']);
    expect(summary.stoppedBecause).toBe('stopped by user');
  });

  it('stops when shouldStop reports an interrupt', async () => {
    const portal = new FakePortal([job('1'), job('2')]);
    let calls = 0;
    const summary = await runApply(deps(portal, config(), stores(), { shouldStop: () => calls++ > 0 }));
    expect(portal.applied).toEqual(['1']);
    expect(summary.stoppedBecause).toBe('interrupted');
  });

  it('writes qa records with the application id and run id', async () => {
    const question = { key: 'k', text: 'Q?', type: 'text' as const, required: true };
    const portal = new FakePortal([job('1')], {
      '1': { status: 'applied', qa: [{ question, answer: { text: 'A', source: 'rule' } }] },
    });
    const s = stores();
    const summary = await runApply(deps(portal, config(), s));
    expect(s.qa).toEqual([{ applicationId: 'naukri:1', runId: summary.runId, question, answer: { text: 'A', source: 'rule' }, at: '2026-10-25T10:00:00.000Z' }]);
    expect(s.applications[0].questionsAsked).toBe(1);
  });

  it('counts dry-run skips toward the cap and marks records as dry run', async () => {
    const dry: ApplyOutcome = { status: 'skipped', reason: 'dry_run', qa: [] };
    const portal = new FakePortal([job('1'), job('2')], { '1': dry, '2': dry });
    const s = stores();
    const summary = await runApply(deps(portal, config({ DRY_RUN: 'true', MAX_APPLICATIONS_PER_RUN: '1' }), s));
    expect(portal.applied).toEqual(['1']);
    expect(summary.stoppedBecause).toBe('cap reached');
    expect(s.applications[0].dryRun).toBe(true);
  });

  it('closes the portal even when search throws', async () => {
    const portal = new FakePortal([], {}, new Error('search broke'));
    await expect(runApply(deps(portal, config()))).rejects.toThrowError('search broke');
    expect(portal.closed).toBe(true);
  });
});
```

- [ ] **Step 2: Run the test to verify it fails**

Run: `npx vitest run tests/unit/runner/run.test.ts`
Expected: FAIL, cannot find module `src/runner/run`.

- [ ] **Step 3: Create src/runner/run.ts**

```ts
import type { Config } from '../config/env';
import type { Logger } from '../core/logger';
import type { ApplicationRecord, JobRef, QuestionAnswerer } from '../core/types';
import type { ApplyOutcome, Portal } from '../portals/portal';
import type { ApplicationStore } from '../storage/application-store';
import type { QaStore } from '../storage/qa-store';
import { randomDelayMs, sleep } from './delays';

export interface RunDeps {
  config: Config;
  portal: Portal;
  answer: QuestionAnswerer;
  applications: Pick<ApplicationStore, 'append' | 'appliedIds'>;
  qaStore: Pick<QaStore, 'append'>;
  log: Logger;
  sleep?: (ms: number) => Promise<void>;
  now?: () => Date;
  shouldStop?: () => boolean;
}

export interface RunSummary {
  runId: string;
  applied: number;
  skipped: number;
  failed: number;
  stoppedBecause?: string;
}

export function makeRunId(now: Date): string {
  const pad = (n: number) => String(n).padStart(2, '0');
  const date = `${now.getFullYear()}${pad(now.getMonth() + 1)}${pad(now.getDate())}`;
  const time = `${pad(now.getHours())}${pad(now.getMinutes())}${pad(now.getSeconds())}`;
  return `${date}-${time}`;
}

export function exclusionReason(job: JobRef, excludeTitleKeywords: string[], excludeCompanies: string[]): string | undefined {
  const title = job.title.toLowerCase();
  const company = job.company.toLowerCase();
  const titleHit = excludeTitleKeywords.find((k) => title.includes(k.toLowerCase()));
  if (titleHit) return `excluded_title:${titleHit}`;
  const companyHit = excludeCompanies.find((c) => company.includes(c.toLowerCase()));
  if (companyHit) return `excluded_company:${companyHit}`;
  return undefined;
}

export async function runApply(deps: RunDeps): Promise<RunSummary> {
  const { config, portal, log } = deps;
  const now = deps.now ?? (() => new Date());
  const wait = deps.sleep ?? sleep;
  const runId = makeRunId(now());
  const summary: RunSummary = { runId, applied: 0, skipped: 0, failed: 0 };
  const cap = config.run.maxApplicationsPerRun;
  const applied = await deps.applications.appliedIds(portal.id);
  let countedTowardCap = 0;
  let consecutiveFailures = 0;

  log.info(`run ${runId}: ${config.run.dryRun ? 'DRY RUN' : 'live'}, cap ${cap}, ${applied.size} jobs already applied`);
  await portal.ensureLoggedIn();

  try {
    for await (const job of portal.search(config.naukri.filters)) {
      if (countedTowardCap >= cap) {
        summary.stoppedBecause = 'cap reached';
        break;
      }
      if (deps.shouldStop?.()) {
        summary.stoppedBecause = 'interrupted';
        break;
      }
      if (applied.has(job.id)) {
        log.debug(`skip ${job.id}: applied in an earlier run`);
        continue;
      }

      const excluded = exclusionReason(job, config.naukri.excludeTitleKeywords, config.naukri.excludeCompanies);
      const startedAt = now().toISOString();
      let outcome: ApplyOutcome;
      if (excluded) {
        outcome = { status: 'skipped', reason: excluded, qa: [] };
      } else {
        log.info(`applying: ${job.title} at ${job.company} (${job.id})`);
        try {
          outcome = await portal.apply(job, deps.answer, { runId });
        } catch (err) {
          outcome = { status: 'failed', reason: `unexpected error: ${err instanceof Error ? err.message : String(err)}`, qa: [] };
        }
      }
      const finishedAt = now().toISOString();

      const applicationId = `${portal.id}:${job.id}`;
      const record: ApplicationRecord = {
        id: applicationId,
        runId,
        portal: portal.id,
        job,
        status: outcome.status,
        reason: outcome.reason,
        questionsAsked: outcome.qa.length,
        dryRun: config.run.dryRun,
        startedAt,
        finishedAt,
        screenshot: outcome.screenshot,
      };
      await deps.applications.append(record);
      for (const pair of outcome.qa) {
        await deps.qaStore.append({ applicationId, runId, question: pair.question, answer: pair.answer, at: finishedAt });
      }

      summary[outcome.status] += 1;
      log.info(`${outcome.status}: ${job.title} at ${job.company}${outcome.reason ? ` (${outcome.reason})` : ''}`);

      if (outcome.status === 'applied') applied.add(job.id);
      if (outcome.status === 'applied' || outcome.reason === 'dry_run') countedTowardCap += 1;

      if (outcome.status === 'failed') {
        consecutiveFailures += 1;
        if (consecutiveFailures >= config.run.maxConsecutiveFailures) {
          summary.stoppedBecause = `${consecutiveFailures} consecutive failures, Naukri selectors may have changed`;
          log.error(`run ${runId}: ${summary.stoppedBecause}`);
          break;
        }
      } else {
        consecutiveFailures = 0;
      }

      if (outcome.stopRequested) {
        summary.stoppedBecause = 'stopped by user';
        break;
      }
      if (!excluded) await wait(randomDelayMs(config.run.minDelayMs, config.run.maxDelayMs));
    }
  } finally {
    await portal.close();
  }

  log.info(
    `run ${runId}: applied ${summary.applied}, skipped ${summary.skipped}, failed ${summary.failed}` +
      (summary.stoppedBecause ? `, stopped: ${summary.stoppedBecause}` : ''),
  );
  return summary;
}
```

- [ ] **Step 4: Run the test to verify it passes**

Run: `npx vitest run tests/unit/runner/run.test.ts`
Expected: PASS (13 tests).

- [ ] **Step 5: Typecheck and commit**

```bash
npm run typecheck
git add src/runner/run.ts tests/unit/runner/run.test.ts
git commit -m "feat: add the apply runner with caps, exclusions, and failure handling"
```

---

### Task 4: Naukri selectors and the discovery spike

This task is manual. Its deliverables are a confirmed `selectors.ts` and fixture files under `tests/fixtures/naukri/`. Nothing in later tasks can be verified against the real site without it.

**Files:**
- Create: `src/portals/naukri/selectors.ts`, `scripts/naukri-spike.ts`, `tests/fixtures/naukri/README.md`, plus the captured fixtures listed in Step 5.

**Interfaces:**
- Produces: `NAUKRI_URLS { home; login; searchApiPath }`, `SELECTORS` (every key used by Tasks 5 to 9, names fixed, values confirmed here), `TEXT { applySuccess; externalApply; alreadyApplied }`, `BEHAVIOUR { applyClickSubmitsImmediately: boolean; dateFormat: string }`.

- [ ] **Step 1: Create src/portals/naukri/selectors.ts with the starting hypotheses**

Every value below comes from older automation projects and is expected to have drifted. Keep the keys, replace the values in Step 6.

```ts
export const NAUKRI_URLS = {
  home: 'https://www.naukri.com/',
  login: 'https://www.naukri.com/nlogin/login',
  /** Substring of the XHR Naukri's search page calls for results. */
  searchApiPath: '/jobapi/v3/search',
} as const;

/**
 * Every CSS selector the Naukri portal uses. Comma-separated alternatives are
 * tried together by Playwright. Confirm each against the live site with
 * scripts/naukri-spike.ts before trusting it.
 */
export const SELECTORS = {
  // Home page, logged-in detection
  loggedInMarker: '[class*="nI-gNb-drawer__icon"], [class*="nI-gNb-drawer__bars"]',
  loggedOutMarker: 'a[href*="nlogin/login"], #login_Layer',
  captchaMarker: 'iframe[src*="captcha"], [id*="captcha"], [class*="captcha"]',

  // Login form
  loginEmail: '#usernameField',
  loginPassword: '#passwordField',
  loginSubmit: 'button[type="submit"]',

  // Search results (DOM fallback when the API capture misses)
  jobCard: '.srp-jobtuple-wrapper, article.jobTuple',
  jobCardTitle: 'a.title',
  jobCardCompany: 'a.comp-name, a.subTitle',
  jobCardLocation: '.locWdth, .loc span',
  jobCardExperience: '.expwdth, .exp span',
  jobCardSalary: '.sal-wrap span, .sal span',

  // Job page
  applyButton: '#apply-button, button.apply-button',
  externalApplyButton: '#company-site-button, button.company-site-button',
  alreadyAppliedMarker: '#already-applied, .already-applied',
  applySuccessMarker: '.apply-message, .apply-status-header, [class*="apply-message"]',

  // Chatbot questionnaire drawer
  drawer: '[class*="chatbot_Drawer"]',
  botMessage: '[class*="botMsg"], .botMsg',
  radioOption: '[class*="radio-btn-container"] label',
  checkboxOption: '[class*="checkbox-btn-container"] label',
  dropdown: '[class*="chatbot"] select, [class*="ssc__dropdown"]',
  dropdownOption: '[class*="dropdown-option"], [class*="ssc__option"]',
  textInput: 'div.textArea[contenteditable="true"], [class*="chatbot"] [contenteditable="true"]',
  datePicker: '[class*="chatbot"] input[type="date"], [class*="datepicker"] input',
  sendButton: '.sendMsg, [class*="sendMsg"]',
  saveButton: '[class*="chatbot"] [class*="save"]',
} as const;

export const TEXT = {
  applySuccess: /successfully applied|application sent|you have applied/i,
  externalApply: /company site|company website/i,
  alreadyApplied: /^applied$/i,
} as const;

export const BEHAVIOUR = {
  /** True when clicking Apply submits a job that has no questionnaire. Confirmed in the spike. */
  applyClickSubmitsImmediately: true,
  /** Date format the drawer's date widget expects, as shown in its placeholder. Confirmed in the spike. */
  dateFormat: 'DD/MM/YYYY',
} as const;
```

- [ ] **Step 2: Create scripts/naukri-spike.ts**

```ts
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { createInterface } from 'node:readline/promises';
import { chromium } from 'playwright';
import { loadConfig } from '../src/config/env';
import { NAUKRI_URLS } from '../src/portals/naukri/selectors';

const FIXTURE_DIR = join('tests', 'fixtures', 'naukri');
const config = loadConfig();
await mkdir(FIXTURE_DIR, { recursive: true });

const context = await chromium.launchPersistentContext(join(config.run.dataDir, 'browser-profile'), {
  headless: false,
  viewport: { width: 1280, height: 900 },
});
const page = context.pages()[0] ?? (await context.newPage());

let apiCount = 0;
page.on('response', async (response) => {
  const url = response.url();
  if (!url.includes('/jobapi/')) return;
  console.log(`[api] ${response.status()} ${url}`);
  if (url.includes(NAUKRI_URLS.searchApiPath) && response.status() === 200) {
    apiCount += 1;
    try {
      const body = await response.json();
      await writeFile(join(FIXTURE_DIR, `search-api-${apiCount}.json`), JSON.stringify(body, null, 2), 'utf8');
      console.log(`[saved] search-api-${apiCount}.json`);
    } catch (err) {
      console.log(`[api] could not save body: ${err instanceof Error ? err.message : String(err)}`);
    }
  }
});

await page.goto(NAUKRI_URLS.home);
const rl = createInterface({ input: process.stdin, output: process.stdout });
console.log('Browse in the window. Commands:');
console.log('  save <name> [css selector]   save outerHTML of the first match (default: body) to tests/fixtures/naukri/<name>.html');
console.log('  count <css selector>         print how many elements match');
console.log('  text <css selector>          print the inner text of the first match');
console.log('  url                          print the current URL');
console.log('  quit');

for (;;) {
  const line = (await rl.question('spike> ')).trim();
  const [command, first, ...rest] = line.split(/\s+/);
  const selector = [first, ...rest].join(' ');
  try {
    if (command === 'quit') break;
    if (command === 'url') {
      console.log(page.url());
    } else if (command === 'count' && selector) {
      console.log(await page.locator(selector).count());
    } else if (command === 'text' && selector) {
      console.log(await page.locator(selector).first().innerText());
    } else if (command === 'save' && first) {
      const target = rest.join(' ') || 'body';
      const html = await page.locator(target).first().evaluate((el) => el.outerHTML);
      const clean = html.replace(/<script[\s\S]*?<\/script>/gi, '');
      await writeFile(join(FIXTURE_DIR, `${first}.html`), clean, 'utf8');
      console.log(`[saved] ${first}.html (${clean.length} chars) from "${target}"`);
    } else {
      console.log('unknown command');
    }
  } catch (err) {
    console.log(`error: ${err instanceof Error ? err.message : String(err)}`);
  }
}

rl.close();
await context.close();
```

Add a script to `package.json`:

```json
"spike:naukri": "tsx scripts/naukri-spike.ts"
```

- [ ] **Step 3: Prepare env and start the spike**

```bash
cp .env.example .env        # if not done already; NAUKRI_KEYWORDS is required
npm run spike:naukri
```

A Chromium window opens on Naukri. Log in manually in that window if needed. The session is saved to `data/browser-profile`.

- [ ] **Step 4: Confirm the home page markers**

In the spike terminal, with the home page open and logged in:

```
count [class*="nI-gNb-drawer__icon"]
save home-logged-in header
```

If the count is 0, open the browser DevTools, find the element that only exists when logged in (the profile avatar or drawer icon in the top nav), note its selector, and write it into `SELECTORS.loggedInMarker`. Then log out in another tab or a private window and repeat for `loggedOutMarker`, saving `home-logged-out`. Do not log out of the persistent profile itself.

- [ ] **Step 5: Capture every fixture**

Navigate in the window and run the `save` commands. Required fixtures:

| Fixture | How to reach it | Save command |
| --- | --- | --- |
| `search-api-1.json` | Open any search results page. Saved automatically when the search XHR fires. Note the full request URL printed as `[api]` and copy its path and query parameters into Step 6. | automatic |
| `search-results.html` | Same page | `save search-results body` |
| `job-can-apply.html` | Open a job that shows a plain Apply button | `save job-can-apply body` |
| `job-external.html` | Open a job whose button says Apply on company site | `save job-external body` |
| `job-already-applied.html` | Open a job you already applied to | `save job-already-applied body` |
| `drawer-single.html` | Click Apply on a job with questions; stop at a radio question | `save drawer-single [class*="chatbot_Drawer"]` |
| `drawer-multi.html` | Continue to a checkbox question | `save drawer-multi [class*="chatbot_Drawer"]` |
| `drawer-text.html` | Continue to a free-text question | `save drawer-text [class*="chatbot_Drawer"]` |
| `drawer-select.html` | A dropdown question, if one appears | `save drawer-select [class*="chatbot_Drawer"]` |
| `drawer-date.html` | A date question, if one appears | `save drawer-date [class*="chatbot_Drawer"]` |
| `apply-success.html` | Finish one application for real and save the confirmation state | `save apply-success body` |

If the drawer selector does not match, use `count` with candidates (`[class*="chatbot"]`, `[class*="Drawer"]`, `[class*="drawer"]`) until one returns 1, then save with that selector and record it.

Also record, in the terminal: does clicking Apply on a job without questions submit immediately? Open such a job, click Apply, and check whether the success message appears without any drawer. Write the answer into `BEHAVIOUR.applyClickSubmitsImmediately`.

Check the date widget's placeholder text for its format and write it into `BEHAVIOUR.dateFormat`.

- [ ] **Step 6: Update selectors.ts with the confirmed values**

For each key in `SELECTORS`, open the matching fixture in an editor, find the element, and replace the value with a selector that matches it in the fixture. Prefer ids, then stable class names, then `[class*="fragment"]` for hashed CSS-module classes. Update `NAUKRI_URLS.searchApiPath` if the XHR path differs. Record the search page URL pattern you observed in a comment above `NAUKRI_URLS`, including how the page number appears and the names of the experience, salary, and job-age query parameters. Task 6 reads that comment.

- [ ] **Step 7: Scrub and document the fixtures**

```bash
grep -ril "<your name>" tests/fixtures/naukri/ ; grep -ril "<your email>" tests/fixtures/naukri/ ; grep -rl "<script" tests/fixtures/naukri/
```

Expected: no output. Replace any hit with `Candidate` or `candidate@example.com`.

Create `tests/fixtures/naukri/README.md`:

```markdown
# Naukri fixtures

Captured with `npm run spike:naukri` on <date>. Scripts stripped, personal data scrubbed.
Each HTML file is the outerHTML of one element; `search-api-*.json` is the body of the search XHR.
When Naukri changes its markup, re-run the spike, replace these files, and update
`src/portals/naukri/selectors.ts`. The fixture tests will tell you what broke.

| File | What it is |
| --- | --- |
| home-logged-in.html | Top navigation while logged in |
| home-logged-out.html | Top navigation while logged out |
| search-results.html | A results page |
| search-api-1.json | The search XHR body for that page |
| job-can-apply.html | Job page with a plain Apply button |
| job-external.html | Job page that applies on the company site |
| job-already-applied.html | Job page already applied to |
| drawer-single.html | Questionnaire drawer at a radio question |
| drawer-multi.html | Questionnaire drawer at a checkbox question |
| drawer-text.html | Questionnaire drawer at a free-text question |
| drawer-select.html | Questionnaire drawer at a dropdown question (optional) |
| drawer-date.html | Questionnaire drawer at a date question (optional) |
| apply-success.html | Page state after a successful application |
```

Fill in the date.

- [ ] **Step 8: Commit**

```bash
npm run typecheck
git add src/portals/naukri/selectors.ts scripts/naukri-spike.ts package.json tests/fixtures/naukri
git commit -m "feat: add naukri selectors confirmed by the discovery spike, with fixtures"
```

---

### Task 5: Browser test helper, page state, and session

**Files:**
- Create: `tests/helpers/browser.ts`, `src/portals/naukri/page-state.ts`, `src/portals/naukri/session.ts`
- Test: `tests/unit/portals/naukri/page-state.test.ts`, `tests/unit/portals/naukri/session.test.ts`

**Interfaces:**
- Consumes: `SELECTORS`, `TEXT`, `NAUKRI_URLS` (Task 4), `Logger`.
- Produces:

```ts
// tests/helpers/browser.ts
useBrowser(): () => Page                       // registers beforeAll/afterAll/beforeEach/afterEach, returns a page getter
hasFixture(name: string): boolean
loadFixture(page: Page, name: string): Promise<void>
fixtureFileUrl(name: string): string           // file:// URL for page.goto
// page-state.ts
type JobPageState = 'already_applied' | 'external_apply' | 'no_apply_button' | 'can_apply'
detectJobPageState(page: Page): Promise<JobPageState>
isApplySuccessVisible(page: Page): Promise<boolean>
isCaptchaVisible(page: Page): Promise<boolean>
isLoginRedirect(url: string): boolean
// session.ts
launchNaukri(options: { userDataDir: string; headless: boolean }): Promise<{ context: BrowserContext; page: Page }>
isLoggedIn(page: Page): Promise<boolean>
ensureLoggedIn(page: Page, options: { email?: string; password?: string; waitForEnter: (message: string) => Promise<void>; log: Logger }): Promise<void>
```

- [ ] **Step 1: Create tests/helpers/browser.ts**

```ts
import { existsSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { chromium, type Browser, type Page } from 'playwright';
import { afterAll, afterEach, beforeAll, beforeEach } from 'vitest';

export const FIXTURE_DIR = join(process.cwd(), 'tests', 'fixtures', 'naukri');

export function fixturePath(name: string): string {
  return join(FIXTURE_DIR, name);
}

export function hasFixture(name: string): boolean {
  return existsSync(fixturePath(name));
}

export function fixtureFileUrl(name: string): string {
  return pathToFileURL(fixturePath(name)).toString();
}

export async function loadFixture(page: Page, name: string): Promise<void> {
  await page.setContent(await readFile(fixturePath(name), 'utf8'));
}

export function useBrowser(): () => Page {
  let browser: Browser | undefined;
  let page: Page | undefined;
  beforeAll(async () => {
    browser = await chromium.launch();
  });
  afterAll(async () => {
    await browser?.close();
  });
  beforeEach(async () => {
    page = await browser!.newPage();
  });
  afterEach(async () => {
    await page?.close();
  });
  return () => {
    if (!page) throw new Error('page is only available inside a test');
    return page;
  };
}
```

- [ ] **Step 2: Write the failing page-state test**

`tests/unit/portals/naukri/page-state.test.ts`:

```ts
import { describe, expect, it } from 'vitest';
import { detectJobPageState, isApplySuccessVisible, isLoginRedirect } from '../../../../src/portals/naukri/page-state';
import { hasFixture, loadFixture, useBrowser } from '../../../helpers/browser';

const getPage = useBrowser();

describe('isLoginRedirect', () => {
  it('recognises the login url', () => {
    expect(isLoginRedirect('https://www.naukri.com/nlogin/login?URL=...')).toBe(true);
    expect(isLoginRedirect('https://www.naukri.com/job-listings-x-123')).toBe(false);
  });
});

describe('detectJobPageState', () => {
  it.skipIf(!hasFixture('job-can-apply.html'))('sees a plain apply button', async () => {
    await loadFixture(getPage(), 'job-can-apply.html');
    expect(await detectJobPageState(getPage())).toBe('can_apply');
  });

  it.skipIf(!hasFixture('job-external.html'))('sees an external apply', async () => {
    await loadFixture(getPage(), 'job-external.html');
    expect(await detectJobPageState(getPage())).toBe('external_apply');
  });

  it.skipIf(!hasFixture('job-already-applied.html'))('sees an already applied job', async () => {
    await loadFixture(getPage(), 'job-already-applied.html');
    expect(await detectJobPageState(getPage())).toBe('already_applied');
  });

  it('reports no button on an empty page', async () => {
    await getPage().setContent('<html><body><p>nothing here</p></body></html>');
    expect(await detectJobPageState(getPage())).toBe('no_apply_button');
  });
});

describe('isApplySuccessVisible', () => {
  it.skipIf(!hasFixture('apply-success.html'))('sees the success state', async () => {
    await loadFixture(getPage(), 'apply-success.html');
    expect(await isApplySuccessVisible(getPage())).toBe(true);
  });

  it.skipIf(!hasFixture('job-can-apply.html'))('is false on a job page before applying', async () => {
    await loadFixture(getPage(), 'job-can-apply.html');
    expect(await isApplySuccessVisible(getPage())).toBe(false);
  });
});
```

- [ ] **Step 3: Write the failing session test**

`tests/unit/portals/naukri/session.test.ts`:

```ts
import { describe, expect, it } from 'vitest';
import { createLogger } from '../../../../src/core/logger';
import { ensureLoggedIn, isLoggedIn } from '../../../../src/portals/naukri/session';
import { hasFixture, loadFixture, useBrowser } from '../../../helpers/browser';

const getPage = useBrowser();
const silent = createLogger('error', { debug() {}, info() {}, warn() {}, error() {} });

describe('isLoggedIn', () => {
  it.skipIf(!hasFixture('home-logged-in.html'))('is true on the logged-in header', async () => {
    await loadFixture(getPage(), 'home-logged-in.html');
    expect(await isLoggedIn(getPage())).toBe(true);
  });

  it.skipIf(!hasFixture('home-logged-out.html'))('is false on the logged-out header', async () => {
    await loadFixture(getPage(), 'home-logged-out.html');
    expect(await isLoggedIn(getPage())).toBe(false);
  });

  it('is false on an empty page', async () => {
    await getPage().setContent('<html><body></body></html>');
    expect(await isLoggedIn(getPage())).toBe(false);
  });
});

describe('ensureLoggedIn', () => {
  it('returns at once when already logged in, without prompting', async () => {
    const page = getPage();
    const calls: string[] = [];
    await ensureLoggedIn(page, {
      waitForEnter: async (m) => {
        calls.push(m);
      },
      log: silent,
      probe: async () => true,
    });
    expect(calls).toEqual([]);
  });

  it('prompts until the probe reports a session', async () => {
    const page = getPage();
    const calls: string[] = [];
    let probes = 0;
    await ensureLoggedIn(page, {
      waitForEnter: async (m) => {
        calls.push(m);
      },
      log: silent,
      probe: async () => ++probes >= 3,
    });
    expect(calls).toHaveLength(2);
    expect(calls[0]).toContain('Log in to Naukri');
  });
});
```

- [ ] **Step 4: Run the tests to verify they fail**

Run: `npx vitest run tests/unit/portals/naukri`
Expected: FAIL, cannot find modules `page-state` and `session`.

- [ ] **Step 5: Create src/portals/naukri/page-state.ts**

```ts
import type { Page } from 'playwright';
import { SELECTORS, TEXT } from './selectors';

export type JobPageState = 'already_applied' | 'external_apply' | 'no_apply_button' | 'can_apply';

async function firstVisible(page: Page, selector: string): Promise<boolean> {
  return page
    .locator(selector)
    .first()
    .isVisible()
    .catch(() => false);
}

export function isLoginRedirect(url: string): boolean {
  return /\/nlogin\//i.test(url);
}

export async function isCaptchaVisible(page: Page): Promise<boolean> {
  return firstVisible(page, SELECTORS.captchaMarker);
}

export async function isApplySuccessVisible(page: Page): Promise<boolean> {
  const marker = page.locator(SELECTORS.applySuccessMarker).first();
  if (!(await marker.isVisible().catch(() => false))) return false;
  const text = await marker.innerText().catch(() => '');
  return TEXT.applySuccess.test(text);
}

export async function detectJobPageState(page: Page): Promise<JobPageState> {
  if (await firstVisible(page, SELECTORS.alreadyAppliedMarker)) return 'already_applied';
  if (await firstVisible(page, SELECTORS.externalApplyButton)) return 'external_apply';
  const apply = page.locator(SELECTORS.applyButton).first();
  if (!(await apply.isVisible().catch(() => false))) return 'no_apply_button';
  const label = (await apply.innerText().catch(() => '')).trim();
  if (TEXT.externalApply.test(label)) return 'external_apply';
  if (TEXT.alreadyApplied.test(label)) return 'already_applied';
  return 'can_apply';
}
```

- [ ] **Step 6: Create src/portals/naukri/session.ts**

```ts
import { chromium, type BrowserContext, type Page } from 'playwright';
import type { Logger } from '../../core/logger';
import { NAUKRI_URLS, SELECTORS } from './selectors';

export interface SessionOptions {
  userDataDir: string;
  headless: boolean;
}

export async function launchNaukri(options: SessionOptions): Promise<{ context: BrowserContext; page: Page }> {
  const context = await chromium.launchPersistentContext(options.userDataDir, {
    headless: options.headless,
    viewport: { width: 1280, height: 900 },
    args: ['--disable-blink-features=AutomationControlled'],
  });
  const page = context.pages()[0] ?? (await context.newPage());
  return { context, page };
}

export async function isLoggedIn(page: Page): Promise<boolean> {
  return page
    .locator(SELECTORS.loggedInMarker)
    .first()
    .isVisible()
    .catch(() => false);
}

export interface LoginOptions {
  email?: string;
  password?: string;
  waitForEnter: (message: string) => Promise<void>;
  log: Logger;
  /** Overrides the "open home and check" probe. Tests use it; production leaves it undefined. */
  probe?: () => Promise<boolean>;
}

async function probeSession(page: Page): Promise<boolean> {
  await page.goto(NAUKRI_URLS.home, { waitUntil: 'domcontentloaded' });
  await page.waitForTimeout(1500);
  return isLoggedIn(page);
}

async function tryLoginForm(page: Page, email: string, password: string): Promise<boolean> {
  try {
    await page.goto(NAUKRI_URLS.login, { waitUntil: 'domcontentloaded' });
    await page.locator(SELECTORS.loginEmail).fill(email);
    await page.locator(SELECTORS.loginPassword).fill(password);
    await page.locator(SELECTORS.loginSubmit).first().click();
    await page.waitForTimeout(5000);
    return await probeSession(page);
  } catch {
    return false;
  }
}

export async function ensureLoggedIn(page: Page, options: LoginOptions): Promise<void> {
  const probe = options.probe ?? (() => probeSession(page));
  if (await probe()) return;

  if (options.email && options.password) {
    options.log.info('naukri: no session, trying the login form once');
    if (await tryLoginForm(page, options.email, options.password)) return;
    options.log.warn('naukri: scripted login did not work (OTP or captcha?), handing over to you');
  }

  for (;;) {
    await options.waitForEnter('Log in to Naukri in the browser window.');
    if (await probe()) return;
    options.log.warn('naukri: still not logged in');
  }
}
```

- [ ] **Step 7: Run the tests to verify they pass**

Run: `npx vitest run tests/unit/portals/naukri`
Expected: PASS. Fixture-backed tests run when their fixture exists and are reported as skipped otherwise. If a fixture-backed test fails, the selector value for that marker in `selectors.ts` does not match the fixture: fix the selector, not the test.

- [ ] **Step 8: Typecheck and commit**

```bash
npm run typecheck
git add tests/helpers/browser.ts src/portals/naukri/page-state.ts src/portals/naukri/session.ts tests/unit/portals/naukri
git commit -m "feat: add naukri session handling and job page state detection"
```

---

### Task 6: Search

**Files:**
- Create: `src/portals/naukri/search.ts`
- Test: `tests/unit/portals/naukri/search.test.ts`

**Interfaces:**
- Consumes: `JobRef`, `SearchFilters`, `Logger`, `SELECTORS`, `NAUKRI_URLS`.
- Produces:

```ts
slugify(text: string): string
CTC_BUCKETS: readonly string[]
ctcBucketsAtOrAbove(minLpa: number): string[]
buildSearchUrl(keyword: string, filters: SearchFilters, pageNo: number): string
parseSearchApiResponse(body: unknown): JobRef[]
parseJobCards(page: Page): Promise<JobRef[]>
loadSearchPage(page: Page, url: string, options?: SearchOptions): Promise<JobRef[]>
searchJobs(page: Page, filters: SearchFilters, options?: SearchOptions): AsyncGenerator<JobRef>
interface SearchOptions { captureTimeoutMs?: number; log?: Logger }
```

The URL layout and parameter names below are the starting hypothesis. Task 4 Step 6 recorded the observed pattern in a comment in `selectors.ts`; if it differs, adjust `buildSearchUrl` and its test together before moving on.

- [ ] **Step 1: Write the failing test**

`tests/unit/portals/naukri/search.test.ts`:

```ts
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import type { SearchFilters } from '../../../../src/core/types';
import {
  buildSearchUrl,
  ctcBucketsAtOrAbove,
  parseJobCards,
  parseSearchApiResponse,
  slugify,
} from '../../../../src/portals/naukri/search';
import { fixturePath, hasFixture, loadFixture, useBrowser } from '../../../helpers/browser';

const getPage = useBrowser();
const filters: SearchFilters = { keywords: ['react developer'], locations: ['Bengaluru', 'Remote'], maxPages: 2 };

describe('slugify', () => {
  it('lowercases and dashes', () => {
    expect(slugify('React  Developer / Node.js')).toBe('react-developer-node-js');
  });
});

describe('ctcBucketsAtOrAbove', () => {
  it('keeps buckets whose upper bound exceeds the minimum', () => {
    expect(ctcBucketsAtOrAbove(6)).toEqual(['6to10', '10to15', '15to25', '25to50', '50to75', '75to100', '100to500']);
    expect(ctcBucketsAtOrAbove(5)).toContain('3to6');
  });
});

describe('buildSearchUrl', () => {
  it('builds the slug path and query parameters', () => {
    const url = new URL(buildSearchUrl('react developer', { ...filters, experienceYears: 2, jobAgeDays: 7, salaryMinLpa: 6 }, 1));
    expect(url.origin).toBe('https://www.naukri.com');
    expect(url.pathname).toBe('/react-developer-jobs-in-bengaluru-remote');
    expect(url.searchParams.get('k')).toBe('react developer');
    expect(url.searchParams.get('l')).toBe('Bengaluru, Remote');
    expect(url.searchParams.get('experience')).toBe('2');
    expect(url.searchParams.get('jobAge')).toBe('7');
    expect(url.searchParams.getAll('ctcFilter')).toEqual(ctcBucketsAtOrAbove(6));
  });

  it('omits location and optional filters when absent and appends the page number', () => {
    const url = new URL(buildSearchUrl('node', { keywords: ['node'], locations: [], maxPages: 3 }, 2));
    expect(url.pathname).toBe('/node-jobs-2');
    expect(url.searchParams.has('l')).toBe(false);
    expect(url.searchParams.has('experience')).toBe(false);
    expect(url.searchParams.has('ctcFilter')).toBe(false);
  });
});

describe('parseSearchApiResponse', () => {
  it('maps the known shape and skips entries without an id', () => {
    const jobs = parseSearchApiResponse({
      jobDetails: [
        {
          jobId: 123,
          title: 'React Dev',
          companyName: 'Co',
          jdURL: '/job-listings-react-dev-co-123',
          placeholders: [
            { type: 'experience', label: '2-4 Yrs' },
            { type: 'salary', label: 'Not disclosed' },
            { type: 'location', label: 'Bengaluru' },
          ],
          createdDate: 1760000000000,
        },
        { title: 'No id', jdURL: '/x' },
      ],
    });
    expect(jobs).toEqual([
      {
        portal: 'naukri',
        id: '123',
        title: 'React Dev',
        company: 'Co',
        url: 'https://www.naukri.com/job-listings-react-dev-co-123',
        location: 'Bengaluru',
        experience: '2-4 Yrs',
        salary: 'Not disclosed',
        postedAt: new Date(1760000000000).toISOString(),
      },
    ]);
  });

  it('returns an empty list for junk', () => {
    expect(parseSearchApiResponse(null)).toEqual([]);
    expect(parseSearchApiResponse({ jobDetails: 'nope' })).toEqual([]);
  });

  it.skipIf(!hasFixture('search-api-1.json'))('parses the captured response', () => {
    const jobs = parseSearchApiResponse(JSON.parse(readFileSync(fixturePath('search-api-1.json'), 'utf8')));
    expect(jobs.length).toBeGreaterThan(0);
    for (const job of jobs) {
      expect(job.id).toMatch(/\S/);
      expect(job.title).toMatch(/\S/);
      expect(job.url).toMatch(/^https:\/\/www\.naukri\.com\//);
    }
    expect(new Set(jobs.map((j) => j.id)).size).toBe(jobs.length);
  });
});

describe('parseJobCards', () => {
  it.skipIf(!hasFixture('search-results.html'))('reads cards from the captured results page', async () => {
    await loadFixture(getPage(), 'search-results.html');
    const jobs = await parseJobCards(getPage());
    expect(jobs.length).toBeGreaterThan(0);
    for (const job of jobs) {
      expect(job.id).toMatch(/^\d+$/);
      expect(job.title).toMatch(/\S/);
      expect(job.url).toMatch(/^https?:\/\//);
    }
  });

  it('returns an empty list when there are no cards', async () => {
    await getPage().setContent('<html><body><p>No jobs</p></body></html>');
    expect(await parseJobCards(getPage())).toEqual([]);
  });
});
```

- [ ] **Step 2: Run the test to verify it fails**

Run: `npx vitest run tests/unit/portals/naukri/search.test.ts`
Expected: FAIL, cannot find module `search`.

- [ ] **Step 3: Create src/portals/naukri/search.ts**

```ts
import type { Page } from 'playwright';
import type { Logger } from '../../core/logger';
import type { JobRef, SearchFilters } from '../../core/types';
import { NAUKRI_URLS, SELECTORS } from './selectors';

export interface SearchOptions {
  captureTimeoutMs?: number;
  log?: Logger;
}

export const CTC_BUCKETS = ['0to3', '3to6', '6to10', '10to15', '15to25', '25to50', '50to75', '75to100', '100to500'] as const;

export function slugify(text: string): string {
  return text
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '');
}

export function ctcBucketsAtOrAbove(minLpa: number): string[] {
  return CTC_BUCKETS.filter((bucket) => Number(bucket.split('to')[1]) > minLpa);
}

export function buildSearchUrl(keyword: string, filters: SearchFilters, pageNo: number): string {
  const keywordSlug = slugify(keyword);
  const locationSlug = filters.locations.map(slugify).filter(Boolean).join('-');
  let path = locationSlug ? `/${keywordSlug}-jobs-in-${locationSlug}` : `/${keywordSlug}-jobs`;
  if (pageNo > 1) path += `-${pageNo}`;

  const params = new URLSearchParams();
  params.set('k', keyword);
  if (filters.locations.length) params.set('l', filters.locations.join(', '));
  if (filters.experienceYears !== undefined) params.set('experience', String(filters.experienceYears));
  if (filters.jobAgeDays !== undefined) params.set('jobAge', String(filters.jobAgeDays));
  if (filters.salaryMinLpa !== undefined) {
    for (const bucket of ctcBucketsAtOrAbove(filters.salaryMinLpa)) params.append('ctcFilter', bucket);
  }
  return `https://www.naukri.com${path}?${params.toString()}`;
}

interface SearchApiJob {
  jobId?: string | number;
  title?: string;
  companyName?: string;
  jdURL?: string;
  placeholders?: Array<{ type?: string; label?: string }>;
  createdDate?: number;
}

export function parseSearchApiResponse(body: unknown): JobRef[] {
  const details = (body as { jobDetails?: unknown } | null)?.jobDetails;
  if (!Array.isArray(details)) return [];
  const jobs: JobRef[] = [];
  for (const raw of details as SearchApiJob[]) {
    const id = raw?.jobId === undefined || raw.jobId === null ? undefined : String(raw.jobId);
    if (!id || !raw.title || !raw.jdURL) continue;
    const placeholder = (type: string) => raw.placeholders?.find((p) => p.type === type)?.label;
    jobs.push({
      portal: 'naukri',
      id,
      title: raw.title,
      company: raw.companyName ?? 'Unknown',
      url: raw.jdURL.startsWith('http') ? raw.jdURL : `https://www.naukri.com${raw.jdURL.startsWith('/') ? '' : '/'}${raw.jdURL}`,
      location: placeholder('location'),
      experience: placeholder('experience'),
      salary: placeholder('salary'),
      postedAt: typeof raw.createdDate === 'number' ? new Date(raw.createdDate).toISOString() : undefined,
    });
  }
  return jobs;
}

export async function parseJobCards(page: Page): Promise<JobRef[]> {
  return page.evaluate((sel) => {
    const text = (root: Element, selector: string) => root.querySelector(selector)?.textContent?.trim() || undefined;
    const out: Array<{
      portal: 'naukri';
      id: string;
      title: string;
      company: string;
      url: string;
      location?: string;
      experience?: string;
      salary?: string;
    }> = [];
    for (const card of Array.from(document.querySelectorAll(sel.jobCard))) {
      const link = card.querySelector<HTMLAnchorElement>(sel.jobCardTitle);
      const href = link?.getAttribute('href') ?? '';
      const id = card.getAttribute('data-job-id') ?? href.match(/-(\d+)(?:\?|$)/)?.[1];
      if (!link || !id) continue;
      out.push({
        portal: 'naukri',
        id,
        title: link.textContent?.trim() ?? '',
        company: text(card, sel.jobCardCompany) ?? 'Unknown',
        url: href.startsWith('http') ? href : `https://www.naukri.com${href}`,
        location: text(card, sel.jobCardLocation),
        experience: text(card, sel.jobCardExperience),
        salary: text(card, sel.jobCardSalary),
      });
    }
    return out;
  }, SELECTORS);
}

export async function loadSearchPage(page: Page, url: string, options: SearchOptions = {}): Promise<JobRef[]> {
  const capture = page
    .waitForResponse((r) => r.url().includes(NAUKRI_URLS.searchApiPath) && r.status() === 200, {
      timeout: options.captureTimeoutMs ?? 15000,
    })
    .then(async (response) => parseSearchApiResponse(await response.json()))
    .catch(() => undefined);

  await page.goto(url, { waitUntil: 'domcontentloaded' });
  const fromApi = await capture;
  if (fromApi) {
    options.log?.debug(`naukri: search api returned ${fromApi.length} jobs`);
    return fromApi;
  }

  options.log?.debug('naukri: search api capture missed, reading result cards from the DOM');
  await page
    .locator(SELECTORS.jobCard)
    .first()
    .waitFor({ timeout: 10000 })
    .catch(() => {});
  return parseJobCards(page);
}

export async function* searchJobs(page: Page, filters: SearchFilters, options: SearchOptions = {}): AsyncGenerator<JobRef> {
  const seen = new Set<string>();
  for (const keyword of filters.keywords) {
    for (let pageNo = 1; pageNo <= filters.maxPages; pageNo += 1) {
      const url = buildSearchUrl(keyword, filters, pageNo);
      options.log?.info(`naukri: searching "${keyword}" page ${pageNo}`);
      const jobs = await loadSearchPage(page, url, options);
      if (jobs.length === 0) {
        options.log?.info(`naukri: no results for "${keyword}" on page ${pageNo}`);
        break;
      }
      for (const job of jobs) {
        if (seen.has(job.id)) continue;
        seen.add(job.id);
        yield job;
      }
    }
  }
}
```

- [ ] **Step 4: Run the test to verify it passes**

Run: `npx vitest run tests/unit/portals/naukri/search.test.ts`
Expected: PASS. If the captured-response test fails, the API shape differs from the hypothesis: open `search-api-1.json`, find the fields that carry id, title, company, URL, and placeholders, and adjust `parseSearchApiResponse` and the synthetic test together.

- [ ] **Step 5: Typecheck and commit**

```bash
npm run typecheck
git add src/portals/naukri/search.ts tests/unit/portals/naukri/search.test.ts
git commit -m "feat: add naukri search with api capture and dom fallback"
```

---

### Task 7: Questionnaire drawer

**Files:**
- Create: `src/portals/naukri/questionnaire.ts`
- Test: `tests/unit/portals/naukri/questionnaire.test.ts`

**Interfaces:**
- Consumes: `SELECTORS`, `BEHAVIOUR`, `questionKey`, `Question`, `Answer`, `JobRef`, `QuestionAnswerer`, `QaPair`, `Logger`, `isApplySuccessVisible`.
- Produces:

```ts
type Widget = 'radio' | 'checkbox' | 'select' | 'date' | 'text'
interface DrawerRead { question: Question; widget: Widget; botMessageCount: number }
type DrawerState = 'success' | 'closed' | 'question' | 'pending'
readCurrentQuestion(page: Page): Promise<DrawerRead | undefined>
fillAnswer(page: Page, read: DrawerRead, answer: Answer): Promise<void>
submitAnswer(page: Page): Promise<void>
drawerState(page: Page): Promise<DrawerState>
type QuestionnaireEnd = 'success' | 'drawer_closed' | 'dry_run' | 'skip_job' | 'stop_run' | 'unanswered' | 'fill_not_accepted' | 'timeout'
interface QuestionnaireResult { end: QuestionnaireEnd; qa: QaPair[] }
runQuestionnaire(page: Page, options: { answer: QuestionAnswerer; job: JobRef; dryRun: boolean; stepTimeoutMs?: number; log?: Logger }): Promise<QuestionnaireResult>
```

- [ ] **Step 1: Write the failing test**

`tests/unit/portals/naukri/questionnaire.test.ts`:

```ts
import { describe, expect, it } from 'vitest';
import type { Question, QuestionAnswerer } from '../../../../src/core/types';
import {
  drawerState,
  fillAnswer,
  readCurrentQuestion,
  runQuestionnaire,
} from '../../../../src/portals/naukri/questionnaire';
import { SELECTORS } from '../../../../src/portals/naukri/selectors';
import { hasFixture, loadFixture, useBrowser } from '../../../helpers/browser';

const getPage = useBrowser();
const job = { portal: 'naukri' as const, id: '1', title: 'Dev', company: 'Co', url: 'https://x' };

describe('readCurrentQuestion', () => {
  it('returns undefined when there is no drawer', async () => {
    await getPage().setContent('<html><body></body></html>');
    expect(await readCurrentQuestion(getPage())).toBeUndefined();
  });

  it.skipIf(!hasFixture('drawer-single.html'))('reads a radio question as single', async () => {
    await loadFixture(getPage(), 'drawer-single.html');
    const read = await readCurrentQuestion(getPage());
    expect(read?.widget).toBe('radio');
    expect(read?.question.type).toBe('single');
    expect(read?.question.text).toMatch(/\S/);
    expect(read?.question.options?.length).toBeGreaterThan(1);
    expect(read?.question.key).toMatch(/^[0-9a-f]{40}$/);
    expect(read?.botMessageCount).toBeGreaterThan(0);
  });

  it.skipIf(!hasFixture('drawer-multi.html'))('reads a checkbox question as multi', async () => {
    await loadFixture(getPage(), 'drawer-multi.html');
    const read = await readCurrentQuestion(getPage());
    expect(read?.widget).toBe('checkbox');
    expect(read?.question.type).toBe('multi');
    expect(read?.question.options?.length).toBeGreaterThan(1);
  });

  it.skipIf(!hasFixture('drawer-text.html'))('reads a contenteditable question as text or number', async () => {
    await loadFixture(getPage(), 'drawer-text.html');
    const read = await readCurrentQuestion(getPage());
    expect(read?.widget).toBe('text');
    expect(['text', 'number']).toContain(read?.question.type);
    expect(read?.question.options).toBeUndefined();
  });

  it.skipIf(!hasFixture('drawer-select.html'))('reads a dropdown question as select', async () => {
    await loadFixture(getPage(), 'drawer-select.html');
    const read = await readCurrentQuestion(getPage());
    expect(read?.widget).toBe('select');
    expect(read?.question.options?.length).toBeGreaterThan(1);
  });

  it.skipIf(!hasFixture('drawer-date.html'))('reads a date question with the configured format', async () => {
    await loadFixture(getPage(), 'drawer-date.html');
    const read = await readCurrentQuestion(getPage());
    expect(read?.widget).toBe('date');
    expect(read?.question.dateFormat).toMatch(/[DMY]/);
  });
});

describe('fillAnswer', () => {
  it.skipIf(!hasFixture('drawer-single.html'))('selects the chosen radio option', async () => {
    const page = getPage();
    await loadFixture(page, 'drawer-single.html');
    const read = (await readCurrentQuestion(page))!;
    await fillAnswer(page, read, { optionIndexes: [1], source: 'rule' });
    const inputs = page.locator(SELECTORS.drawer).first().locator('input[type="radio"]');
    if ((await inputs.count()) > 1) expect(await inputs.nth(1).isChecked()).toBe(true);
  });

  it.skipIf(!hasFixture('drawer-text.html'))('types into the text box', async () => {
    const page = getPage();
    await loadFixture(page, 'drawer-text.html');
    const read = (await readCurrentQuestion(page))!;
    await fillAnswer(page, read, { text: '30 days', source: 'rule' });
    const box = page.locator(SELECTORS.drawer).first().locator(SELECTORS.textInput).first();
    expect((await box.innerText()).trim()).toBe('30 days');
  });
});

describe('drawerState', () => {
  it('is closed without a drawer', async () => {
    await getPage().setContent('<html><body></body></html>');
    expect(await drawerState(getPage())).toBe('closed');
  });

  it.skipIf(!hasFixture('drawer-single.html'))('is question when a widget is visible', async () => {
    await loadFixture(getPage(), 'drawer-single.html');
    expect(await drawerState(getPage())).toBe('question');
  });

  it.skipIf(!hasFixture('apply-success.html'))('is success on the success page', async () => {
    await loadFixture(getPage(), 'apply-success.html');
    expect(await drawerState(getPage())).toBe('success');
  });
});

describe('runQuestionnaire', () => {
  it.skipIf(!hasFixture('drawer-single.html'))('in dry run, answers the first question without submitting', async () => {
    const page = getPage();
    await loadFixture(page, 'drawer-single.html');
    const asked: Question[] = [];
    const answer: QuestionAnswerer = async (q) => {
      asked.push(q);
      return { kind: 'answer', answer: { optionIndexes: [0], source: 'rule' } };
    };
    const result = await runQuestionnaire(page, { answer, job, dryRun: true, stepTimeoutMs: 2000 });
    expect(result.end).toBe('dry_run');
    expect(asked).toHaveLength(1);
    expect(result.qa).toHaveLength(1);
  });

  it.skipIf(!hasFixture('drawer-single.html'))('ends with skip_job and stop_run from the answerer', async () => {
    const page = getPage();
    await loadFixture(page, 'drawer-single.html');
    expect((await runQuestionnaire(page, { answer: async () => ({ kind: 'skip_job' }), job, dryRun: false, stepTimeoutMs: 2000 })).end).toBe('skip_job');
    await loadFixture(page, 'drawer-single.html');
    expect((await runQuestionnaire(page, { answer: async () => ({ kind: 'stop_run' }), job, dryRun: false, stepTimeoutMs: 2000 })).end).toBe('stop_run');
  });

  it.skipIf(!hasFixture('drawer-single.html'))('ends with unanswered when no tier answers', async () => {
    const page = getPage();
    await loadFixture(page, 'drawer-single.html');
    const result = await runQuestionnaire(page, { answer: async () => ({ kind: 'unanswered' }), job, dryRun: false, stepTimeoutMs: 2000 });
    expect(result.end).toBe('unanswered');
  });

  it.skipIf(!hasFixture('drawer-single.html'))('reports fill_not_accepted when the drawer never advances', async () => {
    const page = getPage();
    await loadFixture(page, 'drawer-single.html');
    const answer: QuestionAnswerer = async () => ({ kind: 'answer', answer: { optionIndexes: [0], source: 'rule' } });
    const result = await runQuestionnaire(page, { answer, job, dryRun: false, stepTimeoutMs: 1000 });
    expect(result.end).toBe('fill_not_accepted');
    expect(result.qa).toHaveLength(1);
  });

  it('times out when nothing appears', async () => {
    const page = getPage();
    await page.setContent('<html><body><div class="chatbot_Drawer">loading</div></body></html>');
    const result = await runQuestionnaire(page, { answer: async () => ({ kind: 'unanswered' }), job, dryRun: false, stepTimeoutMs: 800 });
    expect(['timeout', 'drawer_closed']).toContain(result.end);
  });
});
```

- [ ] **Step 2: Run the test to verify it fails**

Run: `npx vitest run tests/unit/portals/naukri/questionnaire.test.ts`
Expected: FAIL, cannot find module `questionnaire`.

- [ ] **Step 3: Create src/portals/naukri/questionnaire.ts**

```ts
import type { Locator, Page } from 'playwright';
import type { Logger } from '../../core/logger';
import { questionKey } from '../../core/question-key';
import type { Answer, JobRef, Question, QuestionAnswerer, QuestionType } from '../../core/types';
import type { QaPair } from '../portal';
import { isApplySuccessVisible } from './page-state';
import { BEHAVIOUR, SELECTORS } from './selectors';

export type Widget = 'radio' | 'checkbox' | 'select' | 'date' | 'text';

export interface DrawerRead {
  question: Question;
  widget: Widget;
  botMessageCount: number;
}

export type DrawerState = 'success' | 'closed' | 'question' | 'pending';

export type QuestionnaireEnd =
  | 'success'
  | 'drawer_closed'
  | 'dry_run'
  | 'skip_job'
  | 'stop_run'
  | 'unanswered'
  | 'fill_not_accepted'
  | 'timeout';

export interface QuestionnaireResult {
  end: QuestionnaireEnd;
  qa: QaPair[];
}

export interface QuestionnaireOptions {
  answer: QuestionAnswerer;
  job: JobRef;
  dryRun: boolean;
  stepTimeoutMs?: number;
  log?: Logger;
}

const MAX_QUESTIONS_PER_JOB = 25;
const POLL_INTERVAL_MS = 400;
const NUMBER_HINT = /\b(years?|yrs|ctc|salary|lakhs?|lpa|amount|how many|number|digits?)\b/i;

function drawer(page: Page): Locator {
  return page.locator(SELECTORS.drawer).first();
}

async function visible(locator: Locator): Promise<boolean> {
  return locator.isVisible().catch(() => false);
}

async function cleanTexts(locator: Locator): Promise<string[]> {
  const texts = await locator.allInnerTexts().catch(() => [] as string[]);
  return texts.map((t) => t.replace(/\s+/g, ' ').trim()).filter(Boolean);
}

async function readDropdownOptions(root: Locator, select: Locator): Promise<string[]> {
  const tag = await select.evaluate((el) => el.tagName.toLowerCase()).catch(() => '');
  if (tag === 'select') {
    const options = await cleanTexts(select.locator('option'));
    return options.filter((o) => !/^select/i.test(o));
  }
  await select.click().catch(() => {});
  const options = await cleanTexts(root.locator(SELECTORS.dropdownOption));
  await select.page().keyboard.press('Escape').catch(() => {});
  return options;
}

function build(text: string, type: QuestionType, widget: Widget, botMessageCount: number, options?: string[], dateFormat?: string): DrawerRead {
  return {
    question: { key: questionKey(text, type, options), text, type, options, required: true, dateFormat },
    widget,
    botMessageCount,
  };
}

export async function readCurrentQuestion(page: Page): Promise<DrawerRead | undefined> {
  const root = drawer(page);
  if (!(await visible(root))) return undefined;
  const messages = root.locator(SELECTORS.botMessage);
  const count = await messages.count();
  if (count === 0) return undefined;
  const text = (await messages.nth(count - 1).innerText().catch(() => '')).replace(/\s+/g, ' ').trim();
  if (!text) return undefined;

  const radios = await cleanTexts(root.locator(SELECTORS.radioOption));
  if (radios.length) return build(text, 'single', 'radio', count, radios);

  const checkboxes = await cleanTexts(root.locator(SELECTORS.checkboxOption));
  if (checkboxes.length) return build(text, 'multi', 'checkbox', count, checkboxes);

  const select = root.locator(SELECTORS.dropdown).first();
  if (await visible(select)) {
    const options = await readDropdownOptions(root, select);
    if (options.length) return build(text, 'select', 'select', count, options);
  }

  if (await visible(root.locator(SELECTORS.datePicker).first())) {
    return build(text, 'date', 'date', count, undefined, BEHAVIOUR.dateFormat);
  }

  if (await visible(root.locator(SELECTORS.textInput).first())) {
    return build(text, NUMBER_HINT.test(text) ? 'number' : 'text', 'text', count);
  }

  return undefined;
}

export async function fillAnswer(page: Page, read: DrawerRead, answer: Answer): Promise<void> {
  const root = drawer(page);
  switch (read.widget) {
    case 'radio':
    case 'checkbox': {
      const options = root.locator(read.widget === 'radio' ? SELECTORS.radioOption : SELECTORS.checkboxOption);
      for (const index of answer.optionIndexes ?? []) {
        await options.nth(index).click();
        await page.waitForTimeout(150);
      }
      return;
    }
    case 'select': {
      const select = root.locator(SELECTORS.dropdown).first();
      const index = answer.optionIndexes?.[0] ?? 0;
      const tag = await select.evaluate((el) => el.tagName.toLowerCase()).catch(() => '');
      if (tag === 'select') {
        const values = await select.locator('option').allInnerTexts();
        const offset = values.findIndex((v) => !/^select/i.test(v.trim()));
        await select.selectOption({ index: index + Math.max(0, offset) });
      } else {
        await select.click();
        await root.locator(SELECTORS.dropdownOption).nth(index).click();
      }
      return;
    }
    case 'date':
    case 'text': {
      const input = root.locator(read.widget === 'date' ? SELECTORS.datePicker : SELECTORS.textInput).first();
      await input.click();
      await input.fill('');
      await input.pressSequentially(answer.text ?? '', { delay: 15 });
      return;
    }
  }
}

export async function submitAnswer(page: Page): Promise<void> {
  const root = drawer(page);
  const save = root.locator(SELECTORS.saveButton).first();
  if (await visible(save)) {
    await save.click();
    return;
  }
  const send = root.locator(SELECTORS.sendButton).first();
  if (await visible(send)) {
    await send.click();
    return;
  }
  await page.keyboard.press('Enter');
}

async function hasVisibleWidget(root: Locator): Promise<boolean> {
  for (const selector of [SELECTORS.radioOption, SELECTORS.checkboxOption, SELECTORS.dropdown, SELECTORS.datePicker, SELECTORS.textInput]) {
    if (await visible(root.locator(selector).first())) return true;
  }
  return false;
}

export async function drawerState(page: Page): Promise<DrawerState> {
  if (await isApplySuccessVisible(page)) return 'success';
  const root = drawer(page);
  if (!(await visible(root))) return 'closed';
  if (await hasVisibleWidget(root)) return 'question';
  return 'pending';
}

async function waitForState(page: Page, timeoutMs: number, accept: (state: DrawerState) => boolean): Promise<DrawerState | 'timeout'> {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const state = await drawerState(page);
    if (accept(state)) return state;
    if (Date.now() >= deadline) return 'timeout';
    await page.waitForTimeout(POLL_INTERVAL_MS);
  }
}

/** After a submit: resolves when the drawer advanced, closed, or succeeded. */
async function waitForProgress(page: Page, previousCount: number, timeoutMs: number): Promise<'advanced' | 'closed' | 'success' | 'timeout'> {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    if (await isApplySuccessVisible(page)) return 'success';
    const root = drawer(page);
    if (!(await visible(root))) return 'closed';
    const count = await root.locator(SELECTORS.botMessage).count();
    if (count > previousCount) return 'advanced';
    if (Date.now() >= deadline) return 'timeout';
    await page.waitForTimeout(POLL_INTERVAL_MS);
  }
}

async function confirmClosed(page: Page, qa: QaPair[], timeoutMs: number): Promise<QuestionnaireResult> {
  const state = await waitForState(page, timeoutMs, (s) => s === 'success' || s === 'question');
  if (state === 'success') return { end: 'success', qa };
  if (state === 'question') return { end: 'timeout', qa };
  return { end: 'drawer_closed', qa };
}

export async function runQuestionnaire(page: Page, options: QuestionnaireOptions): Promise<QuestionnaireResult> {
  const timeoutMs = options.stepTimeoutMs ?? 15000;
  const qa: QaPair[] = [];

  for (let step = 0; step < MAX_QUESTIONS_PER_JOB; step += 1) {
    const state = await waitForState(page, timeoutMs, (s) => s !== 'pending');
    if (state === 'success') return { end: 'success', qa };
    if (state === 'closed') return confirmClosed(page, qa, Math.min(timeoutMs, 3000));
    if (state === 'timeout') return { end: 'timeout', qa };

    const read = await readCurrentQuestion(page);
    if (!read) return { end: 'timeout', qa };
    options.log?.debug(`naukri: question (${read.question.type}): ${read.question.text}`);

    const result = await options.answer(read.question, { job: options.job });
    if (result.kind === 'skip_job') return { end: 'skip_job', qa };
    if (result.kind === 'stop_run') return { end: 'stop_run', qa };
    if (result.kind === 'unanswered') return { end: 'unanswered', qa };

    qa.push({ question: read.question, answer: result.answer });
    await fillAnswer(page, read, result.answer);
    if (options.dryRun) return { end: 'dry_run', qa };

    await submitAnswer(page);
    let progress = await waitForProgress(page, read.botMessageCount, timeoutMs);
    if (progress === 'timeout') {
      options.log?.warn('naukri: the drawer did not accept the answer, retrying the fill once');
      await fillAnswer(page, read, result.answer);
      await submitAnswer(page);
      progress = await waitForProgress(page, read.botMessageCount, timeoutMs);
      if (progress === 'timeout') return { end: 'fill_not_accepted', qa };
    }
    if (progress === 'success') return { end: 'success', qa };
    if (progress === 'closed') return confirmClosed(page, qa, Math.min(timeoutMs, 3000));
  }
  return { end: 'timeout', qa };
}
```

- [ ] **Step 4: Run the test to verify it passes**

Run: `npx vitest run tests/unit/portals/naukri/questionnaire.test.ts`
Expected: PASS, fixture tests skipped only where the fixture is absent. A failing fixture test means a selector value in `selectors.ts` does not match that fixture; fix the value.

- [ ] **Step 5: Typecheck and commit**

```bash
npm run typecheck
git add src/portals/naukri/questionnaire.ts tests/unit/portals/naukri/questionnaire.test.ts
git commit -m "feat: drive the naukri questionnaire drawer"
```

---

### Task 8: Apply one job

**Files:**
- Create: `src/portals/naukri/apply.ts`
- Test: `tests/unit/portals/naukri/apply.test.ts`

**Interfaces:**
- Consumes: `detectJobPageState`, `isLoginRedirect` (Task 5), `runQuestionnaire`, `QuestionnaireResult` (Task 7), `SELECTORS`, `BEHAVIOUR`, `ApplyOutcome`, `JobRef`, `QuestionAnswerer`, `Logger`.
- Produces:

```ts
class SessionLostError extends Error {}
interface ApplyOptions { answer: QuestionAnswerer; dryRun: boolean; screenshotDir: string; runId: string; log?: Logger; stepTimeoutMs?: number }
outcomeFromQuestionnaire(result: QuestionnaireResult): ApplyOutcome
captureScreenshot(page: Page, dir: string, fileName: string): Promise<string | undefined>
applyToJob(page: Page, job: JobRef, options: ApplyOptions): Promise<ApplyOutcome>   // throws SessionLostError when Naukri redirects to login
```

- [ ] **Step 1: Write the failing test**

`tests/unit/portals/naukri/apply.test.ts`:

```ts
import { mkdtemp, readdir, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { QuestionAnswerer } from '../../../../src/core/types';
import { applyToJob, captureScreenshot, outcomeFromQuestionnaire } from '../../../../src/portals/naukri/apply';
import { fixtureFileUrl, hasFixture, useBrowser } from '../../../helpers/browser';

const getPage = useBrowser();
const answer: QuestionAnswerer = async () => ({ kind: 'unanswered' });
let dir: string;
beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), 'jaa-shots-'));
});
afterEach(async () => {
  await rm(dir, { recursive: true, force: true });
});

const qa = [{ question: { key: 'k', text: 'Q?', type: 'text' as const, required: true }, answer: { text: 'A', source: 'rule' as const } }];

describe('outcomeFromQuestionnaire', () => {
  it('maps every questionnaire end to an outcome', () => {
    expect(outcomeFromQuestionnaire({ end: 'success', qa })).toEqual({ status: 'applied', qa });
    expect(outcomeFromQuestionnaire({ end: 'dry_run', qa })).toEqual({ status: 'skipped', reason: 'dry_run', qa });
    expect(outcomeFromQuestionnaire({ end: 'skip_job', qa })).toEqual({ status: 'skipped', reason: 'skipped_by_user', qa });
    expect(outcomeFromQuestionnaire({ end: 'stop_run', qa })).toEqual({ status: 'skipped', reason: 'stopped_by_user', qa, stopRequested: true });
    expect(outcomeFromQuestionnaire({ end: 'unanswered', qa })).toEqual({ status: 'failed', reason: 'unanswered_question', qa });
    expect(outcomeFromQuestionnaire({ end: 'fill_not_accepted', qa })).toEqual({ status: 'failed', reason: 'fill_not_accepted', qa });
    expect(outcomeFromQuestionnaire({ end: 'drawer_closed', qa })).toEqual({ status: 'failed', reason: 'no_outcome', qa });
    expect(outcomeFromQuestionnaire({ end: 'timeout', qa })).toEqual({ status: 'failed', reason: 'no_outcome', qa });
  });
});

describe('captureScreenshot', () => {
  it('writes a png and returns the relative path', async () => {
    const page = getPage();
    await page.setContent('<html><body><h1>hi</h1></body></html>');
    const rel = await captureScreenshot(page, dir, 'run-1.png');
    expect(rel).toBe('screenshots/run-1.png');
    expect(await readdir(dir)).toEqual(['run-1.png']);
  });
});

describe('applyToJob', () => {
  it('skips a page without an apply button and resets the tab', async () => {
    const page = getPage();
    await page.setContent('<html><body><p>nothing</p></body></html>');
    const dataUrl = 'data:text/html,<html><body><p>no button here</p></body></html>';
    const job = { portal: 'naukri' as const, id: '7', title: 'Dev', company: 'Co', url: dataUrl };
    const outcome = await applyToJob(page, job, { answer, dryRun: false, screenshotDir: dir, runId: 'r', stepTimeoutMs: 500 });
    expect(outcome).toEqual({ status: 'skipped', reason: 'no_apply_button', qa: [] });
    expect(page.url()).toBe('about:blank');
  });

  it.skipIf(!hasFixture('job-external.html'))('skips an external apply', async () => {
    const job = { portal: 'naukri' as const, id: '8', title: 'Dev', company: 'Co', url: fixtureFileUrl('job-external.html') };
    const outcome = await applyToJob(getPage(), job, { answer, dryRun: false, screenshotDir: dir, runId: 'r', stepTimeoutMs: 500 });
    expect(outcome).toMatchObject({ status: 'skipped', reason: 'external_apply' });
  });

  it.skipIf(!hasFixture('job-already-applied.html'))('skips an already applied job', async () => {
    const job = { portal: 'naukri' as const, id: '9', title: 'Dev', company: 'Co', url: fixtureFileUrl('job-already-applied.html') };
    const outcome = await applyToJob(getPage(), job, { answer, dryRun: false, screenshotDir: dir, runId: 'r', stepTimeoutMs: 500 });
    expect(outcome).toMatchObject({ status: 'skipped', reason: 'already_applied' });
  });

  it('records a failure with a screenshot when navigation fails', async () => {
    const job = { portal: 'naukri' as const, id: '10', title: 'Dev', company: 'Co', url: 'http://127.0.0.1:1/unreachable' };
    const outcome = await applyToJob(getPage(), job, { answer, dryRun: false, screenshotDir: dir, runId: 'r', stepTimeoutMs: 500 });
    expect(outcome.status).toBe('failed');
    expect(outcome.reason).toMatch(/^error:/);
    expect(outcome.screenshot).toBe('screenshots/r-10.png');
  });
});
```

- [ ] **Step 2: Run the test to verify it fails**

Run: `npx vitest run tests/unit/portals/naukri/apply.test.ts`
Expected: FAIL, cannot find module `apply`.

- [ ] **Step 3: Create src/portals/naukri/apply.ts**

```ts
import { mkdir } from 'node:fs/promises';
import { join } from 'node:path';
import type { Page } from 'playwright';
import type { Logger } from '../../core/logger';
import type { JobRef, QuestionAnswerer } from '../../core/types';
import type { ApplyOutcome } from '../portal';
import { detectJobPageState, isLoginRedirect } from './page-state';
import { runQuestionnaire, type QuestionnaireResult } from './questionnaire';
import { BEHAVIOUR, SELECTORS } from './selectors';

export class SessionLostError extends Error {
  constructor() {
    super('naukri redirected to the login page');
    this.name = 'SessionLostError';
  }
}

export interface ApplyOptions {
  answer: QuestionAnswerer;
  dryRun: boolean;
  screenshotDir: string;
  runId: string;
  log?: Logger;
  stepTimeoutMs?: number;
}

export function outcomeFromQuestionnaire(result: QuestionnaireResult): ApplyOutcome {
  const { qa } = result;
  switch (result.end) {
    case 'success':
      return { status: 'applied', qa };
    case 'dry_run':
      return { status: 'skipped', reason: 'dry_run', qa };
    case 'skip_job':
      return { status: 'skipped', reason: 'skipped_by_user', qa };
    case 'stop_run':
      return { status: 'skipped', reason: 'stopped_by_user', qa, stopRequested: true };
    case 'unanswered':
      return { status: 'failed', reason: 'unanswered_question', qa };
    case 'fill_not_accepted':
      return { status: 'failed', reason: 'fill_not_accepted', qa };
    case 'drawer_closed':
    case 'timeout':
      return { status: 'failed', reason: 'no_outcome', qa };
  }
}

export async function captureScreenshot(page: Page, dir: string, fileName: string): Promise<string | undefined> {
  try {
    await mkdir(dir, { recursive: true });
    await page.screenshot({ path: join(dir, fileName), fullPage: false });
    return `screenshots/${fileName}`;
  } catch {
    return undefined;
  }
}

export async function applyToJob(page: Page, job: JobRef, options: ApplyOptions): Promise<ApplyOutcome> {
  const shotName = `${options.runId}-${job.id}.png`;
  try {
    await page.goto(job.url, { waitUntil: 'domcontentloaded', timeout: 30000 });
    if (isLoginRedirect(page.url())) throw new SessionLostError();
    await page
      .locator(SELECTORS.applyButton)
      .first()
      .waitFor({ timeout: Math.min(options.stepTimeoutMs ?? 15000, 10000) })
      .catch(() => {});

    const state = await detectJobPageState(page);
    if (state !== 'can_apply') return { status: 'skipped', reason: state, qa: [] };

    if (options.dryRun && BEHAVIOUR.applyClickSubmitsImmediately) {
      options.log?.info(`naukri: dry run, would click Apply on ${job.id}`);
      return { status: 'skipped', reason: 'dry_run', qa: [] };
    }

    await page.locator(SELECTORS.applyButton).first().click();
    const result = await runQuestionnaire(page, {
      answer: options.answer,
      job,
      dryRun: options.dryRun,
      stepTimeoutMs: options.stepTimeoutMs,
      log: options.log,
    });
    const outcome = outcomeFromQuestionnaire(result);
    if (outcome.status === 'failed') outcome.screenshot = await captureScreenshot(page, options.screenshotDir, shotName);
    return outcome;
  } catch (err) {
    if (err instanceof SessionLostError) throw err;
    const screenshot = await captureScreenshot(page, options.screenshotDir, shotName);
    return { status: 'failed', reason: `error: ${err instanceof Error ? err.message : String(err)}`, qa: [], screenshot };
  } finally {
    await page.goto('about:blank').catch(() => {});
  }
}
```

- [ ] **Step 4: Run the test to verify it passes**

Run: `npx vitest run tests/unit/portals/naukri/apply.test.ts`
Expected: PASS (7 tests, fixture ones skipped if absent).

- [ ] **Step 5: Typecheck and commit**

```bash
npm run typecheck
git add src/portals/naukri/apply.ts tests/unit/portals/naukri/apply.test.ts
git commit -m "feat: apply to one naukri job with outcome mapping and screenshots"
```

---

### Task 9: NaukriPortal, apply and check-login commands

**Files:**
- Create: `src/portals/naukri/naukri-portal.ts`, `src/commands/apply.ts`, `src/commands/check-login.ts`
- Modify: `src/cli.ts` (register `apply` and `check-login`)
- Test: `tests/unit/portals/naukri/naukri-portal.test.ts`

**Interfaces:**
- Consumes: everything above plus plan 1's `AnswerService`, `RuleAnswerer`, `CacheAnswerer`, `AiAnswerer`, `HumanAnswerer`, `ProviderChain`, `OpenAiCompatibleClient`, `ProviderStateStore`, `ApplicationStore`, `QaStore`, `loadConfig`, `loadProfile`, `renderProfileForPrompt`, `createLogger`.
- Produces: `class NaukriPortal implements Portal { constructor(deps: { config: Config; log: Logger; waitForEnter: (message: string) => Promise<void>; launch?: typeof launchNaukri }) }`, command modules exporting `run()`.

- [ ] **Step 1: Write the failing portal test**

`tests/unit/portals/naukri/naukri-portal.test.ts`:

```ts
import { describe, expect, it } from 'vitest';
import { parseConfig } from '../../../../src/config/env';
import { createLogger } from '../../../../src/core/logger';
import { NaukriPortal } from '../../../../src/portals/naukri/naukri-portal';

const silent = createLogger('error', { debug() {}, info() {}, warn() {}, error() {} });
const config = parseConfig({ NAUKRI_KEYWORDS: 'dev', AI_PROVIDERS: 'groq', AI_GROQ_API_KEY: 'k', AI_GROQ_MODEL: 'm', DATA_DIR: './data-test' });

describe('NaukriPortal', () => {
  it('refuses to search or apply before ensureLoggedIn', async () => {
    const portal = new NaukriPortal({ config, log: silent, waitForEnter: async () => {} });
    await expect(async () => {
      for await (const _ of portal.search(config.naukri.filters)) break;
    }).rejects.toThrowError(/ensureLoggedIn/);
    const job = { portal: 'naukri' as const, id: '1', title: 'Dev', company: 'Co', url: 'https://x' };
    await expect(portal.apply(job, async () => ({ kind: 'unanswered' }), { runId: 'r' })).rejects.toThrowError(/ensureLoggedIn/);
  });

  it('derives the browser profile and screenshot paths from the data dir', () => {
    const portal = new NaukriPortal({ config, log: silent, waitForEnter: async () => {} });
    expect(portal.paths.userDataDir.replace(/\\/g, '/')).toMatch(/data-test\/browser-profile$/);
    expect(portal.paths.screenshotDir.replace(/\\/g, '/')).toMatch(/data-test\/screenshots$/);
  });

  it('closes quietly when never launched', async () => {
    const portal = new NaukriPortal({ config, log: silent, waitForEnter: async () => {} });
    await expect(portal.close()).resolves.toBeUndefined();
  });
});
```

- [ ] **Step 2: Run the test to verify it fails**

Run: `npx vitest run tests/unit/portals/naukri/naukri-portal.test.ts`
Expected: FAIL, cannot find module `naukri-portal`.

- [ ] **Step 3: Create src/portals/naukri/naukri-portal.ts**

```ts
import { join } from 'node:path';
import type { BrowserContext, Page } from 'playwright';
import type { Config } from '../../config/env';
import type { Logger } from '../../core/logger';
import type { JobRef, QuestionAnswerer, SearchFilters } from '../../core/types';
import type { ApplyOutcome, ApplyRunContext, Portal } from '../portal';
import { applyToJob, SessionLostError } from './apply';
import { searchJobs } from './search';
import { ensureLoggedIn, launchNaukri } from './session';

export interface NaukriPortalDeps {
  config: Config;
  log: Logger;
  waitForEnter: (message: string) => Promise<void>;
  launch?: typeof launchNaukri;
}

export class NaukriPortal implements Portal {
  readonly id = 'naukri' as const;
  readonly paths: { userDataDir: string; screenshotDir: string };
  private context?: BrowserContext;
  private page?: Page;

  constructor(private readonly deps: NaukriPortalDeps) {
    const dataDir = deps.config.run.dataDir;
    this.paths = { userDataDir: join(dataDir, 'browser-profile'), screenshotDir: join(dataDir, 'screenshots') };
  }

  async ensureLoggedIn(): Promise<void> {
    if (!this.page) {
      const launch = this.deps.launch ?? launchNaukri;
      const { context, page } = await launch({ userDataDir: this.paths.userDataDir, headless: this.deps.config.run.headless });
      this.context = context;
      this.page = page;
    }
    await ensureLoggedIn(this.page, {
      email: this.deps.config.naukri.email,
      password: this.deps.config.naukri.password,
      waitForEnter: this.deps.waitForEnter,
      log: this.deps.log,
    });
  }

  search(filters: SearchFilters): AsyncIterable<JobRef> {
    return searchJobs(this.requirePage(), filters, { log: this.deps.log });
  }

  async apply(job: JobRef, answer: QuestionAnswerer, run: ApplyRunContext): Promise<ApplyOutcome> {
    const page = this.requirePage();
    const options = {
      answer,
      dryRun: this.deps.config.run.dryRun,
      screenshotDir: this.paths.screenshotDir,
      runId: run.runId,
      log: this.deps.log,
    };
    try {
      return await applyToJob(page, job, options);
    } catch (err) {
      if (!(err instanceof SessionLostError)) throw err;
      this.deps.log.warn('naukri: session lost, asking you to log in again');
      await this.ensureLoggedIn();
      return applyToJob(page, job, options);
    }
  }

  async close(): Promise<void> {
    await this.context?.close().catch(() => {});
    this.context = undefined;
    this.page = undefined;
  }

  private requirePage(): Page {
    if (!this.page) throw new Error('NaukriPortal: call ensureLoggedIn() before search() or apply()');
    return this.page;
  }
}
```

- [ ] **Step 4: Run the portal test to verify it passes**

Run: `npx vitest run tests/unit/portals/naukri/naukri-portal.test.ts`
Expected: PASS (3 tests).

- [ ] **Step 5: Create src/commands/check-login.ts**

```ts
import { join } from 'node:path';
import { loadConfig } from '../config/env';
import { createLogger } from '../core/logger';
import { NAUKRI_URLS } from '../portals/naukri/selectors';
import { ensureLoggedIn, isLoggedIn, launchNaukri } from '../portals/naukri/session';
import { createTerminalPrompt, waitForEnter } from '../runner/pause';

export async function run(): Promise<void> {
  const config = loadConfig();
  const log = createLogger(config.run.logLevel);
  if (config.run.headless) log.warn('HEADLESS=true: you cannot log in manually in a headless browser. Set HEADLESS=false for the first login.');
  const prompt = createTerminalPrompt();
  const { context, page } = await launchNaukri({ userDataDir: join(config.run.dataDir, 'browser-profile'), headless: config.run.headless });
  try {
    await page.goto(NAUKRI_URLS.home, { waitUntil: 'domcontentloaded' });
    await page.waitForTimeout(1500);
    if (await isLoggedIn(page)) {
      console.log('Naukri session is valid.');
      return;
    }
    console.log('No Naukri session yet.');
    await ensureLoggedIn(page, {
      email: config.naukri.email,
      password: config.naukri.password,
      waitForEnter: (message) => waitForEnter(message, prompt),
      log,
    });
    console.log('Logged in. The session is saved in the browser profile for future runs.');
  } finally {
    await context.close();
  }
}
```

- [ ] **Step 6: Create src/commands/apply.ts**

```ts
import { join } from 'node:path';
import { OpenAiCompatibleClient } from '../ai/openai-compatible-client';
import { ProviderChain } from '../ai/provider-chain';
import { ProviderStateStore } from '../ai/provider-state';
import { AiAnswerer } from '../answering/ai-answerer';
import { AnswerService } from '../answering/answer-service';
import { CacheAnswerer } from '../answering/cache-answerer';
import { HumanAnswerer } from '../answering/human-answerer';
import { RuleAnswerer } from '../answering/rule-answerer';
import { loadConfig } from '../config/env';
import { loadProfile, renderProfileForPrompt } from '../config/profile';
import { createLogger } from '../core/logger';
import type { QuestionAnswerer } from '../core/types';
import { NaukriPortal } from '../portals/naukri/naukri-portal';
import { createTerminalPrompt, waitForEnter } from '../runner/pause';
import { runApply } from '../runner/run';
import { ApplicationStore } from '../storage/application-store';
import { QaStore } from '../storage/qa-store';

export async function run(): Promise<void> {
  const config = loadConfig();
  const log = createLogger(config.run.logLevel);
  const profile = loadProfile(config.profilePath);
  const dataDir = config.run.dataDir;

  const applications = new ApplicationStore(join(dataDir, 'applications.jsonl'), log);
  const qaStore = new QaStore(join(dataDir, 'qa-log.jsonl'), log);

  const chain = new ProviderChain(config.ai.providers, new OpenAiCompatibleClient(), new ProviderStateStore(join(dataDir, 'ai-state.json')), {
    baseCooldownSeconds: config.ai.baseCooldownSeconds,
    maxCooldownSeconds: config.ai.maxCooldownSeconds,
    timeoutMs: config.ai.timeoutMs,
    log,
  });
  await chain.init();

  const prompt = createTerminalPrompt();
  const cache = new CacheAnswerer(await qaStore.latestByKey(), config.ai.minConfidence);
  const service = new AnswerService(
    [
      new RuleAnswerer(profile.defaultAnswers),
      cache,
      new AiAnswerer(chain, renderProfileForPrompt(profile), config.ai.minConfidence, log),
      new HumanAnswerer(prompt, config.run.pauseOnUnknownQuestion),
    ],
    log,
  );
  const answer: QuestionAnswerer = async (question, context) => {
    const result = await service.answer(question, context);
    if (result.kind === 'answer') cache.remember(question, result.answer);
    return result;
  };

  const portal = new NaukriPortal({ config, log, waitForEnter: (message) => waitForEnter(message, prompt) });

  let interrupted = false;
  process.once('SIGINT', () => {
    interrupted = true;
    log.warn('interrupt received, finishing the current job before stopping');
  });

  const summary = await runApply({ config, portal, answer, applications, qaStore, log, shouldStop: () => interrupted });
  console.log('');
  console.log(`Run ${summary.runId}${config.run.dryRun ? ' (dry run)' : ''}: applied ${summary.applied}, skipped ${summary.skipped}, failed ${summary.failed}`);
  if (summary.stoppedBecause) console.log(`Stopped: ${summary.stoppedBecause}`);
  console.log(`Records: ${join(dataDir, 'applications.jsonl')}`);
}
```

- [ ] **Step 7: Register the commands in src/cli.ts**

```ts
const COMMANDS: Record<string, () => Promise<CommandModule>> = {
  apply: () => import('./commands/apply'),
  'check-login': () => import('./commands/check-login'),
  'test-ai': () => import('./commands/test-ai'),
};
```

- [ ] **Step 8: Run the whole suite and typecheck**

Run: `npm test && npm run typecheck`
Expected: PASS.

- [ ] **Step 9: Manual verification, in order**

Prerequisites: `.env` filled in, `profile/profile.yaml` created from the example and filled in, at least one AI key (or accept that every question falls to the human tier).

1. `npm run check-login`: a browser opens; log in if asked; the command prints that the session is valid. Run it again: it prints valid immediately.
2. `npm run test-ai`: prints a provider and a parsed answer.
3. With `DRY_RUN=true` in `.env`: `npm run apply`. Expected: searches run, job pages open, each job is logged as skipped with reason `dry_run`, `external_apply`, `already_applied`, or an exclusion. If `BEHAVIOUR.applyClickSubmitsImmediately` is false, the drawer opens on jobs with questions and the first question is answered in the terminal log but not sent. `data/applications.jsonl` has one line per job.
4. Set `DRY_RUN=false` and `MAX_APPLICATIONS_PER_RUN=1`: `npm run apply`. Expected: exactly one real application, status `applied` in the log, and the job shows as applied on Naukri. If a question stops the bot, answer it in the terminal; the answer is written to `data/qa-log.jsonl`.
5. Raise the cap gradually. Watch `data/screenshots/` for failures.

If step 3 or 4 fails on every job with `no_apply_button` or `no_outcome`, a selector has drifted: re-run `npm run spike:naukri`, re-capture the affected fixture, fix `selectors.ts`, and re-run the fixture tests.

- [ ] **Step 10: Commit**

```bash
git add src/portals/naukri/naukri-portal.ts src/commands/apply.ts src/commands/check-login.ts src/cli.ts tests/unit/portals/naukri/naukri-portal.test.ts
git commit -m "feat: wire the naukri portal into apply and check-login commands"
```

---

## Plan self-review

**Spec coverage:** 7.1 session (Task 5), 7.2 search with API capture and DOM fallback (Task 6), 7.3 apply flow including dry run and the external/already-applied/no-button skips (Task 8), 7.4 questionnaire loop with the retry-once rule (Task 7), 7.5 spike and single selectors file (Task 4), section 10 runner, stop conditions, Ctrl+C, apply and check-login commands (Tasks 3 and 9), section 13 error rows for login lost (Task 9 retry after `SessionLostError`), captcha marker (Task 5, surfaced by the login probe since a captcha page has no logged-in marker), job page errors with screenshots (Task 8), consecutive failures (Task 3). Section 14 fixture tests (Tasks 5 to 8), manual integration (Task 9 Step 9).

**Placeholder scan:** none. Selector values are explicit hypotheses with a confirmation procedure, not placeholders.

**Type consistency:** `Portal.apply(job, answer, run)` in Task 1 matches `runApply` (Task 3), `FakePortal` (Task 3 test), and `NaukriPortal` (Task 9). `QuestionnaireResult.end` values in Task 7 are exactly the cases `outcomeFromQuestionnaire` switches on in Task 8. `DrawerRead.botMessageCount` is produced by `readCurrentQuestion` and consumed by `waitForProgress`. `PromptFn` in `runner/pause.ts` has the same shape as plan 1's `HumanAnswerer` parameter, so Task 9 passes one prompt to both.
