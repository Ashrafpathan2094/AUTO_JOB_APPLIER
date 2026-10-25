# Foundation and AI Answering Implementation Plan (plan 1 of 3)

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Build the project skeleton, typed configuration, JSONL storage, the free-tier AI provider chain with fallback and cooldowns, and the four-tier answer service, ending with a working `test-ai` command.

**Architecture:** Plain TypeScript modules with one responsibility each. `config` validates env and the profile. `storage` owns the JSONL files. `ai` calls OpenAI-compatible endpoints through a small fetch client and falls over between providers. `answering` turns a Question into an Answer by trying rules, cache, AI, then the human. Everything here is testable offline with fakes; no browser is touched in this plan.

**Tech Stack:** Node.js 22+, TypeScript (strict, ESM), tsx, Vitest, zod 3.x, yaml, dotenv. Playwright is installed now but first used in plan 2.

**Spec:** `docs/superpowers/specs/2026-10-25-naukri-auto-applier-design.md`

**Related plans:** plan 2 `2026-10-25-02-naukri-portal-and-runner.md` (Naukri spike, portal, runner, apply and check-login commands), plan 3 `2026-10-25-03-dashboard.md`.

## Global Constraints

- Node.js 22 or newer. ESM only (`"type": "module"`). TypeScript `strict: true`, `moduleResolution: "Bundler"`, so relative imports omit file extensions.
- No AI SDKs. Every provider is called through its OpenAI-compatible `POST {baseUrl}/chat/completions` endpoint with plain `fetch`.
- Only free-tier providers. A 429 or quota error is the signal to switch provider; no quota numbers are hardcoded.
- Secrets come from env only. API keys are never logged, never written to files, never put in tests. Tests use fake keys like `test-key`.
- `.env`, `data/`, and `profile/` (except `profile/profile.example.yaml`) are gitignored.
- Every unit test runs offline. Network is replaced by a fake `fetch`.
- One responsibility per file. Files named exactly as in this plan; later plans import these names.
- Dependency direction: `answering` may import `ai`, `storage`, `config`, `core`. `ai` and `storage` import only `core`. `core` imports nothing from `src`.
- Commit after every task with a conventional-commit message (`feat:`, `test:`, `chore:`, `docs:`).
- Run `npm test` and `npm run typecheck` before every commit; both must pass.

## File Structure

Deviations from the spec tree: commands live in `src/commands/<name>.ts` (one file per CLI command) instead of inline in `cli.ts`, and `src/answering/types.ts` holds the tier interface. Everything else matches spec section 4.

| File | Responsibility |
| --- | --- |
| `package.json`, `tsconfig.json`, `vitest.config.ts`, `.gitignore`, `.env.example`, `profile/profile.example.yaml` | Project scaffold and documented configuration |
| `src/cli.ts` | Parses the command name and dispatches to `src/commands/<name>.ts` |
| `src/core/types.ts` | Shared domain types and the question-answerer contract |
| `src/core/question-key.ts` | Text normalisation and the stable question hash |
| `src/core/logger.ts` | Leveled logger with an injectable sink |
| `src/config/env.ts` | zod schema for env, provider expansion, `Config` type, `ConfigError` |
| `src/config/profile.ts` | Profile YAML schema, loader, prompt rendering |
| `src/storage/jsonl.ts` | Append and read JSONL safely |
| `src/storage/application-store.ts` | `applications.jsonl` access and applied-id index |
| `src/storage/qa-store.ts` | `qa-log.jsonl` access and latest-by-key cache |
| `src/ai/types.ts` | Chat message types, `ProviderError`, `AllProvidersExhausted`, `ChatClient` |
| `src/ai/openai-compatible-client.ts` | The fetch client and HTTP error classification |
| `src/ai/provider-state.ts` | `ai-state.json` read and atomic write |
| `src/ai/provider-chain.ts` | Ordered fallback, cooldown math, run-scoped disabling |
| `src/ai/prompt.ts` | System prompt, user message, correction message |
| `src/ai/parse-answer.ts` | JSON extraction and reply validation |
| `src/answering/types.ts` | `Answerer` tier interface |
| `src/answering/answer-service.ts` | Runs tiers in order |
| `src/answering/rule-answerer.ts` | Profile default answers |
| `src/answering/cache-answerer.ts` | Reuse of logged answers |
| `src/answering/ai-answerer.ts` | AI tier with correction retry and provider exclusion |
| `src/answering/human-answerer.ts` | Terminal prompt tier |
| `src/commands/test-ai.ts` | Sends one sample question through the chain |
| `tests/unit/**` | One test file per source file above |

---

### Task 1: Project scaffold

**Files:**
- Create: `package.json`, `tsconfig.json`, `vitest.config.ts`, `.gitignore`, `.env.example`, `profile/profile.example.yaml`, `src/cli.ts`
- Test: `tests/unit/cli.test.ts`

**Interfaces:**
- Consumes: nothing.
- Produces: `src/cli.ts` dispatching to `src/commands/<name>.ts` modules that export `run(): Promise<void>`. npm scripts `test`, `typecheck`, `test-ai`, `apply`, `check-login`, `dashboard`.

- [ ] **Step 1: Create package.json**

```json
{
  "name": "job-auto-applier",
  "version": "0.1.0",
  "private": true,
  "type": "module",
  "engines": {
    "node": ">=22"
  },
  "scripts": {
    "apply": "tsx src/cli.ts apply",
    "dashboard": "tsx src/cli.ts dashboard",
    "check-login": "tsx src/cli.ts check-login",
    "test-ai": "tsx src/cli.ts test-ai",
    "test": "vitest run",
    "test:watch": "vitest",
    "typecheck": "tsc --noEmit"
  }
}
```

- [ ] **Step 2: Install dependencies**

Run from the project root:

```bash
npm install playwright zod@^3.25 yaml dotenv
npm install -D typescript tsx vitest @types/node
npx playwright install chromium
```

Expected: `node_modules/` exists, `package-lock.json` created, Chromium downloaded. If `npx playwright install chromium` fails because of a proxy, re-run it later; nothing in this plan needs the browser.

- [ ] **Step 3: Create tsconfig.json**

```json
{
  "compilerOptions": {
    "target": "ES2022",
    "module": "ESNext",
    "moduleResolution": "Bundler",
    "lib": ["ES2022", "DOM", "DOM.Iterable"],
    "types": ["node"],
    "strict": true,
    "esModuleInterop": true,
    "skipLibCheck": true,
    "resolveJsonModule": true,
    "noEmit": true
  },
  "include": ["src", "tests", "scripts", "vitest.config.ts"]
}
```

- [ ] **Step 4: Create vitest.config.ts**

```ts
import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    include: ['tests/**/*.test.ts'],
    testTimeout: 20000,
  },
});
```

- [ ] **Step 5: Create .gitignore**

```
node_modules/
dist/
.env
data/
profile/*
!profile/profile.example.yaml
*.log
```

- [ ] **Step 6: Create .env.example**

Model ids below were free-tier models when this plan was written. Before relying on one, open the provider's model list and confirm the id still exists; replace it if not.

```
# ---------- Naukri search filters ----------
NAUKRI_KEYWORDS=react developer,frontend developer
NAUKRI_LOCATIONS=bengaluru,remote
NAUKRI_EXPERIENCE_YEARS=2
NAUKRI_SALARY_MIN_LPA=
NAUKRI_JOB_AGE_DAYS=7
NAUKRI_MAX_PAGES=3
NAUKRI_EXCLUDE_TITLE_KEYWORDS=senior,lead,manager
NAUKRI_EXCLUDE_COMPANIES=

# ---------- Run controls ----------
MAX_APPLICATIONS_PER_RUN=20
HEADLESS=false
# Keep DRY_RUN=true until check-login, test-ai, and one dry run have all passed.
DRY_RUN=true
PAUSE_ON_UNKNOWN_QUESTION=true
MIN_DELAY_MS=4000
MAX_DELAY_MS=12000
MAX_CONSECUTIVE_FAILURES=5
DATA_DIR=./data
LOG_LEVEL=info

# ---------- Naukri login (optional; the persistent browser profile is preferred) ----------
NAUKRI_EMAIL=
NAUKRI_PASSWORD=

# ---------- AI providers, tried in this order ----------
AI_PROVIDERS=groq,gemini,openrouter,cerebras
# Confirm each model id on the provider's model page before use; free lists change often.
AI_GROQ_API_KEY=
AI_GROQ_MODEL=llama-3.3-70b-versatile
AI_GEMINI_API_KEY=
AI_GEMINI_MODEL=gemini-2.5-flash
AI_OPENROUTER_API_KEY=
AI_OPENROUTER_MODEL=meta-llama/llama-3.3-70b-instruct:free
AI_CEREBRAS_API_KEY=
AI_CEREBRAS_MODEL=llama3.1-8b
# Any OpenAI-compatible provider can be added: list its name in AI_PROVIDERS and set
# AI_<NAME>_API_KEY, AI_<NAME>_MODEL and, for names the tool does not know, AI_<NAME>_BASE_URL.
AI_MIN_CONFIDENCE=0.6
AI_TIMEOUT_MS=30000
AI_BASE_COOLDOWN_SECONDS=60
AI_MAX_COOLDOWN_SECONDS=86400

# ---------- Paths and dashboard ----------
PROFILE_PATH=./profile/profile.yaml
RESUME_PATH=
DASHBOARD_PORT=3000
```

- [ ] **Step 7: Create profile/profile.example.yaml**

```yaml
personal:
  fullName: Jane Doe
  email: jane@example.com
  phone: "9999999999"
  currentLocation: Bengaluru
  preferredLocations: [Bengaluru, Remote]
  willingToRelocate: true
experience:
  totalYears: 2
  currentTitle: Frontend Developer
  currentCompany: Example Pvt Ltd
  currentCtcLpa: 6
  expectedCtcLpa: 9
  noticePeriodDays: 30
  servingNotice: false
skills: [React, TypeScript, Node.js]
education:
  - degree: B.E. Computer Science
    institute: Example University
    year: 2024
summary: >
  Two years building React and Node applications. Comfortable with
  TypeScript, REST APIs, and CI pipelines.
defaultAnswers:
  # Checked in order, first match wins. match is a case-insensitive regex
  # tested against the question text. answer is used as text, or matched
  # against the options when the question has options. When a question
  # has options, write the answer exactly as the option reads where you can.
  - match: "notice period"
    answer: "30 days"
  - match: "current (ctc|salary)"
    answer: "6"
  - match: "expected (ctc|salary)"
    answer: "9"
  - match: "(willing|ready|open) to relocate"
    answer: "Yes"
  - match: "total (years of )?experience"
    answer: "2"
```

- [ ] **Step 8: Write the failing CLI test**

`tests/unit/cli.test.ts`:

```ts
import { describe, expect, it } from 'vitest';
import { spawnSync } from 'node:child_process';

function runCli(...args: string[]) {
  return spawnSync(process.execPath, ['--import', 'tsx', 'src/cli.ts', ...args], {
    encoding: 'utf8',
  });
}

describe('cli', () => {
  it('prints usage and exits with 2 when no command is given', () => {
    const result = runCli();
    expect(result.status).toBe(2);
    expect(result.stderr).toContain('Usage');
  });

  it('prints usage and exits with 2 for an unknown command', () => {
    const result = runCli('bogus');
    expect(result.status).toBe(2);
    expect(result.stderr).toContain('bogus');
  });
});
```

- [ ] **Step 9: Run the test to verify it fails**

Run: `npx vitest run tests/unit/cli.test.ts`
Expected: FAIL, the spawned process errors because `src/cli.ts` does not exist (status 1, not 2).

- [ ] **Step 10: Create src/cli.ts**

```ts
type CommandModule = { run(): Promise<void> };

const COMMANDS: Record<string, () => Promise<CommandModule>> = {
  // Each entry is added by the task that implements the command.
};

function usage(): string {
  const names = Object.keys(COMMANDS);
  return `Usage: npm run <command>\nCommands: ${names.length ? names.join(', ') : '(none implemented yet)'}`;
}

export async function main(argv: string[]): Promise<number> {
  const name = argv[2];
  if (!name) {
    console.error(usage());
    return 2;
  }
  const load = COMMANDS[name];
  if (!load) {
    console.error(`Unknown command "${name}".\n${usage()}`);
    return 2;
  }
  const mod = await load();
  await mod.run();
  return 0;
}

main(process.argv).then(
  (code) => process.exit(code),
  (err) => {
    console.error(err instanceof Error ? err.message : err);
    process.exit(1);
  },
);
```

- [ ] **Step 11: Run the test to verify it passes**

Run: `npx vitest run tests/unit/cli.test.ts`
Expected: PASS (2 tests).

- [ ] **Step 12: Typecheck and commit**

```bash
npm run typecheck
git add package.json package-lock.json tsconfig.json vitest.config.ts .gitignore .env.example profile/profile.example.yaml src/cli.ts tests/unit/cli.test.ts
git commit -m "chore: scaffold project with typescript, vitest, and cli skeleton"
```

---

### Task 2: Core types, question key, logger

**Files:**
- Create: `src/core/types.ts`, `src/core/question-key.ts`, `src/core/logger.ts`
- Test: `tests/unit/core/question-key.test.ts`, `tests/unit/core/logger.test.ts`

**Interfaces:**
- Consumes: nothing.
- Produces: every type in `src/core/types.ts` below; `normalizeText(s: string): string`; `questionKey(text: string, type: QuestionType, options?: string[]): string`; `createLogger(level?: LogLevel, sink?): Logger` with `debug/info/warn/error(...args: unknown[])`.

- [ ] **Step 1: Create src/core/types.ts**

```ts
export type PortalId = 'naukri' | 'indeed' | 'wellfound';

export interface JobRef {
  portal: PortalId;
  id: string;
  title: string;
  company: string;
  location?: string;
  url: string;
  postedAt?: string;
  experience?: string;
  salary?: string;
}

export interface SearchFilters {
  keywords: string[];
  locations: string[];
  experienceYears?: number;
  salaryMinLpa?: number;
  jobAgeDays?: number;
  maxPages: number;
}

export type QuestionType = 'single' | 'multi' | 'select' | 'text' | 'number' | 'date';

export const CHOICE_TYPES: ReadonlySet<QuestionType> = new Set<QuestionType>(['single', 'multi', 'select']);

export interface Question {
  key: string;
  text: string;
  type: QuestionType;
  options?: string[];
  required: boolean;
  dateFormat?: string;
}

export type AnswerSource = 'rule' | 'cache' | 'ai' | 'human';

export interface Answer {
  optionIndexes?: number[];
  text?: string;
  source: AnswerSource;
  provider?: string;
  model?: string;
  confidence?: number;
}

export type AnswerResult =
  | { kind: 'answer'; answer: Answer }
  | { kind: 'skip_job' }
  | { kind: 'stop_run' }
  | { kind: 'unanswered' };

export interface AnswerContext {
  job: JobRef;
}

export type QuestionAnswerer = (question: Question, context: AnswerContext) => Promise<AnswerResult>;

export type ApplicationStatus = 'applied' | 'skipped' | 'failed';

export interface ApplicationRecord {
  id: string;
  runId: string;
  portal: PortalId;
  job: JobRef;
  status: ApplicationStatus;
  reason?: string;
  questionsAsked: number;
  dryRun: boolean;
  startedAt: string;
  finishedAt: string;
  screenshot?: string;
}

export interface QaRecord {
  applicationId: string;
  runId: string;
  question: Question;
  answer: Answer;
  at: string;
}
```

- [ ] **Step 2: Write the failing question-key test**

`tests/unit/core/question-key.test.ts`:

```ts
import { describe, expect, it } from 'vitest';
import { normalizeText, questionKey } from '../../../src/core/question-key';

describe('normalizeText', () => {
  it('lowercases, collapses whitespace, and trims', () => {
    expect(normalizeText('  What IS   your\tNotice period? ')).toBe('what is your notice period?');
  });
});

describe('questionKey', () => {
  it('is stable across whitespace and option order', () => {
    const a = questionKey('What is your notice period?', 'single', ['30 days', 'Immediate']);
    const b = questionKey('  what is your   notice period? ', 'single', ['immediate', '30 Days']);
    expect(a).toBe(b);
    expect(a).toMatch(/^[0-9a-f]{40}$/);
  });

  it('changes when the type or options change', () => {
    const base = questionKey('Notice period?', 'single', ['A', 'B']);
    expect(questionKey('Notice period?', 'multi', ['A', 'B'])).not.toBe(base);
    expect(questionKey('Notice period?', 'single', ['A', 'C'])).not.toBe(base);
    expect(questionKey('Notice period?', 'text')).not.toBe(base);
  });
});
```

- [ ] **Step 3: Run the test to verify it fails**

Run: `npx vitest run tests/unit/core/question-key.test.ts`
Expected: FAIL, cannot find module `src/core/question-key`.

- [ ] **Step 4: Create src/core/question-key.ts**

```ts
import { createHash } from 'node:crypto';
import type { QuestionType } from './types';

export function normalizeText(text: string): string {
  return text.toLowerCase().replace(/\s+/g, ' ').trim();
}

export function questionKey(text: string, type: QuestionType, options?: string[]): string {
  const normalizedOptions = (options ?? []).map(normalizeText).sort();
  const payload = JSON.stringify([normalizeText(text), type, normalizedOptions]);
  return createHash('sha1').update(payload).digest('hex');
}
```

- [ ] **Step 5: Run the test to verify it passes**

Run: `npx vitest run tests/unit/core/question-key.test.ts`
Expected: PASS (3 tests).

- [ ] **Step 6: Write the failing logger test**

`tests/unit/core/logger.test.ts`:

```ts
import { describe, expect, it, vi } from 'vitest';
import { createLogger } from '../../../src/core/logger';

function sink() {
  return { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() };
}

describe('createLogger', () => {
  it('drops messages below the configured level', () => {
    const s = sink();
    const log = createLogger('warn', s);
    log.debug('a');
    log.info('b');
    log.warn('c');
    log.error('d');
    expect(s.debug).not.toHaveBeenCalled();
    expect(s.info).not.toHaveBeenCalled();
    expect(s.warn).toHaveBeenCalledTimes(1);
    expect(s.error).toHaveBeenCalledTimes(1);
  });

  it('prefixes with an ISO timestamp and the level', () => {
    const s = sink();
    createLogger('debug', s).info('hello', 42);
    const [prefix, ...rest] = s.info.mock.calls[0];
    expect(prefix).toMatch(/^\d{4}-\d{2}-\d{2}T.*\[info\]$/);
    expect(rest).toEqual(['hello', 42]);
  });
});
```

- [ ] **Step 7: Run the test to verify it fails**

Run: `npx vitest run tests/unit/core/logger.test.ts`
Expected: FAIL, cannot find module `src/core/logger`.

- [ ] **Step 8: Create src/core/logger.ts**

```ts
export type LogLevel = 'debug' | 'info' | 'warn' | 'error';

export type LogSink = Pick<Console, 'debug' | 'info' | 'warn' | 'error'>;

export interface Logger {
  readonly level: LogLevel;
  debug(...args: unknown[]): void;
  info(...args: unknown[]): void;
  warn(...args: unknown[]): void;
  error(...args: unknown[]): void;
}

const ORDER: Record<LogLevel, number> = { debug: 0, info: 1, warn: 2, error: 3 };

export function createLogger(level: LogLevel = 'info', sink: LogSink = console): Logger {
  const emit = (at: LogLevel, args: unknown[]) => {
    if (ORDER[at] < ORDER[level]) return;
    sink[at](`${new Date().toISOString()} [${at}]`, ...args);
  };
  return {
    level,
    debug: (...args) => emit('debug', args),
    info: (...args) => emit('info', args),
    warn: (...args) => emit('warn', args),
    error: (...args) => emit('error', args),
  };
}
```

- [ ] **Step 9: Run the tests to verify they pass**

Run: `npx vitest run tests/unit/core`
Expected: PASS (5 tests).

- [ ] **Step 10: Typecheck and commit**

```bash
npm run typecheck
git add src/core tests/unit/core
git commit -m "feat: add core domain types, question key, and logger"
```

---

### Task 3: Environment configuration

**Files:**
- Create: `src/config/env.ts`
- Test: `tests/unit/config/env.test.ts`

**Interfaces:**
- Consumes: `SearchFilters` from `src/core/types`, `LogLevel` from `src/core/logger`.
- Produces: `parseConfig(env: NodeJS.ProcessEnv): Config`, `loadConfig(): Config` (loads `.env` first), `class ConfigError extends Error { problems: string[] }`, `interface AiProviderConfig { name; baseUrl; apiKey; model }`, `KNOWN_PROVIDER_BASE_URLS`, and the `Config` shape:

```ts
interface Config {
  naukri: { filters: SearchFilters; excludeTitleKeywords: string[]; excludeCompanies: string[]; email?: string; password?: string };
  run: { maxApplicationsPerRun: number; headless: boolean; dryRun: boolean; pauseOnUnknownQuestion: boolean; minDelayMs: number; maxDelayMs: number; maxConsecutiveFailures: number; dataDir: string; logLevel: LogLevel };
  ai: { providers: AiProviderConfig[]; minConfidence: number; timeoutMs: number; baseCooldownSeconds: number; maxCooldownSeconds: number };
  profilePath: string;
  resumePath?: string;
  dashboardPort: number;
}
```

- [ ] **Step 1: Write the failing test**

`tests/unit/config/env.test.ts`:

```ts
import { describe, expect, it } from 'vitest';
import { ConfigError, parseConfig } from '../../../src/config/env';

const base = {
  NAUKRI_KEYWORDS: 'react developer',
  AI_PROVIDERS: 'groq',
  AI_GROQ_API_KEY: 'test-key',
  AI_GROQ_MODEL: 'test-model',
};

function problemsOf(env: NodeJS.ProcessEnv): string[] {
  try {
    parseConfig(env);
  } catch (err) {
    if (err instanceof ConfigError) return err.problems;
    throw err;
  }
  throw new Error('expected a ConfigError');
}

describe('parseConfig', () => {
  it('applies defaults', () => {
    const c = parseConfig(base);
    expect(c.run.maxApplicationsPerRun).toBe(20);
    expect(c.run.headless).toBe(false);
    expect(c.run.dryRun).toBe(false);
    expect(c.run.pauseOnUnknownQuestion).toBe(true);
    expect(c.run.minDelayMs).toBe(4000);
    expect(c.run.maxDelayMs).toBe(12000);
    expect(c.run.maxConsecutiveFailures).toBe(5);
    expect(c.run.dataDir).toBe('./data');
    expect(c.run.logLevel).toBe('info');
    expect(c.naukri.filters.maxPages).toBe(3);
    expect(c.ai.minConfidence).toBe(0.6);
    expect(c.ai.timeoutMs).toBe(30000);
    expect(c.ai.baseCooldownSeconds).toBe(60);
    expect(c.ai.maxCooldownSeconds).toBe(86400);
    expect(c.profilePath).toBe('./profile/profile.yaml');
    expect(c.resumePath).toBeUndefined();
    expect(c.dashboardPort).toBe(3000);
  });

  it('splits comma-separated lists and trims entries', () => {
    const c = parseConfig({ ...base, NAUKRI_KEYWORDS: ' react , node ,', NAUKRI_LOCATIONS: 'Bengaluru, Remote' });
    expect(c.naukri.filters.keywords).toEqual(['react', 'node']);
    expect(c.naukri.filters.locations).toEqual(['Bengaluru', 'Remote']);
  });

  it('parses numbers and booleans', () => {
    const c = parseConfig({ ...base, NAUKRI_EXPERIENCE_YEARS: '2', NAUKRI_SALARY_MIN_LPA: '6.5', HEADLESS: 'true', DRY_RUN: 'true' });
    expect(c.naukri.filters.experienceYears).toBe(2);
    expect(c.naukri.filters.salaryMinLpa).toBe(6.5);
    expect(c.run.headless).toBe(true);
    expect(c.run.dryRun).toBe(true);
  });

  it('treats blank values as unset', () => {
    const c = parseConfig({ ...base, NAUKRI_EXPERIENCE_YEARS: '', HEADLESS: '', NAUKRI_EMAIL: '  ' });
    expect(c.naukri.filters.experienceYears).toBeUndefined();
    expect(c.run.headless).toBe(false);
    expect(c.naukri.email).toBeUndefined();
  });

  it('expands providers in order with known base urls', () => {
    const c = parseConfig({ ...base, AI_PROVIDERS: 'groq, Gemini', AI_GEMINI_API_KEY: 'g-key', AI_GEMINI_MODEL: 'gemini-x' });
    expect(c.ai.providers).toEqual([
      { name: 'groq', apiKey: 'test-key', model: 'test-model', baseUrl: 'https://api.groq.com/openai/v1' },
      { name: 'gemini', apiKey: 'g-key', model: 'gemini-x', baseUrl: 'https://generativelanguage.googleapis.com/v1beta/openai' },
    ]);
  });

  it('accepts an unknown provider when its base url is given', () => {
    const c = parseConfig({
      ...base,
      AI_PROVIDERS: 'my-proxy',
      AI_MY_PROXY_API_KEY: 'k',
      AI_MY_PROXY_MODEL: 'm',
      AI_MY_PROXY_BASE_URL: 'http://localhost:8080/v1',
    });
    expect(c.ai.providers).toEqual([{ name: 'my-proxy', apiKey: 'k', model: 'm', baseUrl: 'http://localhost:8080/v1' }]);
  });

  it('reports every problem at once', () => {
    const problems = problemsOf({ NAUKRI_KEYWORDS: '', AI_PROVIDERS: 'groq,custom', MAX_APPLICATIONS_PER_RUN: 'ten' });
    expect(problems).toEqual(
      expect.arrayContaining([
        expect.stringContaining('NAUKRI_KEYWORDS'),
        expect.stringContaining('MAX_APPLICATIONS_PER_RUN'),
        expect.stringContaining('AI_GROQ_API_KEY'),
        expect.stringContaining('AI_GROQ_MODEL'),
        expect.stringContaining('AI_CUSTOM_BASE_URL'),
      ]),
    );
  });

  it('rejects a minimum delay above the maximum', () => {
    expect(problemsOf({ ...base, MIN_DELAY_MS: '5000', MAX_DELAY_MS: '1000' })).toEqual([
      expect.stringContaining('MIN_DELAY_MS'),
    ]);
  });

  it('rejects an empty provider list', () => {
    expect(problemsOf({ ...base, AI_PROVIDERS: ' , ' })).toEqual([expect.stringContaining('AI_PROVIDERS')]);
  });

  it('puts every problem into the error message', () => {
    expect(() => parseConfig({ ...base, LOG_LEVEL: 'loud' })).toThrowError(/LOG_LEVEL/);
  });
});
```

- [ ] **Step 2: Run the test to verify it fails**

Run: `npx vitest run tests/unit/config/env.test.ts`
Expected: FAIL, cannot find module `src/config/env`.

- [ ] **Step 3: Create src/config/env.ts**

```ts
import { config as loadDotenv } from 'dotenv';
import { z } from 'zod';
import type { LogLevel } from '../core/logger';
import type { SearchFilters } from '../core/types';

export const KNOWN_PROVIDER_BASE_URLS: Readonly<Record<string, string>> = {
  groq: 'https://api.groq.com/openai/v1',
  gemini: 'https://generativelanguage.googleapis.com/v1beta/openai',
  openrouter: 'https://openrouter.ai/api/v1',
  cerebras: 'https://api.cerebras.ai/v1',
  mistral: 'https://api.mistral.ai/v1',
  github: 'https://models.github.ai/inference',
  huggingface: 'https://router.huggingface.co/v1',
  nvidia: 'https://integrate.api.nvidia.com/v1',
};

export interface AiProviderConfig {
  name: string;
  baseUrl: string;
  apiKey: string;
  model: string;
}

export interface Config {
  naukri: {
    filters: SearchFilters;
    excludeTitleKeywords: string[];
    excludeCompanies: string[];
    email?: string;
    password?: string;
  };
  run: {
    maxApplicationsPerRun: number;
    headless: boolean;
    dryRun: boolean;
    pauseOnUnknownQuestion: boolean;
    minDelayMs: number;
    maxDelayMs: number;
    maxConsecutiveFailures: number;
    dataDir: string;
    logLevel: LogLevel;
  };
  ai: {
    providers: AiProviderConfig[];
    minConfidence: number;
    timeoutMs: number;
    baseCooldownSeconds: number;
    maxCooldownSeconds: number;
  };
  profilePath: string;
  resumePath?: string;
  dashboardPort: number;
}

export class ConfigError extends Error {
  constructor(public readonly problems: string[]) {
    super(`Invalid configuration:\n- ${problems.join('\n- ')}`);
    this.name = 'ConfigError';
  }
}

const blankToUndefined = (value: unknown) =>
  typeof value === 'string' && value.trim() === '' ? undefined : value;

const csv = z
  .preprocess(blankToUndefined, z.string().optional())
  .transform((value) => (value ?? '').split(',').map((s) => s.trim()).filter(Boolean));

const optionalNumber = () => z.preprocess(blankToUndefined, z.coerce.number().optional());
const numberOr = (def: number) => z.preprocess(blankToUndefined, z.coerce.number().default(def));
const intOr = (def: number) => z.preprocess(blankToUndefined, z.coerce.number().int().min(0).default(def));
const boolOr = (def: boolean) =>
  z
    .preprocess(blankToUndefined, z.enum(['true', 'false']).default(def ? 'true' : 'false'))
    .transform((value) => value === 'true');
const stringOr = (def: string) => z.preprocess(blankToUndefined, z.string().default(def));
const optionalString = () => z.preprocess(blankToUndefined, z.string().trim().optional());

const envSchema = z.object({
  NAUKRI_KEYWORDS: csv.refine((v) => v.length > 0, 'must list at least one keyword'),
  NAUKRI_LOCATIONS: csv,
  NAUKRI_EXPERIENCE_YEARS: optionalNumber(),
  NAUKRI_SALARY_MIN_LPA: optionalNumber(),
  NAUKRI_JOB_AGE_DAYS: optionalNumber(),
  NAUKRI_MAX_PAGES: intOr(3),
  NAUKRI_EXCLUDE_TITLE_KEYWORDS: csv,
  NAUKRI_EXCLUDE_COMPANIES: csv,
  NAUKRI_EMAIL: optionalString(),
  NAUKRI_PASSWORD: optionalString(),
  MAX_APPLICATIONS_PER_RUN: intOr(20),
  HEADLESS: boolOr(false),
  DRY_RUN: boolOr(false),
  PAUSE_ON_UNKNOWN_QUESTION: boolOr(true),
  MIN_DELAY_MS: intOr(4000),
  MAX_DELAY_MS: intOr(12000),
  MAX_CONSECUTIVE_FAILURES: intOr(5),
  DATA_DIR: stringOr('./data'),
  LOG_LEVEL: z.preprocess(blankToUndefined, z.enum(['debug', 'info', 'warn', 'error']).default('info')),
  AI_PROVIDERS: z
    .preprocess(blankToUndefined, z.string().default('groq,gemini,openrouter,cerebras'))
    .transform((value) => value.split(',').map((s) => s.trim().toLowerCase()).filter(Boolean))
    .refine((v) => v.length > 0, 'must list at least one provider'),
  AI_MIN_CONFIDENCE: numberOr(0.6),
  AI_TIMEOUT_MS: intOr(30000),
  AI_BASE_COOLDOWN_SECONDS: intOr(60),
  AI_MAX_COOLDOWN_SECONDS: intOr(86400),
  PROFILE_PATH: stringOr('./profile/profile.yaml'),
  RESUME_PATH: optionalString(),
  DASHBOARD_PORT: intOr(3000),
});

function envKeyFor(providerName: string): string {
  return providerName.toUpperCase().replace(/[^A-Z0-9]/g, '_');
}

function expandProviders(env: NodeJS.ProcessEnv, names: string[], problems: string[]): AiProviderConfig[] {
  const providers: AiProviderConfig[] = [];
  for (const name of names) {
    const key = envKeyFor(name);
    const apiKey = env[`AI_${key}_API_KEY`]?.trim();
    const model = env[`AI_${key}_MODEL`]?.trim();
    const baseUrl = env[`AI_${key}_BASE_URL`]?.trim() || KNOWN_PROVIDER_BASE_URLS[name];
    if (!apiKey) problems.push(`AI_${key}_API_KEY is required because "${name}" is listed in AI_PROVIDERS`);
    if (!model) problems.push(`AI_${key}_MODEL is required because "${name}" is listed in AI_PROVIDERS`);
    if (!baseUrl) problems.push(`AI_${key}_BASE_URL is required because "${name}" is not a known provider`);
    if (apiKey && model && baseUrl) providers.push({ name, apiKey, model, baseUrl });
  }
  return providers;
}

export function parseConfig(env: NodeJS.ProcessEnv): Config {
  const problems: string[] = [];
  const parsed = envSchema.safeParse(env);
  if (!parsed.success) {
    for (const issue of parsed.error.issues) {
      problems.push(`${issue.path.join('.') || '(root)'}: ${issue.message}`);
    }
  }

  const rawProviderNames = (env.AI_PROVIDERS ?? 'groq,gemini,openrouter,cerebras')
    .split(',')
    .map((s) => s.trim().toLowerCase())
    .filter(Boolean);
  const providers = expandProviders(env, rawProviderNames, problems);

  if (parsed.success && parsed.data.MIN_DELAY_MS > parsed.data.MAX_DELAY_MS) {
    problems.push('MIN_DELAY_MS must not exceed MAX_DELAY_MS');
  }

  if (!parsed.success || problems.length > 0) {
    throw new ConfigError(problems);
  }

  const e = parsed.data;
  return {
    naukri: {
      filters: {
        keywords: e.NAUKRI_KEYWORDS,
        locations: e.NAUKRI_LOCATIONS,
        experienceYears: e.NAUKRI_EXPERIENCE_YEARS,
        salaryMinLpa: e.NAUKRI_SALARY_MIN_LPA,
        jobAgeDays: e.NAUKRI_JOB_AGE_DAYS,
        maxPages: e.NAUKRI_MAX_PAGES,
      },
      excludeTitleKeywords: e.NAUKRI_EXCLUDE_TITLE_KEYWORDS,
      excludeCompanies: e.NAUKRI_EXCLUDE_COMPANIES,
      email: e.NAUKRI_EMAIL,
      password: e.NAUKRI_PASSWORD,
    },
    run: {
      maxApplicationsPerRun: e.MAX_APPLICATIONS_PER_RUN,
      headless: e.HEADLESS,
      dryRun: e.DRY_RUN,
      pauseOnUnknownQuestion: e.PAUSE_ON_UNKNOWN_QUESTION,
      minDelayMs: e.MIN_DELAY_MS,
      maxDelayMs: e.MAX_DELAY_MS,
      maxConsecutiveFailures: e.MAX_CONSECUTIVE_FAILURES,
      dataDir: e.DATA_DIR,
      logLevel: e.LOG_LEVEL,
    },
    ai: {
      providers,
      minConfidence: e.AI_MIN_CONFIDENCE,
      timeoutMs: e.AI_TIMEOUT_MS,
      baseCooldownSeconds: e.AI_BASE_COOLDOWN_SECONDS,
      maxCooldownSeconds: e.AI_MAX_COOLDOWN_SECONDS,
    },
    profilePath: e.PROFILE_PATH,
    resumePath: e.RESUME_PATH,
    dashboardPort: e.DASHBOARD_PORT,
  };
}

export function loadConfig(env: NodeJS.ProcessEnv = process.env): Config {
  loadDotenv();
  return parseConfig(env);
}
```

- [ ] **Step 4: Run the test to verify it passes**

Run: `npx vitest run tests/unit/config/env.test.ts`
Expected: PASS (10 tests). If the "rejects an empty provider list" test reports two problems (one from the schema refine and one from the raw expansion), that is expected to be exactly one: the raw expansion of `" , "` yields no names and adds nothing, so only the schema problem remains.

- [ ] **Step 5: Typecheck and commit**

```bash
npm run typecheck
git add src/config/env.ts tests/unit/config/env.test.ts
git commit -m "feat: add validated environment configuration with provider expansion"
```

---

### Task 4: Profile file

**Files:**
- Create: `src/config/profile.ts`
- Test: `tests/unit/config/profile.test.ts`

**Interfaces:**
- Consumes: nothing from `src`.
- Produces: `profileSchema`, `type Profile`, `parseProfile(yamlText: string): Profile` (throws `ProfileError` with `problems: string[]`), `loadProfile(path: string): Profile`, `renderProfileForPrompt(profile: Profile): string` (YAML without email and phone). `Profile['defaultAnswers']` is `Array<{ match: string; answer: string }>`.

- [ ] **Step 1: Write the failing test**

`tests/unit/config/profile.test.ts`:

```ts
import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { parseProfile, ProfileError, renderProfileForPrompt } from '../../../src/config/profile';

const example = readFileSync('profile/profile.example.yaml', 'utf8');

describe('parseProfile', () => {
  it('accepts the example profile and applies defaults', () => {
    const p = parseProfile(example);
    expect(p.personal.fullName).toBe('Jane Doe');
    expect(p.experience.noticePeriodDays).toBe(30);
    expect(p.defaultAnswers[0]).toEqual({ match: 'notice period', answer: '30 days' });
  });

  it('fills defaults for optional lists', () => {
    const p = parseProfile(`
personal:
  fullName: A
  email: a@example.com
  phone: "1"
  currentLocation: Pune
experience:
  totalYears: 1
`);
    expect(p.personal.preferredLocations).toEqual([]);
    expect(p.skills).toEqual([]);
    expect(p.defaultAnswers).toEqual([]);
  });

  it('lists every problem', () => {
    try {
      parseProfile('personal:\n  fullName: A\nexperience:\n  totalYears: two\n');
      throw new Error('expected ProfileError');
    } catch (err) {
      expect(err).toBeInstanceOf(ProfileError);
      const problems = (err as ProfileError).problems;
      expect(problems).toEqual(
        expect.arrayContaining([expect.stringContaining('personal.email'), expect.stringContaining('experience.totalYears')]),
      );
    }
  });

  it('rejects an invalid regex in defaultAnswers', () => {
    expect(() => parseProfile(example.replace('match: "notice period"', 'match: "(unclosed"'))).toThrowError(/defaultAnswers\.0\.match/);
  });
});

describe('renderProfileForPrompt', () => {
  it('omits email and phone and keeps the rest', () => {
    const text = renderProfileForPrompt(parseProfile(example));
    expect(text).not.toContain('jane@example.com');
    expect(text).not.toContain('9999999999');
    expect(text).toContain('fullName: Jane Doe');
    expect(text).toContain('noticePeriodDays: 30');
  });
});
```

- [ ] **Step 2: Run the test to verify it fails**

Run: `npx vitest run tests/unit/config/profile.test.ts`
Expected: FAIL, cannot find module `src/config/profile`.

- [ ] **Step 3: Create src/config/profile.ts**

```ts
import { readFileSync } from 'node:fs';
import { parse as parseYaml, stringify as stringifyYaml } from 'yaml';
import { z } from 'zod';

const defaultAnswerSchema = z.object({
  match: z.string().min(1).refine(
    (pattern) => {
      try {
        new RegExp(pattern, 'i');
        return true;
      } catch {
        return false;
      }
    },
    { message: 'must be a valid regular expression' },
  ),
  answer: z.string().min(1),
});

export const profileSchema = z.object({
  personal: z.object({
    fullName: z.string().min(1),
    email: z.string().email(),
    phone: z.string().min(1),
    currentLocation: z.string().min(1),
    preferredLocations: z.array(z.string()).default([]),
    willingToRelocate: z.boolean().default(false),
  }),
  experience: z.object({
    totalYears: z.number().min(0),
    currentTitle: z.string().optional(),
    currentCompany: z.string().optional(),
    currentCtcLpa: z.number().min(0).optional(),
    expectedCtcLpa: z.number().min(0).optional(),
    noticePeriodDays: z.number().int().min(0).optional(),
    servingNotice: z.boolean().default(false),
  }),
  skills: z.array(z.string()).default([]),
  education: z
    .array(z.object({ degree: z.string(), institute: z.string().optional(), year: z.number().int().optional() }))
    .default([]),
  summary: z.string().optional(),
  defaultAnswers: z.array(defaultAnswerSchema).default([]),
});

export type Profile = z.infer<typeof profileSchema>;

export class ProfileError extends Error {
  constructor(public readonly problems: string[]) {
    super(`Invalid profile:\n- ${problems.join('\n- ')}`);
    this.name = 'ProfileError';
  }
}

export function parseProfile(yamlText: string): Profile {
  let data: unknown;
  try {
    data = parseYaml(yamlText);
  } catch (err) {
    throw new ProfileError([`not valid YAML: ${err instanceof Error ? err.message : String(err)}`]);
  }
  const result = profileSchema.safeParse(data);
  if (!result.success) {
    throw new ProfileError(result.error.issues.map((i) => `${i.path.join('.') || '(root)'}: ${i.message}`));
  }
  return result.data;
}

export function loadProfile(path: string): Profile {
  let text: string;
  try {
    text = readFileSync(path, 'utf8');
  } catch {
    throw new ProfileError([`cannot read profile at ${path}. Copy profile/profile.example.yaml to that path and fill it in.`]);
  }
  return parseProfile(text);
}

export function renderProfileForPrompt(profile: Profile): string {
  const { email: _email, phone: _phone, ...personal } = profile.personal;
  return stringifyYaml({ ...profile, personal });
}
```

- [ ] **Step 4: Run the test to verify it passes**

Run: `npx vitest run tests/unit/config/profile.test.ts`
Expected: PASS (5 tests).

- [ ] **Step 5: Typecheck and commit**

```bash
npm run typecheck
git add src/config/profile.ts tests/unit/config/profile.test.ts
git commit -m "feat: add profile loader with validation and prompt rendering"
```

---

### Task 5: JSONL helpers

**Files:**
- Create: `src/storage/jsonl.ts`
- Test: `tests/unit/storage/jsonl.test.ts`

**Interfaces:**
- Consumes: nothing from `src`.
- Produces: `appendJsonl(path: string, record: unknown): Promise<void>` (creates parent dirs), `readJsonl<T>(path: string, onBadLine?: (line: string, lineNumber: number) => void): Promise<T[]>` (missing file yields `[]`).

- [ ] **Step 1: Write the failing test**

`tests/unit/storage/jsonl.test.ts`:

```ts
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { appendJsonl, readJsonl } from '../../../src/storage/jsonl';

let dir: string;
beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), 'jaa-jsonl-'));
});
afterEach(async () => {
  await rm(dir, { recursive: true, force: true });
});

describe('jsonl', () => {
  it('appends one line per record and creates parent directories', async () => {
    const path = join(dir, 'nested', 'log.jsonl');
    await appendJsonl(path, { a: 1 });
    await appendJsonl(path, { b: 'two' });
    expect(await readFile(path, 'utf8')).toBe('{"a":1}\n{"b":"two"}\n');
  });

  it('reads records back in order', async () => {
    const path = join(dir, 'log.jsonl');
    await appendJsonl(path, { n: 1 });
    await appendJsonl(path, { n: 2 });
    expect(await readJsonl<{ n: number }>(path)).toEqual([{ n: 1 }, { n: 2 }]);
  });

  it('returns an empty list for a missing file', async () => {
    expect(await readJsonl(join(dir, 'missing.jsonl'))).toEqual([]);
  });

  it('skips a malformed line and reports it', async () => {
    const path = join(dir, 'log.jsonl');
    await writeFile(path, '{"n":1}\n{"n":2\n', 'utf8');
    const onBadLine = vi.fn();
    expect(await readJsonl(path, onBadLine)).toEqual([{ n: 1 }]);
    expect(onBadLine).toHaveBeenCalledWith('{"n":2', 2);
  });
});
```

- [ ] **Step 2: Run the test to verify it fails**

Run: `npx vitest run tests/unit/storage/jsonl.test.ts`
Expected: FAIL, cannot find module `src/storage/jsonl`.

- [ ] **Step 3: Create src/storage/jsonl.ts**

```ts
import { appendFile, mkdir, readFile } from 'node:fs/promises';
import { dirname } from 'node:path';

export async function appendJsonl(path: string, record: unknown): Promise<void> {
  await mkdir(dirname(path), { recursive: true });
  await appendFile(path, `${JSON.stringify(record)}\n`, 'utf8');
}

export async function readJsonl<T>(
  path: string,
  onBadLine?: (line: string, lineNumber: number) => void,
): Promise<T[]> {
  let text: string;
  try {
    text = await readFile(path, 'utf8');
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'ENOENT') return [];
    throw err;
  }
  const records: T[] = [];
  text.split('\n').forEach((line, index) => {
    if (!line.trim()) return;
    try {
      records.push(JSON.parse(line) as T);
    } catch {
      onBadLine?.(line, index + 1);
    }
  });
  return records;
}
```

- [ ] **Step 4: Run the test to verify it passes**

Run: `npx vitest run tests/unit/storage/jsonl.test.ts`
Expected: PASS (4 tests).

- [ ] **Step 5: Typecheck and commit**

```bash
npm run typecheck
git add src/storage/jsonl.ts tests/unit/storage/jsonl.test.ts
git commit -m "feat: add append-only jsonl helpers"
```

---

### Task 6: Application and Q&A stores

**Files:**
- Create: `src/storage/application-store.ts`, `src/storage/qa-store.ts`
- Test: `tests/unit/storage/application-store.test.ts`, `tests/unit/storage/qa-store.test.ts`

**Interfaces:**
- Consumes: `appendJsonl`, `readJsonl` from Task 5; `ApplicationRecord`, `QaRecord`, `PortalId` from `src/core/types`; `Logger` from `src/core/logger`.
- Produces: `class ApplicationStore { constructor(path: string, log?: Logger); append(record): Promise<void>; readAll(): Promise<ApplicationRecord[]>; appliedIds(portal: PortalId): Promise<Set<string>> }` and `class QaStore { constructor(path: string, log?: Logger); append(record): Promise<void>; readAll(): Promise<QaRecord[]>; forApplication(applicationId: string): Promise<QaRecord[]>; latestByKey(): Promise<Map<string, QaRecord>> }`. `latestByKey` ignores records whose answer source is `cache`.

- [ ] **Step 1: Write the failing application-store test**

`tests/unit/storage/application-store.test.ts`:

```ts
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { ApplicationStore } from '../../../src/storage/application-store';
import type { ApplicationRecord } from '../../../src/core/types';

let dir: string;
beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), 'jaa-apps-'));
});
afterEach(async () => {
  await rm(dir, { recursive: true, force: true });
});

function record(id: string, status: ApplicationRecord['status']): ApplicationRecord {
  return {
    id: `naukri:${id}`,
    runId: 'run-1',
    portal: 'naukri',
    job: { portal: 'naukri', id, title: 'Dev', company: 'Co', url: `https://example.com/${id}` },
    status,
    questionsAsked: 0,
    dryRun: false,
    startedAt: '2026-10-25T10:00:00.000Z',
    finishedAt: '2026-10-25T10:00:05.000Z',
  };
}

describe('ApplicationStore', () => {
  it('round-trips records', async () => {
    const store = new ApplicationStore(join(dir, 'applications.jsonl'));
    await store.append(record('1', 'applied'));
    await store.append(record('2', 'failed'));
    const all = await store.readAll();
    expect(all.map((r) => r.id)).toEqual(['naukri:1', 'naukri:2']);
  });

  it('indexes only applied job ids for the given portal', async () => {
    const store = new ApplicationStore(join(dir, 'applications.jsonl'));
    await store.append(record('1', 'applied'));
    await store.append(record('2', 'skipped'));
    await store.append(record('3', 'failed'));
    await store.append({ ...record('4', 'applied'), portal: 'indeed' });
    expect(await store.appliedIds('naukri')).toEqual(new Set(['1']));
    expect(await store.appliedIds('indeed')).toEqual(new Set(['4']));
  });
});
```

- [ ] **Step 2: Write the failing qa-store test**

`tests/unit/storage/qa-store.test.ts`:

```ts
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { QaStore } from '../../../src/storage/qa-store';
import type { Answer, QaRecord } from '../../../src/core/types';

let dir: string;
beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), 'jaa-qa-'));
});
afterEach(async () => {
  await rm(dir, { recursive: true, force: true });
});

function qa(applicationId: string, key: string, answer: Answer, at: string): QaRecord {
  return {
    applicationId,
    runId: 'run-1',
    question: { key, text: 'Q?', type: 'text', required: true },
    answer,
    at,
  };
}

describe('QaStore', () => {
  it('filters by application', async () => {
    const store = new QaStore(join(dir, 'qa-log.jsonl'));
    await store.append(qa('naukri:1', 'k1', { text: 'a', source: 'rule' }, '2026-10-25T10:00:00Z'));
    await store.append(qa('naukri:2', 'k1', { text: 'b', source: 'rule' }, '2026-10-25T10:01:00Z'));
    expect((await store.forApplication('naukri:2')).map((r) => r.answer.text)).toEqual(['b']);
  });

  it('keeps the latest record per key and ignores cache-sourced records', async () => {
    const store = new QaStore(join(dir, 'qa-log.jsonl'));
    await store.append(qa('naukri:1', 'k1', { text: 'old', source: 'ai', confidence: 0.9 }, '2026-10-25T10:00:00Z'));
    await store.append(qa('naukri:2', 'k1', { text: 'new', source: 'human' }, '2026-10-25T10:01:00Z'));
    await store.append(qa('naukri:3', 'k1', { text: 'new', source: 'cache' }, '2026-10-25T10:02:00Z'));
    await store.append(qa('naukri:3', 'k2', { text: 'x', source: 'rule' }, '2026-10-25T10:02:00Z'));
    const latest = await store.latestByKey();
    expect(latest.get('k1')?.answer).toEqual({ text: 'new', source: 'human' });
    expect(latest.get('k2')?.answer.text).toBe('x');
  });
});
```

- [ ] **Step 3: Run the tests to verify they fail**

Run: `npx vitest run tests/unit/storage`
Expected: FAIL, cannot find modules `application-store` and `qa-store`.

- [ ] **Step 4: Create src/storage/application-store.ts**

```ts
import type { Logger } from '../core/logger';
import type { ApplicationRecord, PortalId } from '../core/types';
import { appendJsonl, readJsonl } from './jsonl';

export class ApplicationStore {
  constructor(
    private readonly path: string,
    private readonly log?: Logger,
  ) {}

  async append(record: ApplicationRecord): Promise<void> {
    await appendJsonl(this.path, record);
  }

  async readAll(): Promise<ApplicationRecord[]> {
    return readJsonl<ApplicationRecord>(this.path, (_line, lineNumber) =>
      this.log?.warn(`skipping malformed line ${lineNumber} in ${this.path}`),
    );
  }

  async appliedIds(portal: PortalId): Promise<Set<string>> {
    const ids = new Set<string>();
    for (const record of await this.readAll()) {
      if (record.portal === portal && record.status === 'applied') ids.add(record.job.id);
    }
    return ids;
  }
}
```

- [ ] **Step 5: Create src/storage/qa-store.ts**

```ts
import type { Logger } from '../core/logger';
import type { QaRecord } from '../core/types';
import { appendJsonl, readJsonl } from './jsonl';

export class QaStore {
  constructor(
    private readonly path: string,
    private readonly log?: Logger,
  ) {}

  async append(record: QaRecord): Promise<void> {
    await appendJsonl(this.path, record);
  }

  async readAll(): Promise<QaRecord[]> {
    return readJsonl<QaRecord>(this.path, (_line, lineNumber) =>
      this.log?.warn(`skipping malformed line ${lineNumber} in ${this.path}`),
    );
  }

  async forApplication(applicationId: string): Promise<QaRecord[]> {
    return (await this.readAll()).filter((r) => r.applicationId === applicationId);
  }

  async latestByKey(): Promise<Map<string, QaRecord>> {
    const latest = new Map<string, QaRecord>();
    for (const record of await this.readAll()) {
      if (record.answer.source === 'cache') continue;
      const existing = latest.get(record.question.key);
      if (!existing || existing.at <= record.at) latest.set(record.question.key, record);
    }
    return latest;
  }
}
```

- [ ] **Step 6: Run the tests to verify they pass**

Run: `npx vitest run tests/unit/storage`
Expected: PASS (8 tests).

- [ ] **Step 7: Typecheck and commit**

```bash
npm run typecheck
git add src/storage tests/unit/storage
git commit -m "feat: add application and qa stores over jsonl"
```

---

### Task 7: AI types and the OpenAI-compatible client

**Files:**
- Create: `src/ai/types.ts`, `src/ai/openai-compatible-client.ts`
- Test: `tests/unit/ai/openai-compatible-client.test.ts`

**Interfaces:**
- Consumes: `AiProviderConfig` from `src/config/env`.
- Produces: `ChatMessage { role: 'system' | 'user' | 'assistant'; content: string }`, `ChatOptions { timeoutMs: number; temperature?: number; maxTokens?: number }`, `ChatResult { text; provider; model }`, `ProviderErrorKind`, `class ProviderError extends Error { provider; kind; status?; retryAfterSeconds? }`, `class AllProvidersExhausted extends Error`, `interface ChatClient { complete(provider, messages, options): Promise<string> }`, `classifyHttpError(status: number, body: string): ProviderErrorKind`, `parseRetryAfter(header: string | null, now?: Date): number | undefined`, `class OpenAiCompatibleClient implements ChatClient { constructor(fetchFn?: typeof fetch) }`.

- [ ] **Step 1: Create src/ai/types.ts**

```ts
import type { AiProviderConfig } from '../config/env';

export interface ChatMessage {
  role: 'system' | 'user' | 'assistant';
  content: string;
}

export interface ChatOptions {
  timeoutMs: number;
  temperature?: number;
  maxTokens?: number;
}

export interface ChatResult {
  text: string;
  provider: string;
  model: string;
}

export type ProviderErrorKind = 'rate_limited' | 'exhausted' | 'bad_key' | 'transient' | 'client_error' | 'empty';

export class ProviderError extends Error {
  constructor(
    public readonly provider: string,
    public readonly kind: ProviderErrorKind,
    message: string,
    public readonly status?: number,
    public readonly retryAfterSeconds?: number,
  ) {
    super(message);
    this.name = 'ProviderError';
  }
}

export class AllProvidersExhausted extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'AllProvidersExhausted';
  }
}

export interface ChatClient {
  complete(provider: AiProviderConfig, messages: ChatMessage[], options: ChatOptions): Promise<string>;
}
```

- [ ] **Step 2: Write the failing client test**

`tests/unit/ai/openai-compatible-client.test.ts`:

```ts
import { describe, expect, it, vi } from 'vitest';
import {
  classifyHttpError,
  OpenAiCompatibleClient,
  parseRetryAfter,
} from '../../../src/ai/openai-compatible-client';
import { ProviderError } from '../../../src/ai/types';

const provider = { name: 'groq', baseUrl: 'https://groq.test/v1/', apiKey: 'test-key', model: 'test-model' };
const messages = [{ role: 'user' as const, content: 'hi' }];

function jsonResponse(status: number, body: unknown, headers: Record<string, string> = {}) {
  return new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json', ...headers } });
}

async function failure(fetchFn: typeof fetch, timeoutMs = 1000): Promise<ProviderError> {
  try {
    await new OpenAiCompatibleClient(fetchFn).complete(provider, messages, { timeoutMs });
  } catch (err) {
    if (err instanceof ProviderError) return err;
    throw err;
  }
  throw new Error('expected a ProviderError');
}

describe('classifyHttpError', () => {
  it('maps statuses to kinds', () => {
    expect(classifyHttpError(429, '')).toBe('rate_limited');
    expect(classifyHttpError(402, '')).toBe('exhausted');
    expect(classifyHttpError(403, '{"error":"quota exceeded"}')).toBe('exhausted');
    expect(classifyHttpError(403, 'forbidden')).toBe('client_error');
    expect(classifyHttpError(401, '')).toBe('bad_key');
    expect(classifyHttpError(408, '')).toBe('transient');
    expect(classifyHttpError(500, '')).toBe('transient');
    expect(classifyHttpError(503, '')).toBe('transient');
    expect(classifyHttpError(400, '')).toBe('client_error');
  });
});

describe('parseRetryAfter', () => {
  it('reads seconds', () => {
    expect(parseRetryAfter('12')).toBe(12);
  });
  it('reads an HTTP date relative to now', () => {
    const now = new Date('2026-10-25T10:00:00Z');
    expect(parseRetryAfter('Sun, 25 Oct 2026 10:00:30 GMT', now)).toBe(30);
  });
  it('returns undefined for missing or junk values', () => {
    expect(parseRetryAfter(null)).toBeUndefined();
    expect(parseRetryAfter('soon')).toBeUndefined();
  });
  it('never returns less than one second', () => {
    expect(parseRetryAfter('0')).toBe(1);
  });
});

describe('OpenAiCompatibleClient', () => {
  it('posts to chat/completions with a bearer token and returns the content', async () => {
    const fetchFn = vi.fn(async () => jsonResponse(200, { choices: [{ message: { content: ' hello ' } }] }));
    const text = await new OpenAiCompatibleClient(fetchFn as unknown as typeof fetch).complete(provider, messages, {
      timeoutMs: 1000,
      temperature: 0.2,
      maxTokens: 50,
    });
    expect(text).toBe(' hello ');
    const [url, init] = fetchFn.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe('https://groq.test/v1/chat/completions');
    expect(init.method).toBe('POST');
    expect((init.headers as Record<string, string>).authorization).toBe('Bearer test-key');
    expect(JSON.parse(init.body as string)).toEqual({ model: 'test-model', messages, temperature: 0.2, max_tokens: 50 });
  });

  it('turns a 429 into rate_limited with retry-after', async () => {
    const err = await failure(async () => jsonResponse(429, { error: 'slow down' }, { 'retry-after': '7' }));
    expect(err.kind).toBe('rate_limited');
    expect(err.status).toBe(429);
    expect(err.retryAfterSeconds).toBe(7);
    expect(err.provider).toBe('groq');
  });

  it('turns a 401 into bad_key', async () => {
    expect((await failure(async () => jsonResponse(401, {}))).kind).toBe('bad_key');
  });

  it('turns a network error into transient', async () => {
    const err = await failure(async () => {
      throw new TypeError('fetch failed');
    });
    expect(err.kind).toBe('transient');
    expect(err.message).toContain('fetch failed');
  });

  it('turns a timeout into transient', async () => {
    const neverResolves = (_url: unknown, init?: RequestInit) =>
      new Promise<Response>((_resolve, reject) => {
        init?.signal?.addEventListener('abort', () => reject(new DOMException('aborted', 'AbortError')));
      });
    expect((await failure(neverResolves as unknown as typeof fetch, 5)).kind).toBe('transient');
  });

  it('turns an empty reply into empty', async () => {
    expect((await failure(async () => jsonResponse(200, { choices: [{ message: { content: '  ' } }] }))).kind).toBe('empty');
    expect((await failure(async () => jsonResponse(200, { choices: [] }))).kind).toBe('empty');
  });

  it('never puts the api key in the error message', async () => {
    const err = await failure(async () => jsonResponse(500, { error: 'boom' }));
    expect(err.message).not.toContain('test-key');
  });
});
```

- [ ] **Step 3: Run the test to verify it fails**

Run: `npx vitest run tests/unit/ai/openai-compatible-client.test.ts`
Expected: FAIL, cannot find module `src/ai/openai-compatible-client`.

- [ ] **Step 4: Create src/ai/openai-compatible-client.ts**

```ts
import type { AiProviderConfig } from '../config/env';
import { ProviderError, type ChatClient, type ChatMessage, type ChatOptions, type ProviderErrorKind } from './types';

export function classifyHttpError(status: number, body: string): ProviderErrorKind {
  if (status === 429) return 'rate_limited';
  if (status === 402) return 'exhausted';
  if (status === 403 && /quota|credit|billing|exhaust/i.test(body)) return 'exhausted';
  if (status === 401) return 'bad_key';
  if (status === 408 || status >= 500) return 'transient';
  return 'client_error';
}

export function parseRetryAfter(header: string | null, now: Date = new Date()): number | undefined {
  if (!header) return undefined;
  const trimmed = header.trim();
  if (/^\d+$/.test(trimmed)) return Math.max(1, Number(trimmed));
  const at = Date.parse(trimmed);
  if (Number.isNaN(at)) return undefined;
  return Math.max(1, Math.ceil((at - now.getTime()) / 1000));
}

interface ChatCompletionResponse {
  choices?: Array<{ message?: { content?: unknown } }>;
}

export class OpenAiCompatibleClient implements ChatClient {
  constructor(private readonly fetchFn: typeof fetch = fetch) {}

  async complete(provider: AiProviderConfig, messages: ChatMessage[], options: ChatOptions): Promise<string> {
    const url = `${provider.baseUrl.replace(/\/+$/, '')}/chat/completions`;
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), options.timeoutMs);
    let response: Response;
    try {
      response = await this.fetchFn(url, {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          authorization: `Bearer ${provider.apiKey}`,
        },
        body: JSON.stringify({
          model: provider.model,
          messages,
          temperature: options.temperature ?? 0.1,
          max_tokens: options.maxTokens ?? 200,
        }),
        signal: controller.signal,
      });
    } catch (err) {
      const reason = err instanceof Error ? err.message : String(err);
      const detail = controller.signal.aborted ? `timed out after ${options.timeoutMs}ms` : `network error: ${reason}`;
      throw new ProviderError(provider.name, 'transient', detail);
    } finally {
      clearTimeout(timer);
    }

    if (!response.ok) {
      const body = await response.text().catch(() => '');
      const kind = classifyHttpError(response.status, body);
      throw new ProviderError(
        provider.name,
        kind,
        `HTTP ${response.status}: ${body.slice(0, 200)}`,
        response.status,
        parseRetryAfter(response.headers.get('retry-after')),
      );
    }

    let json: ChatCompletionResponse;
    try {
      json = (await response.json()) as ChatCompletionResponse;
    } catch {
      throw new ProviderError(provider.name, 'empty', 'reply body was not JSON', response.status);
    }
    const content = json.choices?.[0]?.message?.content;
    if (typeof content !== 'string' || content.trim() === '') {
      throw new ProviderError(provider.name, 'empty', 'reply had no content', response.status);
    }
    return content;
  }
}
```

- [ ] **Step 5: Run the test to verify it passes**

Run: `npx vitest run tests/unit/ai/openai-compatible-client.test.ts`
Expected: PASS (12 tests).

- [ ] **Step 6: Typecheck and commit**

```bash
npm run typecheck
git add src/ai/types.ts src/ai/openai-compatible-client.ts tests/unit/ai/openai-compatible-client.test.ts
git commit -m "feat: add openai-compatible chat client with error classification"
```

---

### Task 8: Provider state file

**Files:**
- Create: `src/ai/provider-state.ts`
- Test: `tests/unit/ai/provider-state.test.ts`

**Interfaces:**
- Consumes: nothing from `src`.
- Produces: `ProviderStateEntry { cooldownUntil: string | null; consecutiveRateLimits: number; lastSuccessAt: string | null; totals: { calls; successes; rateLimits; failures } }`, `ProviderStateFile { providers: Record<string, ProviderStateEntry> }`, `interface ProviderStatePersistence { load(): Promise<ProviderStateFile>; save(state): Promise<void> }`, `emptyProviderState(): ProviderStateEntry`, `class ProviderStateStore implements ProviderStatePersistence { constructor(path: string) }`.

- [ ] **Step 1: Write the failing test**

`tests/unit/ai/provider-state.test.ts`:

```ts
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { emptyProviderState, ProviderStateStore } from '../../../src/ai/provider-state';

let dir: string;
beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), 'jaa-state-'));
});
afterEach(async () => {
  await rm(dir, { recursive: true, force: true });
});

describe('ProviderStateStore', () => {
  it('returns an empty state when the file is missing', async () => {
    expect(await new ProviderStateStore(join(dir, 'ai-state.json')).load()).toEqual({ providers: {} });
  });

  it('round-trips state and leaves no temp file behind', async () => {
    const path = join(dir, 'nested', 'ai-state.json');
    const store = new ProviderStateStore(path);
    const entry = { ...emptyProviderState(), cooldownUntil: '2026-10-25T10:01:00.000Z', consecutiveRateLimits: 1 };
    await store.save({ providers: { groq: entry } });
    expect(await store.load()).toEqual({ providers: { groq: entry } });
    expect(await readdir(join(dir, 'nested'))).toEqual(['ai-state.json']);
    expect(JSON.parse(await readFile(path, 'utf8')).providers.groq.consecutiveRateLimits).toBe(1);
  });

  it('treats a corrupt file as empty', async () => {
    const path = join(dir, 'ai-state.json');
    await writeFile(path, '{not json', 'utf8');
    expect(await new ProviderStateStore(path).load()).toEqual({ providers: {} });
  });
});
```

- [ ] **Step 2: Run the test to verify it fails**

Run: `npx vitest run tests/unit/ai/provider-state.test.ts`
Expected: FAIL, cannot find module `src/ai/provider-state`.

- [ ] **Step 3: Create src/ai/provider-state.ts**

```ts
import { mkdir, readFile, rename, writeFile } from 'node:fs/promises';
import { dirname } from 'node:path';

export interface ProviderStateEntry {
  cooldownUntil: string | null;
  consecutiveRateLimits: number;
  lastSuccessAt: string | null;
  totals: { calls: number; successes: number; rateLimits: number; failures: number };
}

export interface ProviderStateFile {
  providers: Record<string, ProviderStateEntry>;
}

export interface ProviderStatePersistence {
  load(): Promise<ProviderStateFile>;
  save(state: ProviderStateFile): Promise<void>;
}

export function emptyProviderState(): ProviderStateEntry {
  return {
    cooldownUntil: null,
    consecutiveRateLimits: 0,
    lastSuccessAt: null,
    totals: { calls: 0, successes: 0, rateLimits: 0, failures: 0 },
  };
}

export class ProviderStateStore implements ProviderStatePersistence {
  constructor(private readonly path: string) {}

  async load(): Promise<ProviderStateFile> {
    let text: string;
    try {
      text = await readFile(this.path, 'utf8');
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code === 'ENOENT') return { providers: {} };
      throw err;
    }
    try {
      const parsed = JSON.parse(text) as Partial<ProviderStateFile>;
      if (parsed && typeof parsed === 'object' && parsed.providers && typeof parsed.providers === 'object') {
        return { providers: parsed.providers };
      }
    } catch {
      // fall through: a corrupt file is treated as empty
    }
    return { providers: {} };
  }

  async save(state: ProviderStateFile): Promise<void> {
    await mkdir(dirname(this.path), { recursive: true });
    const tmp = `${this.path}.tmp`;
    await writeFile(tmp, JSON.stringify(state, null, 2), 'utf8');
    await rename(tmp, this.path);
  }
}
```

- [ ] **Step 4: Run the test to verify it passes**

Run: `npx vitest run tests/unit/ai/provider-state.test.ts`
Expected: PASS (3 tests).

- [ ] **Step 5: Typecheck and commit**

```bash
npm run typecheck
git add src/ai/provider-state.ts tests/unit/ai/provider-state.test.ts
git commit -m "feat: add persisted provider state store"
```

---

### Task 9: Provider chain with fallback and cooldowns

**Files:**
- Create: `src/ai/provider-chain.ts`
- Test: `tests/unit/ai/provider-chain.test.ts`

**Interfaces:**
- Consumes: `ChatClient`, `ChatMessage`, `ChatResult`, `ProviderError`, `AllProvidersExhausted`, `ProviderErrorKind` from Task 7; `ProviderStatePersistence`, `ProviderStateFile`, `ProviderStateEntry`, `emptyProviderState` from Task 8; `AiProviderConfig` from Task 3; `Logger` from Task 2.
- Produces: `ProviderChainOptions { baseCooldownSeconds; maxCooldownSeconds; timeoutMs; log?: Logger; now?: () => Date }`, `CompleteOptions { exclude?: string[]; temperature?: number; maxTokens?: number }`, `cooldownSeconds(kind, consecutiveRateLimits, retryAfterSeconds, opts): number`, `class ProviderChain { constructor(providers, client, store, options); init(): Promise<void>; complete(messages, options?): Promise<ChatResult>; completeWith(providerName, messages, options?): Promise<ChatResult>; snapshot(): ProviderSnapshot[] }` where `ProviderSnapshot = { provider; model; cooldownUntil; disabled: string | null; calls; successes; rateLimits; failures }`.

- [ ] **Step 1: Write the failing test**

`tests/unit/ai/provider-chain.test.ts`:

```ts
import { describe, expect, it } from 'vitest';
import { cooldownSeconds, ProviderChain } from '../../../src/ai/provider-chain';
import type { ProviderStateFile, ProviderStatePersistence } from '../../../src/ai/provider-state';
import { AllProvidersExhausted, ProviderError, type ChatClient, type ProviderErrorKind } from '../../../src/ai/types';
import type { AiProviderConfig } from '../../../src/config/env';

type Scripted = string | ProviderError;

class FakeClient implements ChatClient {
  calls: string[] = [];
  constructor(private readonly script: Record<string, Scripted[]>) {}
  async complete(provider: AiProviderConfig): Promise<string> {
    this.calls.push(provider.name);
    const next = this.script[provider.name]?.shift();
    if (next === undefined) throw new ProviderError(provider.name, 'transient', 'no scripted reply');
    if (next instanceof ProviderError) throw next;
    return next;
  }
}

class MemoryStore implements ProviderStatePersistence {
  state: ProviderStateFile = { providers: {} };
  async load() {
    return this.state;
  }
  async save(state: ProviderStateFile) {
    this.state = JSON.parse(JSON.stringify(state));
  }
}

const provider = (name: string): AiProviderConfig => ({ name, baseUrl: `https://${name}.test/v1`, apiKey: 'k', model: `${name}-model` });
const providers = [provider('groq'), provider('gemini'), provider('openrouter')];
const fail = (name: string, kind: ProviderErrorKind, retryAfterSeconds?: number) =>
  new ProviderError(name, kind, kind, undefined, retryAfterSeconds);
const messages = [{ role: 'user' as const, content: 'hi' }];

async function makeChain(script: Record<string, Scripted[]>, clock = { now: new Date('2026-10-25T10:00:00Z') }, store = new MemoryStore()) {
  const client = new FakeClient(script);
  const chain = new ProviderChain(providers, client, store, {
    baseCooldownSeconds: 60,
    maxCooldownSeconds: 3600,
    timeoutMs: 1000,
    now: () => clock.now,
  });
  await chain.init();
  return { chain, client, store, clock };
}

describe('cooldownSeconds', () => {
  const opts = { baseCooldownSeconds: 60, maxCooldownSeconds: 3600 };
  it('doubles per consecutive rate limit and caps at the maximum', () => {
    expect(cooldownSeconds('rate_limited', 1, undefined, opts)).toBe(60);
    expect(cooldownSeconds('rate_limited', 2, undefined, opts)).toBe(120);
    expect(cooldownSeconds('rate_limited', 3, undefined, opts)).toBe(240);
    expect(cooldownSeconds('rate_limited', 20, undefined, opts)).toBe(3600);
  });
  it('prefers retry-after when present', () => {
    expect(cooldownSeconds('rate_limited', 5, 15, opts)).toBe(15);
  });
  it('uses the maximum for exhausted and thirty seconds for transient', () => {
    expect(cooldownSeconds('exhausted', 0, undefined, opts)).toBe(3600);
    expect(cooldownSeconds('transient', 0, undefined, opts)).toBe(30);
    expect(cooldownSeconds('empty', 0, undefined, opts)).toBe(30);
  });
});

describe('ProviderChain', () => {
  it('uses the first provider when it succeeds', async () => {
    const { chain, client } = await makeChain({ groq: ['hello'] });
    expect(await chain.complete(messages)).toEqual({ text: 'hello', provider: 'groq', model: 'groq-model' });
    expect(client.calls).toEqual(['groq']);
  });

  it('falls through on a rate limit and cools the first provider down', async () => {
    const { chain, client, store } = await makeChain({ groq: [fail('groq', 'rate_limited')], gemini: ['from gemini'] });
    expect((await chain.complete(messages)).provider).toBe('gemini');
    expect(client.calls).toEqual(['groq', 'gemini']);
    expect(store.state.providers.groq.cooldownUntil).toBe('2026-10-25T10:01:00.000Z');
    expect(store.state.providers.groq.totals).toEqual({ calls: 1, successes: 0, rateLimits: 1, failures: 0 });
    expect(store.state.providers.gemini.totals.successes).toBe(1);
  });

  it('skips a cooling provider without calling it, then uses it again after the cooldown', async () => {
    const clock = { now: new Date('2026-10-25T10:00:00Z') };
    const { chain, client } = await makeChain({ groq: [fail('groq', 'rate_limited'), 'groq again'], gemini: ['g1', 'g2'] }, clock);
    await chain.complete(messages);
    clock.now = new Date('2026-10-25T10:00:30Z');
    expect((await chain.complete(messages)).provider).toBe('gemini');
    clock.now = new Date('2026-10-25T10:01:01Z');
    expect((await chain.complete(messages)).text).toBe('groq again');
    expect(client.calls).toEqual(['groq', 'gemini', 'gemini', 'groq']);
  });

  it('doubles the cooldown on consecutive rate limits and resets it on success', async () => {
    const clock = { now: new Date('2026-10-25T10:00:00Z') };
    const { chain, store } = await makeChain(
      { groq: [fail('groq', 'rate_limited'), fail('groq', 'rate_limited'), 'ok'], gemini: ['g', 'g'] },
      clock,
    );
    await chain.complete(messages);
    clock.now = new Date('2026-10-25T10:02:00Z');
    await chain.complete(messages);
    expect(store.state.providers.groq.cooldownUntil).toBe('2026-10-25T10:04:00.000Z');
    clock.now = new Date('2026-10-25T10:05:00Z');
    await chain.complete(messages);
    expect(store.state.providers.groq.consecutiveRateLimits).toBe(0);
    expect(store.state.providers.groq.cooldownUntil).toBeNull();
  });

  it('honours retry-after', async () => {
    const { chain, store } = await makeChain({ groq: [fail('groq', 'rate_limited', 7)], gemini: ['g'] });
    await chain.complete(messages);
    expect(store.state.providers.groq.cooldownUntil).toBe('2026-10-25T10:00:07.000Z');
  });

  it('applies the maximum cooldown when a provider is exhausted', async () => {
    const { chain, store } = await makeChain({ groq: [fail('groq', 'exhausted')], gemini: ['g'] });
    await chain.complete(messages);
    expect(store.state.providers.groq.cooldownUntil).toBe('2026-10-25T11:00:00.000Z');
  });

  it('disables a provider with a bad key for the rest of the run without persisting it', async () => {
    const { chain, client, store } = await makeChain({ groq: [fail('groq', 'bad_key')], gemini: ['g1', 'g2'] });
    await chain.complete(messages);
    await chain.complete(messages);
    expect(client.calls).toEqual(['groq', 'gemini', 'gemini']);
    expect(chain.snapshot()[0].disabled).toContain('bad key');
    expect(store.state.providers.groq.cooldownUntil).toBeNull();
  });

  it('disables a provider after three client errors', async () => {
    const errs = [fail('groq', 'client_error'), fail('groq', 'client_error'), fail('groq', 'client_error')];
    const { chain, client } = await makeChain({ groq: errs, gemini: ['g', 'g', 'g', 'g'] });
    for (let i = 0; i < 4; i += 1) await chain.complete(messages);
    expect(client.calls.filter((c) => c === 'groq')).toHaveLength(3);
    expect(chain.snapshot()[0].disabled).toContain('client errors');
  });

  it('skips excluded providers', async () => {
    const { chain, client } = await makeChain({ groq: ['no'], gemini: ['yes'] });
    expect((await chain.complete(messages, { exclude: ['groq'] })).text).toBe('yes');
    expect(client.calls).toEqual(['gemini']);
  });

  it('throws AllProvidersExhausted with every reason when nothing is available', async () => {
    const { chain } = await makeChain({
      groq: [fail('groq', 'rate_limited')],
      gemini: [fail('gemini', 'transient')],
      openrouter: [fail('openrouter', 'exhausted')],
    });
    await expect(chain.complete(messages)).rejects.toThrowError(AllProvidersExhausted);
    await expect(chain.complete(messages)).rejects.toThrowError(/groq: cooling down.*gemini: cooling down.*openrouter: cooling down/s);
  });

  it('targets a single provider with completeWith', async () => {
    const { chain, client } = await makeChain({ gemini: ['only gemini'] });
    expect((await chain.completeWith('gemini', messages)).text).toBe('only gemini');
    expect(client.calls).toEqual(['gemini']);
    await expect(chain.completeWith('nope', messages)).rejects.toThrowError(/unknown provider/);
  });

  it('respects a cooldown persisted by an earlier instance', async () => {
    const store = new MemoryStore();
    const first = await makeChain({ groq: [fail('groq', 'rate_limited')], gemini: ['g'] }, undefined, store);
    await first.chain.complete(messages);
    const second = await makeChain({ groq: ['should not be called'], gemini: ['g2'] }, undefined, store);
    expect((await second.chain.complete(messages)).text).toBe('g2');
    expect(second.client.calls).toEqual(['gemini']);
  });
});
```

- [ ] **Step 2: Run the test to verify it fails**

Run: `npx vitest run tests/unit/ai/provider-chain.test.ts`
Expected: FAIL, cannot find module `src/ai/provider-chain`.

- [ ] **Step 3: Create src/ai/provider-chain.ts**

```ts
import type { AiProviderConfig } from '../config/env';
import type { Logger } from '../core/logger';
import { emptyProviderState, type ProviderStateEntry, type ProviderStateFile, type ProviderStatePersistence } from './provider-state';
import { AllProvidersExhausted, ProviderError, type ChatClient, type ChatMessage, type ChatResult, type ProviderErrorKind } from './types';

export interface ProviderChainOptions {
  baseCooldownSeconds: number;
  maxCooldownSeconds: number;
  timeoutMs: number;
  log?: Logger;
  now?: () => Date;
}

export interface CompleteOptions {
  exclude?: string[];
  temperature?: number;
  maxTokens?: number;
}

export interface ProviderSnapshot {
  provider: string;
  model: string;
  cooldownUntil: string | null;
  disabled: string | null;
  calls: number;
  successes: number;
  rateLimits: number;
  failures: number;
}

const TRANSIENT_COOLDOWN_SECONDS = 30;
const MAX_CLIENT_ERRORS_PER_RUN = 3;

export function cooldownSeconds(
  kind: ProviderErrorKind,
  consecutiveRateLimits: number,
  retryAfterSeconds: number | undefined,
  opts: { baseCooldownSeconds: number; maxCooldownSeconds: number },
): number {
  switch (kind) {
    case 'rate_limited': {
      const exponential = opts.baseCooldownSeconds * 2 ** Math.max(0, consecutiveRateLimits - 1);
      return Math.min(opts.maxCooldownSeconds, retryAfterSeconds ?? exponential);
    }
    case 'exhausted':
      return opts.maxCooldownSeconds;
    case 'transient':
    case 'empty':
      return TRANSIENT_COOLDOWN_SECONDS;
    default:
      return 0;
  }
}

export class ProviderChain {
  private state: ProviderStateFile = { providers: {} };
  private readonly disabled = new Map<string, string>();
  private readonly clientErrors = new Map<string, number>();

  constructor(
    private readonly providers: AiProviderConfig[],
    private readonly client: ChatClient,
    private readonly store: ProviderStatePersistence,
    private readonly opts: ProviderChainOptions,
  ) {}

  async init(): Promise<void> {
    this.state = await this.store.load();
  }

  async complete(messages: ChatMessage[], options: CompleteOptions = {}): Promise<ChatResult> {
    const reasons: string[] = [];
    for (const provider of this.providers) {
      if (options.exclude?.includes(provider.name)) {
        reasons.push(`${provider.name}: excluded`);
        continue;
      }
      const unavailable = this.unavailableReason(provider.name);
      if (unavailable) {
        reasons.push(`${provider.name}: ${unavailable}`);
        continue;
      }
      try {
        return await this.attempt(provider, messages, options);
      } catch (err) {
        const e = err as ProviderError;
        reasons.push(`${provider.name}: ${e.kind} (${e.message})`);
      }
    }
    throw new AllProvidersExhausted(`no provider could answer: ${reasons.join('; ') || 'no providers configured'}`);
  }

  async completeWith(providerName: string, messages: ChatMessage[], options: CompleteOptions = {}): Promise<ChatResult> {
    const provider = this.providers.find((p) => p.name === providerName);
    if (!provider) throw new Error(`unknown provider "${providerName}"`);
    const unavailable = this.unavailableReason(providerName);
    if (unavailable) throw new ProviderError(providerName, 'transient', unavailable);
    return this.attempt(provider, messages, options);
  }

  snapshot(): ProviderSnapshot[] {
    return this.providers.map((p) => {
      const entry = this.entry(p.name);
      return {
        provider: p.name,
        model: p.model,
        cooldownUntil: entry.cooldownUntil,
        disabled: this.disabled.get(p.name) ?? null,
        ...entry.totals,
      };
    });
  }

  private unavailableReason(name: string): string | undefined {
    const disabled = this.disabled.get(name);
    if (disabled) return `disabled: ${disabled}`;
    const entry = this.entry(name);
    if (entry.cooldownUntil && new Date(entry.cooldownUntil).getTime() > this.now().getTime()) {
      return `cooling down until ${entry.cooldownUntil}`;
    }
    return undefined;
  }

  private async attempt(provider: AiProviderConfig, messages: ChatMessage[], options: CompleteOptions): Promise<ChatResult> {
    const entry = this.entry(provider.name);
    const now = this.now();
    entry.totals.calls += 1;
    try {
      const text = await this.client.complete(provider, messages, {
        timeoutMs: this.opts.timeoutMs,
        temperature: options.temperature,
        maxTokens: options.maxTokens,
      });
      entry.totals.successes += 1;
      entry.consecutiveRateLimits = 0;
      entry.cooldownUntil = null;
      entry.lastSuccessAt = now.toISOString();
      await this.store.save(this.state);
      this.opts.log?.debug(`ai: ${provider.name} answered`);
      return { text, provider: provider.name, model: provider.model };
    } catch (err) {
      const error =
        err instanceof ProviderError
          ? err
          : new ProviderError(provider.name, 'transient', err instanceof Error ? err.message : String(err));
      this.recordFailure(provider.name, entry, error, now);
      await this.store.save(this.state);
      this.opts.log?.warn(`ai: ${provider.name} failed (${error.kind}): ${error.message}`);
      throw error;
    }
  }

  private recordFailure(name: string, entry: ProviderStateEntry, error: ProviderError, now: Date): void {
    switch (error.kind) {
      case 'rate_limited':
        entry.consecutiveRateLimits += 1;
        entry.totals.rateLimits += 1;
        break;
      case 'bad_key':
        entry.totals.failures += 1;
        this.disabled.set(name, 'bad key (HTTP 401), check the API key in .env');
        return;
      case 'client_error': {
        entry.totals.failures += 1;
        const count = (this.clientErrors.get(name) ?? 0) + 1;
        this.clientErrors.set(name, count);
        if (count >= MAX_CLIENT_ERRORS_PER_RUN) this.disabled.set(name, `${count} client errors in this run`);
        return;
      }
      default:
        entry.totals.failures += 1;
    }
    const seconds = cooldownSeconds(error.kind, entry.consecutiveRateLimits, error.retryAfterSeconds, this.opts);
    entry.cooldownUntil = new Date(now.getTime() + seconds * 1000).toISOString();
  }

  private entry(name: string): ProviderStateEntry {
    const existing = this.state.providers[name];
    if (existing) return existing;
    const created = emptyProviderState();
    this.state.providers[name] = created;
    return created;
  }

  private now(): Date {
    return this.opts.now?.() ?? new Date();
  }
}
```

- [ ] **Step 4: Run the test to verify it passes**

Run: `npx vitest run tests/unit/ai/provider-chain.test.ts`
Expected: PASS (15 tests).

- [ ] **Step 5: Typecheck and commit**

```bash
npm run typecheck
git add src/ai/provider-chain.ts tests/unit/ai/provider-chain.test.ts
git commit -m "feat: add provider chain with fallback, cooldowns, and run-scoped disabling"
```

---

### Task 10: Prompt builder and reply parser

**Files:**
- Create: `src/ai/prompt.ts`, `src/ai/parse-answer.ts`
- Test: `tests/unit/ai/prompt.test.ts`, `tests/unit/ai/parse-answer.test.ts`

**Interfaces:**
- Consumes: `ChatMessage` from Task 7; `Question`, `JobRef`, `CHOICE_TYPES` from Task 2.
- Produces: `SYSTEM_PROMPT: string`, `buildMessages(input: { profileYaml: string; job: Pick<JobRef, 'title' | 'company'>; question: Question }): ChatMessage[]`, `buildCorrection(previousReply: string, problem: string): ChatMessage[]`, `type ParsedAnswer = { ok: true; optionIndexes?: number[]; text?: string; confidence: number } | { ok: false; problem: string }`, `extractJson(raw: string): unknown`, `matchesDateFormat(text: string, format: string): boolean`, `parseAnswer(raw: string, question: Question): ParsedAnswer`.

- [ ] **Step 1: Write the failing prompt test**

`tests/unit/ai/prompt.test.ts`:

```ts
import { describe, expect, it } from 'vitest';
import { buildCorrection, buildMessages, SYSTEM_PROMPT } from '../../../src/ai/prompt';
import type { Question } from '../../../src/core/types';

const job = { title: 'Frontend Developer', company: 'Example Pvt Ltd' };
const profileYaml = 'experience:\n  noticePeriodDays: 30\n';

describe('buildMessages', () => {
  it('starts with the system prompt and includes profile, job, and question', () => {
    const q: Question = { key: 'k', text: 'Notice period?', type: 'single', options: ['Immediate', '30 days'], required: true };
    const [system, user] = buildMessages({ profileYaml, job, question: q });
    expect(system).toEqual({ role: 'system', content: SYSTEM_PROMPT });
    expect(user.role).toBe('user');
    expect(user.content).toContain('noticePeriodDays: 30');
    expect(user.content).toContain('Frontend Developer at Example Pvt Ltd');
    expect(user.content).toContain('Question: Notice period?');
    expect(user.content).toContain('0. Immediate');
    expect(user.content).toContain('1. 30 days');
    expect(user.content).toContain('"optionIndexes": [<exactly one index>]');
  });

  it('asks for one or more indexes for multi questions', () => {
    const q: Question = { key: 'k', text: 'Skills?', type: 'multi', options: ['React', 'Vue'], required: true };
    expect(buildMessages({ profileYaml, job, question: q })[1].content).toContain('<one or more indexes>');
  });

  it('asks for text with a type hint for text, number, and date questions', () => {
    const text = (q: Question) => buildMessages({ profileYaml, job, question: q })[1].content;
    expect(text({ key: 'k', text: 'Why us?', type: 'text', required: true })).toContain('"text": "<answer>"');
    expect(text({ key: 'k', text: 'Years?', type: 'number', required: true })).toContain('digits only');
    expect(text({ key: 'k', text: 'Join date?', type: 'date', required: true, dateFormat: 'DD/MM/YYYY' })).toContain('DD/MM/YYYY');
  });
});

describe('buildCorrection', () => {
  it('echoes the bad reply and states the problem', () => {
    const [assistant, user] = buildCorrection('nope', 'reply is not a JSON object');
    expect(assistant).toEqual({ role: 'assistant', content: 'nope' });
    expect(user.role).toBe('user');
    expect(user.content).toContain('reply is not a JSON object');
  });
});
```

- [ ] **Step 2: Write the failing parse-answer test**

`tests/unit/ai/parse-answer.test.ts`:

```ts
import { describe, expect, it } from 'vitest';
import { extractJson, matchesDateFormat, parseAnswer } from '../../../src/ai/parse-answer';
import type { Question } from '../../../src/core/types';

const single: Question = { key: 'k', text: 'Notice?', type: 'single', options: ['Immediate', '30 days', '60 days'], required: true };
const multi: Question = { ...single, type: 'multi' };
const text: Question = { key: 'k', text: 'Why?', type: 'text', required: true };
const num: Question = { key: 'k', text: 'Years?', type: 'number', required: true };
const date: Question = { key: 'k', text: 'When?', type: 'date', required: true, dateFormat: 'DD/MM/YYYY' };

describe('extractJson', () => {
  it('handles fences and surrounding prose', () => {
    expect(extractJson('```json\n{"a":1}\n```')).toEqual({ a: 1 });
    expect(extractJson('Sure! {"a":1} hope that helps')).toEqual({ a: 1 });
    expect(extractJson('no json here')).toBeUndefined();
  });
});

describe('matchesDateFormat', () => {
  it('turns D, M, Y into digits and escapes separators', () => {
    expect(matchesDateFormat('25/10/2026', 'DD/MM/YYYY')).toBe(true);
    expect(matchesDateFormat('2026-10-25', 'DD/MM/YYYY')).toBe(false);
    expect(matchesDateFormat('2026-10-25', 'YYYY-MM-DD')).toBe(true);
  });
});

describe('parseAnswer', () => {
  it('accepts a valid single choice', () => {
    expect(parseAnswer('{"optionIndexes":[1],"confidence":0.9}', single)).toEqual({ ok: true, optionIndexes: [1], confidence: 0.9 });
  });

  it('rejects out of range, wrong count, and non-integer indexes', () => {
    expect(parseAnswer('{"optionIndexes":[3],"confidence":0.9}', single)).toMatchObject({ ok: false, problem: expect.stringContaining('between 0 and 2') });
    expect(parseAnswer('{"optionIndexes":[0,1],"confidence":0.9}', single)).toMatchObject({ ok: false, problem: expect.stringContaining('exactly one') });
    expect(parseAnswer('{"optionIndexes":[],"confidence":0.9}', multi)).toMatchObject({ ok: false, problem: expect.stringContaining('at least one') });
    expect(parseAnswer('{"optionIndexes":["1"],"confidence":0.9}', single)).toMatchObject({ ok: false, problem: expect.stringContaining('integers') });
  });

  it('deduplicates multi indexes', () => {
    expect(parseAnswer('{"optionIndexes":[0,2,0],"confidence":0.7}', multi)).toEqual({ ok: true, optionIndexes: [0, 2], confidence: 0.7 });
  });

  it('requires a confidence between 0 and 1', () => {
    expect(parseAnswer('{"optionIndexes":[1]}', single)).toMatchObject({ ok: false, problem: expect.stringContaining('confidence') });
    expect(parseAnswer('{"optionIndexes":[1],"confidence":2}', single)).toMatchObject({ ok: false });
  });

  it('accepts and trims text, rejects empty or too long text', () => {
    expect(parseAnswer('{"text":"  I like the stack. ","confidence":0.8}', text)).toEqual({ ok: true, text: 'I like the stack.', confidence: 0.8 });
    expect(parseAnswer('{"text":"","confidence":0.8}', text)).toMatchObject({ ok: false, problem: expect.stringContaining('non-empty') });
    expect(parseAnswer(`{"text":"${'x'.repeat(501)}","confidence":0.8}`, text)).toMatchObject({ ok: false, problem: expect.stringContaining('500') });
  });

  it('validates numbers and dates', () => {
    expect(parseAnswer('{"text":"2","confidence":0.8}', num)).toEqual({ ok: true, text: '2', confidence: 0.8 });
    expect(parseAnswer('{"text":"2 years","confidence":0.8}', num)).toMatchObject({ ok: false, problem: expect.stringContaining('number') });
    expect(parseAnswer('{"text":"25/10/2026","confidence":0.8}', date)).toEqual({ ok: true, text: '25/10/2026', confidence: 0.8 });
    expect(parseAnswer('{"text":"Oct 25","confidence":0.8}', date)).toMatchObject({ ok: false, problem: expect.stringContaining('DD/MM/YYYY') });
  });

  it('rejects non-JSON', () => {
    expect(parseAnswer('I think option 1', single)).toMatchObject({ ok: false, problem: expect.stringContaining('JSON') });
  });
});
```

- [ ] **Step 3: Run the tests to verify they fail**

Run: `npx vitest run tests/unit/ai/prompt.test.ts tests/unit/ai/parse-answer.test.ts`
Expected: FAIL, cannot find modules `src/ai/prompt` and `src/ai/parse-answer`.

- [ ] **Step 4: Create src/ai/prompt.ts**

```ts
import { CHOICE_TYPES, type JobRef, type Question } from '../core/types';
import type { ChatMessage } from './types';

export const SYSTEM_PROMPT = [
  'You answer job application screening questions on behalf of a candidate.',
  'Use only the candidate profile given to you.',
  'When the profile does not cover something, choose the answer most consistent with the profile.',
  'Never invent credentials, employers, or dates.',
  'Reply with a single JSON object and nothing else.',
].join(' ');

export interface PromptInput {
  profileYaml: string;
  job: Pick<JobRef, 'title' | 'company'>;
  question: Question;
}

export function buildMessages({ profileYaml, job, question }: PromptInput): ChatMessage[] {
  const lines: string[] = [
    'Candidate profile (YAML):',
    profileYaml.trim(),
    '',
    `Job: ${job.title} at ${job.company}`,
    '',
    `Question: ${question.text}`,
    `Question type: ${question.type}`,
  ];

  if (CHOICE_TYPES.has(question.type)) {
    lines.push('Options:');
    (question.options ?? []).forEach((option, index) => lines.push(`${index}. ${option}`));
    const shape = question.type === 'multi' ? '[<one or more indexes>]' : '[<exactly one index>]';
    lines.push('', `Reply as {"optionIndexes": ${shape}, "confidence": <number from 0 to 1>}`);
  } else {
    let hint = 'text must be short, at most 500 characters';
    if (question.type === 'number') hint = 'text must contain digits only';
    if (question.type === 'date' && question.dateFormat) hint = `text must be a date in the format ${question.dateFormat}`;
    lines.push('', `Reply as {"text": "<answer>", "confidence": <number from 0 to 1>} where ${hint}`);
  }

  return [
    { role: 'system', content: SYSTEM_PROMPT },
    { role: 'user', content: lines.join('\n') },
  ];
}

export function buildCorrection(previousReply: string, problem: string): ChatMessage[] {
  return [
    { role: 'assistant', content: previousReply },
    { role: 'user', content: `That reply was invalid: ${problem}. Reply again with only the JSON object in the required shape.` },
  ];
}
```

- [ ] **Step 5: Create src/ai/parse-answer.ts**

```ts
import { CHOICE_TYPES, type Question } from '../core/types';

export type ParsedAnswer =
  | { ok: true; optionIndexes?: number[]; text?: string; confidence: number }
  | { ok: false; problem: string };

const MAX_TEXT_LENGTH = 500;

export function extractJson(raw: string): unknown {
  const unfenced = raw.trim().replace(/^```(?:json)?\s*/i, '').replace(/```\s*$/, '');
  const start = unfenced.indexOf('{');
  const end = unfenced.lastIndexOf('}');
  if (start < 0 || end <= start) return undefined;
  try {
    return JSON.parse(unfenced.slice(start, end + 1));
  } catch {
    return undefined;
  }
}

export function matchesDateFormat(text: string, format: string): boolean {
  const pattern = format.replace(/[.*+?^${}()|[\]\\\/]/g, '\\$&').replace(/[DMY]/g, '\\d');
  return new RegExp(`^${pattern}$`).test(text);
}

export function parseAnswer(raw: string, question: Question): ParsedAnswer {
  const data = extractJson(raw);
  if (!data || typeof data !== 'object' || Array.isArray(data)) {
    return { ok: false, problem: 'reply is not a JSON object' };
  }
  const obj = data as Record<string, unknown>;
  const confidence = obj.confidence;
  if (typeof confidence !== 'number' || Number.isNaN(confidence) || confidence < 0 || confidence > 1) {
    return { ok: false, problem: 'confidence must be a number between 0 and 1' };
  }

  if (CHOICE_TYPES.has(question.type)) {
    const options = question.options ?? [];
    const raw = obj.optionIndexes;
    if (!Array.isArray(raw) || !raw.every((i) => Number.isInteger(i))) {
      return { ok: false, problem: 'optionIndexes must be an array of integers' };
    }
    const indexes = [...new Set(raw as number[])];
    if (indexes.some((i) => i < 0 || i >= options.length)) {
      return { ok: false, problem: `every index must be between 0 and ${options.length - 1}` };
    }
    if (question.type !== 'multi' && indexes.length !== 1) {
      return { ok: false, problem: 'exactly one index is required' };
    }
    if (question.type === 'multi' && indexes.length === 0) {
      return { ok: false, problem: 'at least one index is required' };
    }
    return { ok: true, optionIndexes: indexes, confidence };
  }

  const text = typeof obj.text === 'string' ? obj.text.trim() : '';
  if (!text) return { ok: false, problem: 'text must be a non-empty string' };
  if (text.length > MAX_TEXT_LENGTH) return { ok: false, problem: `text must be at most ${MAX_TEXT_LENGTH} characters` };
  if (question.type === 'number' && !/^-?\d+(\.\d+)?$/.test(text)) {
    return { ok: false, problem: 'text must be a number with digits only' };
  }
  if (question.type === 'date' && question.dateFormat && !matchesDateFormat(text, question.dateFormat)) {
    return { ok: false, problem: `date must match the format ${question.dateFormat}` };
  }
  return { ok: true, text, confidence };
}
```

- [ ] **Step 6: Run the tests to verify they pass**

Run: `npx vitest run tests/unit/ai/prompt.test.ts tests/unit/ai/parse-answer.test.ts`
Expected: PASS (12 tests).

- [ ] **Step 7: Typecheck and commit**

```bash
npm run typecheck
git add src/ai/prompt.ts src/ai/parse-answer.ts tests/unit/ai/prompt.test.ts tests/unit/ai/parse-answer.test.ts
git commit -m "feat: add prompt builder and strict reply parser"
```

---

### Task 11: Answer service with rule and cache tiers

**Files:**
- Create: `src/answering/types.ts`, `src/answering/answer-service.ts`, `src/answering/rule-answerer.ts`, `src/answering/cache-answerer.ts`
- Test: `tests/unit/answering/answer-service.test.ts`, `tests/unit/answering/rule-answerer.test.ts`, `tests/unit/answering/cache-answerer.test.ts`

**Interfaces:**
- Consumes: `Question`, `Answer`, `AnswerResult`, `AnswerContext`, `QuestionAnswerer`, `QaRecord`, `CHOICE_TYPES` from Task 2; `normalizeText` from Task 2; `Profile` from Task 4; `Logger` from Task 2.
- Produces: `interface Answerer { readonly name: string; answer(question, context): Promise<AnswerResult | undefined> }` (undefined means "not mine, try the next tier"); `class AnswerService { constructor(tiers: Answerer[], log?: Logger); readonly answer: QuestionAnswerer }`; `class RuleAnswerer implements Answerer { constructor(defaultAnswers: Profile['defaultAnswers']) }`; `matchOption(options: string[], answer: string): number | undefined`; `class CacheAnswerer implements Answerer { constructor(latestByKey: Map<string, QaRecord>, minConfidence: number) }`.

- [ ] **Step 1: Create src/answering/types.ts**

```ts
import type { AnswerContext, AnswerResult, Question } from '../core/types';

export interface Answerer {
  readonly name: string;
  /** Resolve to undefined when this tier has no answer, so the next tier runs. */
  answer(question: Question, context: AnswerContext): Promise<AnswerResult | undefined>;
}
```

- [ ] **Step 2: Write the failing answer-service test**

`tests/unit/answering/answer-service.test.ts`:

```ts
import { describe, expect, it } from 'vitest';
import { AnswerService } from '../../../src/answering/answer-service';
import type { Answerer } from '../../../src/answering/types';
import type { AnswerResult, Question } from '../../../src/core/types';

const question: Question = { key: 'k', text: 'Q?', type: 'text', required: true };
const context = { job: { portal: 'naukri' as const, id: '1', title: 'Dev', company: 'Co', url: 'https://x' } };

function tier(name: string, result: AnswerResult | undefined, calls: string[]): Answerer {
  return {
    name,
    async answer() {
      calls.push(name);
      return result;
    },
  };
}

describe('AnswerService', () => {
  it('returns the first tier that answers and stops there', async () => {
    const calls: string[] = [];
    const service = new AnswerService([
      tier('rule', undefined, calls),
      tier('cache', { kind: 'answer', answer: { text: 'cached', source: 'cache' } }, calls),
      tier('ai', { kind: 'answer', answer: { text: 'ai', source: 'ai' } }, calls),
    ]);
    expect(await service.answer(question, context)).toEqual({ kind: 'answer', answer: { text: 'cached', source: 'cache' } });
    expect(calls).toEqual(['rule', 'cache']);
  });

  it('passes through skip and stop signals', async () => {
    const service = new AnswerService([tier('human', { kind: 'stop_run' }, [])]);
    expect(await service.answer(question, context)).toEqual({ kind: 'stop_run' });
  });

  it('reports unanswered when no tier answers', async () => {
    const service = new AnswerService([tier('rule', undefined, []), tier('cache', undefined, [])]);
    expect(await service.answer(question, context)).toEqual({ kind: 'unanswered' });
  });
});
```

- [ ] **Step 3: Write the failing rule-answerer test**

`tests/unit/answering/rule-answerer.test.ts`:

```ts
import { describe, expect, it } from 'vitest';
import { matchOption, RuleAnswerer } from '../../../src/answering/rule-answerer';
import type { Question } from '../../../src/core/types';

const context = { job: { portal: 'naukri' as const, id: '1', title: 'Dev', company: 'Co', url: 'https://x' } };
const rules = [
  { match: 'notice period', answer: '30 days' },
  { match: 'current (ctc|salary)', answer: '6' },
  { match: '(willing|ready) to relocate', answer: 'Yes' },
];

describe('matchOption', () => {
  it('prefers an exact match, then a whole-word containment', () => {
    expect(matchOption(['Immediate', '30 Days', '60 days'], '30 days')).toBe(1);
    expect(matchOption(['Yes, I can', 'No'], 'yes')).toBe(0);
    expect(matchOption(['3-6 Lakhs', '6-10 Lakhs'], '6')).toBe(0);
  });

  it('returns undefined when nothing matches or the answer is blank', () => {
    expect(matchOption(['Immediate', '30 days'], '45 days')).toBeUndefined();
    expect(matchOption(['Notice', 'None'], 'no')).toBeUndefined();
    expect(matchOption(['A'], '  ')).toBeUndefined();
  });
});

describe('RuleAnswerer', () => {
  const answerer = new RuleAnswerer(rules);

  it('answers text questions with the rule text', async () => {
    const q: Question = { key: 'k', text: 'What is your current CTC in lakhs?', type: 'number', required: true };
    expect(await answerer.answer(q, context)).toEqual({ kind: 'answer', answer: { text: '6', source: 'rule' } });
  });

  it('maps the rule text onto an option for choice questions', async () => {
    const q: Question = { key: 'k', text: 'Notice period?', type: 'single', options: ['Immediate', '15 days', '30 days'], required: true };
    expect(await answerer.answer(q, context)).toEqual({ kind: 'answer', answer: { optionIndexes: [2], source: 'rule' } });
  });

  it('falls through when a matching rule cannot be mapped to an option', async () => {
    const q: Question = { key: 'k', text: 'Notice period?', type: 'single', options: ['Immediate', '90 days'], required: true };
    expect(await answerer.answer(q, context)).toBeUndefined();
  });

  it('falls through when no rule matches', async () => {
    const q: Question = { key: 'k', text: 'Why do you want this job?', type: 'text', required: true };
    expect(await answerer.answer(q, context)).toBeUndefined();
  });
});
```

- [ ] **Step 4: Write the failing cache-answerer test**

`tests/unit/answering/cache-answerer.test.ts`:

```ts
import { describe, expect, it } from 'vitest';
import { CacheAnswerer } from '../../../src/answering/cache-answerer';
import type { Answer, QaRecord, Question } from '../../../src/core/types';

const context = { job: { portal: 'naukri' as const, id: '1', title: 'Dev', company: 'Co', url: 'https://x' } };

function record(question: Question, answer: Answer): QaRecord {
  return { applicationId: 'naukri:0', runId: 'r', question, answer, at: '2026-10-25T10:00:00Z' };
}

const choice: Question = { key: 'k1', text: 'Notice?', type: 'single', options: ['Immediate', '30 days'], required: true };
const text: Question = { key: 'k2', text: 'Why?', type: 'text', required: true };

describe('CacheAnswerer', () => {
  it('reuses rule and human answers and marks them as cache', async () => {
    const cache = new Map([[text.key, record(text, { text: 'Because', source: 'human' })]]);
    expect(await new CacheAnswerer(cache, 0.6).answer(text, context)).toEqual({ kind: 'answer', answer: { text: 'Because', source: 'cache' } });
  });

  it('reuses ai answers only at or above the minimum confidence', async () => {
    const low = new Map([[text.key, record(text, { text: 'Meh', source: 'ai', confidence: 0.5 })]]);
    const high = new Map([[text.key, record(text, { text: 'Sure', source: 'ai', confidence: 0.6 })]]);
    expect(await new CacheAnswerer(low, 0.6).answer(text, context)).toBeUndefined();
    expect(await new CacheAnswerer(high, 0.6).answer(text, context)).toMatchObject({ kind: 'answer' });
  });

  it('remaps option indexes by option text when the order differs', async () => {
    const cache = new Map([[choice.key, record(choice, { optionIndexes: [1], source: 'rule' })]]);
    const reordered: Question = { ...choice, options: ['30 days', 'Immediate'] };
    expect(await new CacheAnswerer(cache, 0.6).answer(reordered, context)).toEqual({ kind: 'answer', answer: { optionIndexes: [0], source: 'cache' } });
  });

  it('falls through when the cached option text is missing or the key is unknown', async () => {
    const cache = new Map([[choice.key, record(choice, { optionIndexes: [1], source: 'rule' })]]);
    const different: Question = { ...choice, options: ['Immediate', '45 days'] };
    expect(await new CacheAnswerer(cache, 0.6).answer(different, context)).toBeUndefined();
    expect(await new CacheAnswerer(new Map(), 0.6).answer(choice, context)).toBeUndefined();
  });
});
```

- [ ] **Step 5: Run the tests to verify they fail**

Run: `npx vitest run tests/unit/answering`
Expected: FAIL, cannot find the three modules.

- [ ] **Step 6: Create src/answering/answer-service.ts**

```ts
import type { Logger } from '../core/logger';
import type { QuestionAnswerer } from '../core/types';
import type { Answerer } from './types';

export class AnswerService {
  constructor(
    private readonly tiers: Answerer[],
    private readonly log?: Logger,
  ) {}

  readonly answer: QuestionAnswerer = async (question, context) => {
    for (const tier of this.tiers) {
      const result = await tier.answer(question, context);
      if (result) {
        this.log?.debug(`answered by ${tier.name}: ${question.text}`);
        return result;
      }
    }
    this.log?.warn(`no tier could answer: ${question.text}`);
    return { kind: 'unanswered' };
  };
}
```

- [ ] **Step 7: Create src/answering/rule-answerer.ts**

```ts
import type { Profile } from '../config/profile';
import { normalizeText } from '../core/question-key';
import { CHOICE_TYPES, type AnswerResult, type Question } from '../core/types';
import type { Answerer } from './types';

function escapeRegex(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function wholeWord(value: string): RegExp {
  return new RegExp(`(^|\\W)${escapeRegex(value)}(\\W|$)`);
}

export function matchOption(options: string[], answer: string): number | undefined {
  const wanted = normalizeText(answer);
  if (!wanted) return undefined;
  const normalized = options.map(normalizeText);
  const exact = normalized.findIndex((option) => option === wanted);
  if (exact >= 0) return exact;
  const contained = normalized.findIndex((option) => wholeWord(wanted).test(option) || wholeWord(option).test(wanted));
  return contained >= 0 ? contained : undefined;
}

export class RuleAnswerer implements Answerer {
  readonly name = 'rule';
  private readonly rules: Array<{ regex: RegExp; answer: string }>;

  constructor(defaultAnswers: Profile['defaultAnswers']) {
    this.rules = defaultAnswers.map((rule) => ({ regex: new RegExp(rule.match, 'i'), answer: rule.answer }));
  }

  async answer(question: Question): Promise<AnswerResult | undefined> {
    for (const rule of this.rules) {
      if (!rule.regex.test(question.text)) continue;
      if (CHOICE_TYPES.has(question.type)) {
        const index = matchOption(question.options ?? [], rule.answer);
        if (index === undefined) continue;
        return { kind: 'answer', answer: { optionIndexes: [index], source: 'rule' } };
      }
      return { kind: 'answer', answer: { text: rule.answer, source: 'rule' } };
    }
    return undefined;
  }
}
```

- [ ] **Step 8: Create src/answering/cache-answerer.ts**

```ts
import { normalizeText } from '../core/question-key';
import { CHOICE_TYPES, type AnswerResult, type QaRecord, type Question } from '../core/types';
import type { Answerer } from './types';

export class CacheAnswerer implements Answerer {
  readonly name = 'cache';

  constructor(
    private readonly latestByKey: Map<string, QaRecord>,
    private readonly minConfidence: number,
  ) {}

  async answer(question: Question): Promise<AnswerResult | undefined> {
    const previous = this.latestByKey.get(question.key);
    if (!previous) return undefined;
    const { source, confidence } = previous.answer;
    const eligible = source === 'rule' || source === 'human' || (source === 'ai' && (confidence ?? 0) >= this.minConfidence);
    if (!eligible) return undefined;

    if (CHOICE_TYPES.has(question.type)) {
      const previousOptions = previous.question.options ?? [];
      const options = question.options ?? [];
      const chosenTexts = (previous.answer.optionIndexes ?? []).map((i) => normalizeText(previousOptions[i] ?? ''));
      const indexes = chosenTexts.map((text) => options.findIndex((option) => normalizeText(option) === text));
      if (chosenTexts.length === 0 || indexes.some((i) => i < 0)) return undefined;
      return { kind: 'answer', answer: { optionIndexes: indexes, source: 'cache' } };
    }

    if (!previous.answer.text) return undefined;
    return { kind: 'answer', answer: { text: previous.answer.text, source: 'cache' } };
  }
}
```

- [ ] **Step 9: Run the tests to verify they pass**

Run: `npx vitest run tests/unit/answering`
Expected: PASS (13 tests).

- [ ] **Step 10: Typecheck and commit**

```bash
npm run typecheck
git add src/answering tests/unit/answering
git commit -m "feat: add answer service with rule and cache tiers"
```

---

### Task 12: AI answerer tier

**Files:**
- Create: `src/answering/ai-answerer.ts`
- Test: `tests/unit/answering/ai-answerer.test.ts`

**Interfaces:**
- Consumes: `buildMessages`, `buildCorrection` and `parseAnswer` from Task 10; `AllProvidersExhausted`, `ChatMessage`, `ChatResult` from Task 7; `Answerer` from Task 11; `Logger` from Task 2.
- Produces: `interface ChainLike { complete(messages: ChatMessage[], options?: { exclude?: string[] }): Promise<ChatResult>; completeWith(providerName: string, messages: ChatMessage[]): Promise<ChatResult> }` (satisfied by `ProviderChain`), `class AiAnswerer implements Answerer { constructor(chain: ChainLike, profileYaml: string, minConfidence: number, log?: Logger) }`.

- [ ] **Step 1: Write the failing test**

`tests/unit/answering/ai-answerer.test.ts`:

```ts
import { describe, expect, it } from 'vitest';
import { AiAnswerer, type ChainLike } from '../../../src/answering/ai-answerer';
import { AllProvidersExhausted, type ChatMessage, type ChatResult } from '../../../src/ai/types';
import type { Question } from '../../../src/core/types';

const context = { job: { portal: 'naukri' as const, id: '1', title: 'Dev', company: 'Co', url: 'https://x' } };
const question: Question = { key: 'k', text: 'Notice?', type: 'single', options: ['Immediate', '30 days'], required: true };

type Reply = ChatResult | Error;

class FakeChain implements ChainLike {
  completeCalls: Array<{ messages: ChatMessage[]; exclude?: string[] }> = [];
  completeWithCalls: Array<{ provider: string; messages: ChatMessage[] }> = [];
  constructor(
    private readonly completes: Reply[],
    private readonly completeWiths: Reply[] = [],
  ) {}
  async complete(messages: ChatMessage[], options?: { exclude?: string[] }): Promise<ChatResult> {
    // Copy the exclude list: the answerer mutates its own array after this call.
    this.completeCalls.push({ messages, exclude: options?.exclude ? [...options.exclude] : undefined });
    return this.next(this.completes);
  }
  async completeWith(provider: string, messages: ChatMessage[]): Promise<ChatResult> {
    this.completeWithCalls.push({ provider, messages });
    return this.next(this.completeWiths);
  }
  private next(list: Reply[]): ChatResult {
    const reply = list.shift();
    if (!reply) throw new Error('no scripted reply');
    if (reply instanceof Error) throw reply;
    return reply;
  }
}

const reply = (provider: string, text: string): ChatResult => ({ text, provider, model: `${provider}-model` });

describe('AiAnswerer', () => {
  it('returns a validated answer with provider details', async () => {
    const chain = new FakeChain([reply('groq', '{"optionIndexes":[1],"confidence":0.9}')]);
    const result = await new AiAnswerer(chain, 'summary: x', 0.6).answer(question, context);
    expect(result).toEqual({
      kind: 'answer',
      answer: { optionIndexes: [1], text: undefined, source: 'ai', provider: 'groq', model: 'groq-model', confidence: 0.9 },
    });
    expect(chain.completeCalls[0].messages[1].content).toContain('summary: x');
  });

  it('sends one correction to the same provider when the reply is invalid', async () => {
    const chain = new FakeChain([reply('groq', 'option 2 I think')], [reply('groq', '{"optionIndexes":[1],"confidence":0.8}')]);
    const result = await new AiAnswerer(chain, '', 0.6).answer(question, context);
    expect(result).toMatchObject({ kind: 'answer', answer: { optionIndexes: [1], provider: 'groq' } });
    expect(chain.completeWithCalls[0].provider).toBe('groq');
    expect(chain.completeWithCalls[0].messages.at(-2)).toEqual({ role: 'assistant', content: 'option 2 I think' });
    expect(chain.completeWithCalls[0].messages.at(-1)?.content).toContain('not a JSON object');
  });

  it('moves to the next provider after a failed correction, then gives up', async () => {
    const chain = new FakeChain(
      [reply('groq', 'bad'), reply('gemini', 'still bad')],
      [reply('groq', 'bad again'), reply('gemini', 'bad again')],
    );
    expect(await new AiAnswerer(chain, '', 0.6).answer(question, context)).toBeUndefined();
    expect(chain.completeCalls[1].exclude).toEqual(['groq']);
    expect(chain.completeWithCalls).toHaveLength(2);
  });

  it('treats an error during the correction as a failed correction', async () => {
    const chain = new FakeChain([reply('groq', 'bad'), reply('gemini', '{"optionIndexes":[0],"confidence":0.9}')], [new Error('boom')]);
    expect(await new AiAnswerer(chain, '', 0.6).answer(question, context)).toMatchObject({ kind: 'answer', answer: { provider: 'gemini' } });
  });

  it('returns undefined when every provider is exhausted', async () => {
    const chain = new FakeChain([new AllProvidersExhausted('none')]);
    expect(await new AiAnswerer(chain, '', 0.6).answer(question, context)).toBeUndefined();
  });

  it('returns undefined when confidence is below the minimum', async () => {
    const chain = new FakeChain([reply('groq', '{"optionIndexes":[1],"confidence":0.3}')]);
    expect(await new AiAnswerer(chain, '', 0.6).answer(question, context)).toBeUndefined();
  });
});
```

- [ ] **Step 2: Run the test to verify it fails**

Run: `npx vitest run tests/unit/answering/ai-answerer.test.ts`
Expected: FAIL, cannot find module `src/answering/ai-answerer`.

- [ ] **Step 3: Create src/answering/ai-answerer.ts**

```ts
import { parseAnswer, type ParsedAnswer } from '../ai/parse-answer';
import { buildCorrection, buildMessages } from '../ai/prompt';
import { AllProvidersExhausted, type ChatMessage, type ChatResult } from '../ai/types';
import type { Logger } from '../core/logger';
import type { AnswerContext, AnswerResult, Question } from '../core/types';
import type { Answerer } from './types';

export interface ChainLike {
  complete(messages: ChatMessage[], options?: { exclude?: string[] }): Promise<ChatResult>;
  completeWith(providerName: string, messages: ChatMessage[]): Promise<ChatResult>;
}

const MAX_PROVIDERS_PER_QUESTION = 2;

export class AiAnswerer implements Answerer {
  readonly name = 'ai';
  private warnedExhausted = false;

  constructor(
    private readonly chain: ChainLike,
    private readonly profileYaml: string,
    private readonly minConfidence: number,
    private readonly log?: Logger,
  ) {}

  async answer(question: Question, context: AnswerContext): Promise<AnswerResult | undefined> {
    const messages = buildMessages({ profileYaml: this.profileYaml, job: context.job, question });
    const exclude: string[] = [];

    for (let attempt = 0; attempt < MAX_PROVIDERS_PER_QUESTION; attempt += 1) {
      let first: ChatResult;
      try {
        first = await this.chain.complete(messages, { exclude });
      } catch (err) {
        if (err instanceof AllProvidersExhausted) {
          if (!this.warnedExhausted) {
            this.log?.warn(`ai: every provider is unavailable, questions will fall through: ${err.message}`);
            this.warnedExhausted = true;
          }
          return undefined;
        }
        throw err;
      }

      const parsed = parseAnswer(first.text, question);
      if (parsed.ok) return this.toResult(parsed, first);
      this.log?.debug(`ai: ${first.provider} gave an invalid reply (${parsed.problem}), asking it to correct`);

      try {
        const retry = await this.chain.completeWith(first.provider, [...messages, ...buildCorrection(first.text, parsed.problem)]);
        const reparsed = parseAnswer(retry.text, question);
        if (reparsed.ok) return this.toResult(reparsed, retry);
        this.log?.debug(`ai: ${first.provider} correction was still invalid (${reparsed.problem})`);
      } catch (err) {
        this.log?.debug(`ai: ${first.provider} correction failed: ${err instanceof Error ? err.message : String(err)}`);
      }
      exclude.push(first.provider);
    }
    return undefined;
  }

  private toResult(parsed: Extract<ParsedAnswer, { ok: true }>, result: ChatResult): AnswerResult | undefined {
    if (parsed.confidence < this.minConfidence) {
      this.log?.info(`ai: ${result.provider} answered with confidence ${parsed.confidence}, below ${this.minConfidence}`);
      return undefined;
    }
    return {
      kind: 'answer',
      answer: {
        optionIndexes: parsed.optionIndexes,
        text: parsed.text,
        source: 'ai',
        provider: result.provider,
        model: result.model,
        confidence: parsed.confidence,
      },
    };
  }
}
```

- [ ] **Step 4: Run the test to verify it passes**

Run: `npx vitest run tests/unit/answering/ai-answerer.test.ts`
Expected: PASS (6 tests).

- [ ] **Step 5: Typecheck and commit**

```bash
npm run typecheck
git add src/answering/ai-answerer.ts tests/unit/answering/ai-answerer.test.ts
git commit -m "feat: add ai answer tier with correction retry and provider exclusion"
```

---

### Task 13: Human answerer tier

**Files:**
- Create: `src/answering/human-answerer.ts`
- Test: `tests/unit/answering/human-answerer.test.ts`

**Interfaces:**
- Consumes: `Answerer` from Task 11; `Question`, `Answer`, `AnswerResult`, `CHOICE_TYPES` from Task 2.
- Produces: `type PromptFn = (text: string) => Promise<string>`, `parseHumanInput(raw: string, question: Question): Pick<Answer, 'optionIndexes' | 'text'> | undefined` (options are entered 1-based), `class HumanAnswerer implements Answerer { constructor(prompt: PromptFn, enabled: boolean, out?: (line: string) => void) }`.

- [ ] **Step 1: Write the failing test**

`tests/unit/answering/human-answerer.test.ts`:

```ts
import { describe, expect, it } from 'vitest';
import { HumanAnswerer, parseHumanInput } from '../../../src/answering/human-answerer';
import type { Question } from '../../../src/core/types';

const context = { job: { portal: 'naukri' as const, id: '1', title: 'Dev', company: 'Co', url: 'https://x' } };
const single: Question = { key: 'k', text: 'Notice?', type: 'single', options: ['Immediate', '30 days'], required: true };
const multi: Question = { ...single, type: 'multi' };
const text: Question = { key: 'k', text: 'Why?', type: 'text', required: true };
const num: Question = { key: 'k', text: 'Years?', type: 'number', required: true };

function scripted(...replies: string[]) {
  const queue = [...replies];
  const prompts: string[] = [];
  const prompt = async (p: string) => {
    prompts.push(p);
    return queue.shift() ?? '';
  };
  return { prompt, prompts };
}

describe('parseHumanInput', () => {
  it('converts 1-based option numbers to indexes', () => {
    expect(parseHumanInput('2', single)).toEqual({ optionIndexes: [1] });
    expect(parseHumanInput('1, 2', multi)).toEqual({ optionIndexes: [0, 1] });
  });
  it('rejects bad option input', () => {
    expect(parseHumanInput('3', single)).toBeUndefined();
    expect(parseHumanInput('1,2', single)).toBeUndefined();
    expect(parseHumanInput('x', single)).toBeUndefined();
    expect(parseHumanInput('', multi)).toBeUndefined();
  });
  it('accepts text and validates numbers', () => {
    expect(parseHumanInput('Because', text)).toEqual({ text: 'Because' });
    expect(parseHumanInput('', text)).toBeUndefined();
    expect(parseHumanInput('3', num)).toEqual({ text: '3' });
    expect(parseHumanInput('three', num)).toBeUndefined();
  });
});

describe('HumanAnswerer', () => {
  it('does nothing when disabled', async () => {
    const { prompt, prompts } = scripted('1');
    expect(await new HumanAnswerer(prompt, false, () => {}).answer(single, context)).toBeUndefined();
    expect(prompts).toHaveLength(0);
  });

  it('prints the question with numbered options and returns a human answer', async () => {
    const lines: string[] = [];
    const { prompt } = scripted('2');
    const result = await new HumanAnswerer(prompt, true, (l) => lines.push(l)).answer(single, context);
    expect(result).toEqual({ kind: 'answer', answer: { optionIndexes: [1], source: 'human' } });
    expect(lines.join('\n')).toContain('Notice?');
    expect(lines.join('\n')).toContain('1. Immediate');
    expect(lines.join('\n')).toContain('2. 30 days');
  });

  it('re-prompts on invalid input', async () => {
    const { prompt, prompts } = scripted('9', '1');
    const result = await new HumanAnswerer(prompt, true, () => {}).answer(single, context);
    expect(result).toEqual({ kind: 'answer', answer: { optionIndexes: [0], source: 'human' } });
    expect(prompts).toHaveLength(2);
  });

  it('maps s and q to skip and stop', async () => {
    expect(await new HumanAnswerer(scripted('s').prompt, true, () => {}).answer(text, context)).toEqual({ kind: 'skip_job' });
    expect(await new HumanAnswerer(scripted('Q').prompt, true, () => {}).answer(text, context)).toEqual({ kind: 'stop_run' });
  });
});
```

- [ ] **Step 2: Run the test to verify it fails**

Run: `npx vitest run tests/unit/answering/human-answerer.test.ts`
Expected: FAIL, cannot find module `src/answering/human-answerer`.

- [ ] **Step 3: Create src/answering/human-answerer.ts**

```ts
import { CHOICE_TYPES, type Answer, type AnswerResult, type Question } from '../core/types';
import type { Answerer } from './types';

export type PromptFn = (text: string) => Promise<string>;

export function parseHumanInput(raw: string, question: Question): Pick<Answer, 'optionIndexes' | 'text'> | undefined {
  const input = raw.trim();
  if (CHOICE_TYPES.has(question.type)) {
    const options = question.options ?? [];
    const parts = input.split(',').map((s) => s.trim()).filter(Boolean);
    if (parts.length === 0 || !parts.every((p) => /^\d+$/.test(p))) return undefined;
    const indexes = [...new Set(parts.map((p) => Number(p) - 1))];
    if (indexes.some((i) => i < 0 || i >= options.length)) return undefined;
    if (question.type !== 'multi' && indexes.length !== 1) return undefined;
    return { optionIndexes: indexes };
  }
  if (!input) return undefined;
  if (question.type === 'number' && !/^-?\d+(\.\d+)?$/.test(input)) return undefined;
  return { text: input };
}

export class HumanAnswerer implements Answerer {
  readonly name = 'human';

  constructor(
    private readonly prompt: PromptFn,
    private readonly enabled: boolean,
    private readonly out: (line: string) => void = (line) => console.log(line),
  ) {}

  async answer(question: Question): Promise<AnswerResult | undefined> {
    if (!this.enabled) return undefined;

    this.out('');
    this.out('The bot could not answer this question:');
    this.out(`  ${question.text}`);
    const isChoice = CHOICE_TYPES.has(question.type);
    if (isChoice) (question.options ?? []).forEach((option, i) => this.out(`  ${i + 1}. ${option}`));
    const hint = isChoice ? (question.type === 'multi' ? 'option numbers separated by commas' : 'one option number') : 'your answer';

    for (;;) {
      const raw = await this.prompt(`Type ${hint}, s to skip this job, or q to stop after this job: `);
      const command = raw.trim().toLowerCase();
      if (command === 's') return { kind: 'skip_job' };
      if (command === 'q') return { kind: 'stop_run' };
      const parsed = parseHumanInput(raw, question);
      if (parsed) return { kind: 'answer', answer: { ...parsed, source: 'human' } };
      this.out('That answer is not valid for this question, try again.');
    }
  }
}
```

- [ ] **Step 4: Run the test to verify it passes**

Run: `npx vitest run tests/unit/answering/human-answerer.test.ts`
Expected: PASS (8 tests).

- [ ] **Step 5: Typecheck and commit**

```bash
npm run typecheck
git add src/answering/human-answerer.ts tests/unit/answering/human-answerer.test.ts
git commit -m "feat: add human answer tier with terminal prompt"
```

---

### Task 14: The test-ai command

**Files:**
- Create: `src/commands/test-ai.ts`
- Modify: `src/cli.ts` (add the `test-ai` entry to `COMMANDS`)
- Test: `tests/unit/commands/test-ai.test.ts`

**Interfaces:**
- Consumes: `loadConfig` from Task 3; `OpenAiCompatibleClient` from Task 7; `ProviderStateStore` from Task 8; `ProviderChain` from Task 9; `buildMessages`, `parseAnswer` from Task 10; `questionKey`, `createLogger` from Task 2.
- Produces: `runTestAi(deps: { chain: ChainLike-compatible ProviderChain; out: (line: string) => void }): Promise<void>` (pure, testable) and `run(): Promise<void>` (wires config and real client). Plans 2 and 3 add their own entries to `COMMANDS` the same way.

- [ ] **Step 1: Write the failing test**

`tests/unit/commands/test-ai.test.ts`:

```ts
import { describe, expect, it } from 'vitest';
import { runTestAi, SAMPLE_QUESTION } from '../../../src/commands/test-ai';
import { ProviderChain } from '../../../src/ai/provider-chain';
import type { ProviderStateFile, ProviderStatePersistence } from '../../../src/ai/provider-state';
import type { ChatClient } from '../../../src/ai/types';

class MemoryStore implements ProviderStatePersistence {
  state: ProviderStateFile = { providers: {} };
  async load() {
    return this.state;
  }
  async save(state: ProviderStateFile) {
    this.state = state;
  }
}

describe('runTestAi', () => {
  it('prints the provider, the raw reply, the parsed option, and a state table', async () => {
    const client: ChatClient = { complete: async () => '{"optionIndexes":[2],"confidence":0.9}' };
    const chain = new ProviderChain(
      [{ name: 'groq', baseUrl: 'https://groq.test/v1', apiKey: 'k', model: 'm' }],
      client,
      new MemoryStore(),
      { baseCooldownSeconds: 60, maxCooldownSeconds: 3600, timeoutMs: 1000 },
    );
    await chain.init();
    const lines: string[] = [];
    await runTestAi({ chain, out: (l) => lines.push(l) });
    const output = lines.join('\n');
    expect(output).toContain('Provider: groq (m)');
    expect(output).toContain('{"optionIndexes":[2],"confidence":0.9}');
    expect(output).toContain(`"${SAMPLE_QUESTION.options?.[2]}"`);
    expect(output).toContain('successes');
  });

  it('prints the parse problem when the reply is invalid', async () => {
    const client: ChatClient = { complete: async () => 'not json' };
    const chain = new ProviderChain(
      [{ name: 'groq', baseUrl: 'https://groq.test/v1', apiKey: 'k', model: 'm' }],
      client,
      new MemoryStore(),
      { baseCooldownSeconds: 60, maxCooldownSeconds: 3600, timeoutMs: 1000 },
    );
    await chain.init();
    const lines: string[] = [];
    await runTestAi({ chain, out: (l) => lines.push(l) });
    expect(lines.join('\n')).toContain('Parse problem:');
  });
});
```

- [ ] **Step 2: Run the test to verify it fails**

Run: `npx vitest run tests/unit/commands/test-ai.test.ts`
Expected: FAIL, cannot find module `src/commands/test-ai`.

- [ ] **Step 3: Create src/commands/test-ai.ts**

```ts
import { join } from 'node:path';
import { OpenAiCompatibleClient } from '../ai/openai-compatible-client';
import { parseAnswer } from '../ai/parse-answer';
import { buildMessages } from '../ai/prompt';
import { ProviderChain } from '../ai/provider-chain';
import { ProviderStateStore } from '../ai/provider-state';
import { loadConfig } from '../config/env';
import { createLogger } from '../core/logger';
import { questionKey } from '../core/question-key';
import type { Question } from '../core/types';

const SAMPLE_OPTIONS = ['Immediate', '15 days', '30 days', '60 days or more'];

export const SAMPLE_QUESTION: Question = {
  key: questionKey('What is your notice period?', 'single', SAMPLE_OPTIONS),
  text: 'What is your notice period?',
  type: 'single',
  options: SAMPLE_OPTIONS,
  required: true,
};

const SAMPLE_PROFILE_YAML = ['experience:', '  totalYears: 2', '  noticePeriodDays: 30'].join('\n');

export async function runTestAi(deps: { chain: ProviderChain; out: (line: string) => void }): Promise<void> {
  const { chain, out } = deps;
  const messages = buildMessages({
    profileYaml: SAMPLE_PROFILE_YAML,
    job: { title: 'Test job', company: 'Test company' },
    question: SAMPLE_QUESTION,
  });
  const result = await chain.complete(messages);
  const parsed = parseAnswer(result.text, SAMPLE_QUESTION);

  out(`Provider: ${result.provider} (${result.model})`);
  out(`Raw reply: ${result.text.trim()}`);
  if (parsed.ok) {
    const index = parsed.optionIndexes?.[0] ?? -1;
    out(`Parsed: option ${index} = "${SAMPLE_OPTIONS[index]}", confidence ${parsed.confidence}`);
  } else {
    out(`Parse problem: ${parsed.problem}`);
  }
  out('');
  out('Provider state:');
  for (const row of chain.snapshot()) {
    out(
      `  ${row.provider.padEnd(12)} model=${row.model} calls=${row.calls} successes=${row.successes} rateLimits=${row.rateLimits} failures=${row.failures}` +
        ` cooldownUntil=${row.cooldownUntil ?? '-'} disabled=${row.disabled ?? '-'}`,
    );
  }
}

export async function run(): Promise<void> {
  const config = loadConfig();
  const log = createLogger(config.run.logLevel);
  const chain = new ProviderChain(
    config.ai.providers,
    new OpenAiCompatibleClient(),
    new ProviderStateStore(join(config.run.dataDir, 'ai-state.json')),
    {
      baseCooldownSeconds: config.ai.baseCooldownSeconds,
      maxCooldownSeconds: config.ai.maxCooldownSeconds,
      timeoutMs: config.ai.timeoutMs,
      log,
    },
  );
  await chain.init();
  await runTestAi({ chain, out: (line) => console.log(line) });
}
```

- [ ] **Step 4: Register the command in src/cli.ts**

Replace the `COMMANDS` constant with:

```ts
const COMMANDS: Record<string, () => Promise<CommandModule>> = {
  'test-ai': () => import('./commands/test-ai'),
};
```

- [ ] **Step 5: Run the tests to verify they pass**

Run: `npx vitest run`
Expected: PASS, every test in the project (the CLI usage test still passes because the usage line now lists `test-ai`).

- [ ] **Step 6: Manual check against a real provider**

This needs at least one API key. If none is available yet, skip this step, note it in the commit message, and run it as soon as a key exists (spec Appendix A lists where to get them).

```bash
cp .env.example .env
# edit .env: set at least one AI_<NAME>_API_KEY and confirm its AI_<NAME>_MODEL
npm run test-ai
```

Expected output shape:

```
Provider: groq (llama-3.3-70b-versatile)
Raw reply: {"optionIndexes":[2],"confidence":0.95}
Parsed: option 2 = "30 days", confidence 0.95

Provider state:
  groq         model=... calls=1 successes=1 rateLimits=0 failures=0 cooldownUntil=- disabled=-
  ...
```

`data/ai-state.json` now exists. Running the command again reuses the same provider unless it was rate limited.

- [ ] **Step 7: Typecheck and commit**

```bash
npm run typecheck
git add src/commands/test-ai.ts src/cli.ts tests/unit/commands/test-ai.test.ts
git commit -m "feat: add test-ai command that exercises the provider chain"
```

---

## Plan self-review

**Spec coverage for this plan's scope:** section 5 types (Task 2), section 6.1 env (Task 3), 6.2 profile (Task 4), section 8 answer tiers (Tasks 11 to 13), 8.1 prompt and validation (Task 10), section 9 chain, cooldowns, state file, test command (Tasks 7, 8, 9, 14), section 11 storage (Tasks 5, 6), section 15 security (gitignore in Task 1, no keys in messages checked in Task 7). Sections 7, 10, 12, and 13's browser paths are plans 2 and 3.

**Placeholder scan:** none. Every code step shows the full file.

**Type consistency:** `Answerer.answer` returns `AnswerResult | undefined` in Tasks 11 to 13; `AnswerService.answer` is a `QuestionAnswerer` returning `AnswerResult`; `ProviderChain.complete` and `completeWith` match `ChainLike` in Task 12; `ProviderStatePersistence` is shared by Task 8's store and the test fakes in Tasks 9 and 14; `QaStore.latestByKey` returns the `Map<string, QaRecord>` that `CacheAnswerer` consumes.
