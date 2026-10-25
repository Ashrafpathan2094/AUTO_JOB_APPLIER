# Job Auto Applier: Naukri MVP Design

- Date: 2026-10-25
- Status: design approved in chat, implementation plan to follow
- Scope of this spec: the Naukri MVP. Indeed and Wellfound are phase 2 and reuse the portal interface defined here.

## 1. Goal

A local tool that opens a real browser, searches Naukri with filters taken from environment variables, applies to every matching job, answers the screening questions Naukri asks mid-application, records every attempt in local files, and shows those records in a local dashboard.

Screening questions are answered in three tiers: deterministic rules from the candidate's profile file, a cache of previously answered questions, and finally free-tier AI APIs. When one AI provider is exhausted the tool moves to the next. When nothing can answer, the tool pauses and asks the human in the terminal.

## 2. Scope

In scope for the MVP:

- Naukri search by filters, pagination, per-job apply.
- Chatbot questionnaire handling: single choice, multi choice, dropdown, free text, number, date.
- Three-tier answering with AI provider fallback and persistent cooldowns.
- Append-only JSONL logs of applications and question/answer pairs.
- Local dashboard that reads those logs.
- Dry run, caps, human-like delays, screenshots on failure, pause-for-human.

Out of scope for the MVP:

- Indeed and Wellfound portals. The portal interface is designed for them, nothing else is built.
- Scheduling or background runs. The tool is started by hand.
- Paid AI tiers. Only free tiers, switched on exhaustion.
- Resume upload at apply time. Naukri applies with the resume already on the Naukri profile. The resume path in config is reserved for later portals and the optional profile-drafting helper.
- Cloud deployment. Everything runs on the user's machine.
- AI-driven profile drafting from the resume PDF. Listed under future work.

## 3. Decisions

| Topic | Decision | Reason |
| --- | --- | --- |
| Language and runtime | Node.js 22 or newer, TypeScript | One language for bot, AI client, and dashboard |
| Browser automation | Playwright, headed Chromium by default | Naukri is a SPA, Playwright has network interception and persistent contexts |
| Login | Persistent browser profile, manual login once. Env credentials optional. | OTP and captcha make scripted login fragile |
| Candidate data | A structured profile YAML the user fills in | Deterministic answers for common questions, small prompt for AI |
| AI access | Ordered provider list, each called through its OpenAI-compatible chat endpoint with a small fetch client, no SDK | Transparent error handling, adding a provider is config only |
| Provider order | Groq, Gemini, OpenRouter, Cerebras. Keys to be acquired by the user, see Appendix A. | User choice |
| Unanswerable question | Pause and ask the human in the terminal, with a flag to skip instead | User choice |
| Storage | Append-only JSONL files under data/ | Crash-safe, greppable, no database to run |
| Dashboard | Tiny local HTTP server plus a static page, no framework | Smallest thing that shows the logs |
| Tests | Vitest for unit tests, Playwright fixtures for the questionnaire parser | Offline tests for everything that does not need Naukri |

## 4. Architecture

```
JOB_AUTO_APPLIER/
  .env.example              # every variable documented with placeholders
  .env                      # gitignored
  profile/                  # gitignored, candidate data
    profile.example.yaml    # committed template
    profile.yaml            # user's real file
    resume.pdf              # optional, reserved for later portals
  data/                     # gitignored, runtime output
    applications.jsonl      # one line per job attempt
    qa-log.jsonl            # one line per question answered
    ai-state.json           # provider cooldowns and counters
    browser-profile/        # persistent Chromium user data dir
    screenshots/            # one PNG per failed job
  docs/superpowers/         # specs and plans
  src/
    cli.ts                  # entry: apply | dashboard | check-login | test-ai
    config/
      env.ts                # zod schema, loads .env, exports Config
      profile.ts            # loads and validates profile.yaml
    core/
      types.ts              # Job, Question, Answer, records
      question-key.ts       # stable hash for a question
      logger.ts             # leveled console logger
    storage/
      jsonl.ts              # append and read helpers
      application-store.ts  # applications.jsonl access, applied-id index
      qa-store.ts           # qa-log.jsonl access, cache lookup
    ai/
      types.ts              # ProviderConfig, ChatMessage, errors
      openai-compatible-client.ts
      provider-state.ts     # ai-state.json read and write
      provider-chain.ts     # ordered fallback with cooldowns
      prompt.ts             # builds system and user messages
      parse-answer.ts       # JSON extraction and validation
    answering/
      answer-service.ts     # runs the tiers in order
      rule-answerer.ts
      cache-answerer.ts
      ai-answerer.ts
      human-answerer.ts     # terminal prompt
    portals/
      portal.ts             # Portal interface, ApplyOutcome
      naukri/
        selectors.ts        # every CSS selector and text matcher
        session.ts          # launch persistent context, ensure logged in
        search.ts           # URL builder, pagination, network capture
        apply.ts            # open job, click apply, detect outcome
        questionnaire.ts    # read drawer, parse Question, fill Answer
        naukri-portal.ts    # wires the above into the Portal interface
    runner/
      run.ts                # orchestration loop
      delays.ts             # human-like waits
      pause.ts              # pause-for-human helpers
    dashboard/
      server.ts             # HTTP server and JSON API
      public/index.html     # static UI
      public/app.js
      public/style.css
  tests/
    unit/                   # mirrors src/
    fixtures/naukri/        # HTML captured during the spike
```

Component responsibilities:

- **config** turns process.env into a typed Config object and fails fast with a readable list of problems. It also loads the profile YAML.
- **core** holds the shared types and the question hashing used by the cache.
- **storage** owns the JSONL files. Nothing else touches the files directly.
- **ai** knows how to call a provider and how to fall over to the next one. It knows nothing about jobs or questions.
- **answering** turns a Question into an Answer by trying the tiers in order. It uses ai but is not part of it.
- **portals** know a site's DOM. A portal exposes search and apply. Apply receives the job, a callback that answers questions, and the current run id, which it uses to name screenshots.
- **runner** wires everything, enforces caps and delays, and never lets one job kill the run.
- **dashboard** reads storage and serves JSON and a page. It never writes.

Dependency direction: cli depends on runner and dashboard. runner depends on portals, answering, storage, config. answering depends on ai, storage, config. portals depend on core only. ai depends on core only. Nothing depends on dashboard.

## 5. Domain types

```ts
export type PortalId = 'naukri' | 'indeed' | 'wellfound';

export interface JobRef {
  portal: PortalId;
  id: string;            // the portal's own job id
  title: string;
  company: string;
  location?: string;
  url: string;
  postedAt?: string;     // ISO date when known
  experience?: string;   // raw text as shown by the portal
  salary?: string;       // raw text as shown by the portal
}

export type QuestionType = 'single' | 'multi' | 'select' | 'text' | 'number' | 'date';

export interface Question {
  key: string;           // stable hash, see core/question-key.ts
  text: string;
  type: QuestionType;
  options?: string[];    // present for single, multi, select
  required: boolean;
  dateFormat?: string;   // present for date, as shown by the portal
}

export type AnswerSource = 'rule' | 'cache' | 'ai' | 'human';

export interface Answer {
  optionIndexes?: number[]; // for single, multi, select
  text?: string;            // for text, number, date
  source: AnswerSource;
  provider?: string;        // when source is ai
  model?: string;           // when source is ai
  confidence?: number;      // 0 to 1, when source is ai
}

export type ApplicationStatus = 'applied' | 'skipped' | 'failed';

export interface ApplicationRecord {
  id: string;               // `${portal}:${jobId}`
  runId: string;            // one per `apply` invocation
  portal: PortalId;
  job: JobRef;
  status: ApplicationStatus;
  reason?: string;          // required for skipped and failed
  questionsAsked: number;
  dryRun: boolean;
  startedAt: string;
  finishedAt: string;
  screenshot?: string;      // relative path under data/screenshots
}

export interface QaRecord {
  applicationId: string;
  runId: string;
  question: Question;
  answer: Answer;
  at: string;
}
```

Question key: SHA-1 of the lowercased, whitespace-collapsed question text, the type, and the lowercased options sorted. Two jobs asking "What is your notice period?" with the same options produce the same key.

## 6. Configuration

### 6.1 Environment variables

All variables are read from `.env` through dotenv and validated with zod. Missing required values or malformed values stop the run with a list of every problem found.

Search filters:

| Variable | Required | Default | Meaning |
| --- | --- | --- | --- |
| NAUKRI_KEYWORDS | yes | | Comma-separated search terms, each searched separately |
| NAUKRI_LOCATIONS | no | | Comma-separated locations |
| NAUKRI_EXPERIENCE_YEARS | no | | Integer years of experience filter |
| NAUKRI_SALARY_MIN_LPA | no | | Minimum salary in lakhs per annum |
| NAUKRI_JOB_AGE_DAYS | no | | Only jobs posted within this many days |
| NAUKRI_MAX_PAGES | no | 3 | Result pages to walk per keyword |
| NAUKRI_EXCLUDE_TITLE_KEYWORDS | no | | Comma-separated words, a title containing any is skipped |
| NAUKRI_EXCLUDE_COMPANIES | no | | Comma-separated company names to skip |

Run controls:

| Variable | Required | Default | Meaning |
| --- | --- | --- | --- |
| MAX_APPLICATIONS_PER_RUN | no | 20 | Stop after this many successful applications |
| HEADLESS | no | false | Run the browser without a window |
| DRY_RUN | no | false | Do everything except the final submit |
| PAUSE_ON_UNKNOWN_QUESTION | no | true | Pause for the human instead of skipping the job |
| MIN_DELAY_MS | no | 4000 | Minimum wait between jobs |
| MAX_DELAY_MS | no | 12000 | Maximum wait between jobs |
| MAX_CONSECUTIVE_FAILURES | no | 5 | Abort the run after this many failures in a row |
| DATA_DIR | no | ./data | Where logs, state, browser profile and screenshots live |
| LOG_LEVEL | no | info | debug, info, warn, error |

Login:

| Variable | Required | Default | Meaning |
| --- | --- | --- | --- |
| NAUKRI_EMAIL | no | | Used only when the session is missing and auto-login is attempted |
| NAUKRI_PASSWORD | no | | Same |

AI:

| Variable | Required | Default | Meaning |
| --- | --- | --- | --- |
| AI_PROVIDERS | no | groq,gemini,openrouter,cerebras | Ordered provider names |
| AI_<NAME>_API_KEY | yes, per listed provider | | Key for that provider |
| AI_<NAME>_MODEL | yes, per listed provider | | Model id to request, `.env.example` suggests a current free model per known name |
| AI_<NAME>_BASE_URL | no for known names, yes otherwise | built-in per known name | OpenAI-compatible base URL |
| AI_MIN_CONFIDENCE | no | 0.6 | Below this an AI answer is treated as unknown |
| AI_TIMEOUT_MS | no | 30000 | Per-request timeout |
| AI_BASE_COOLDOWN_SECONDS | no | 60 | First cooldown after a rate limit |
| AI_MAX_COOLDOWN_SECONDS | no | 86400 | Cap for the exponential cooldown |

Known provider names and their built-in base URLs are listed in Appendix A. Model ids are never built into the code, because free model lists change often. `.env.example` suggests a current free model for each known provider, and the user confirms it on the provider's model page.

Profile and dashboard:

| Variable | Required | Default | Meaning |
| --- | --- | --- | --- |
| PROFILE_PATH | no | ./profile/profile.yaml | Candidate profile |
| RESUME_PATH | no | | Reserved for later portals |
| DASHBOARD_PORT | no | 3000 | Local dashboard port |

### 6.2 Profile file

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
  # against the options when the question has options.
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

The profile is validated on load. The validated profile, minus email and phone, is rendered as YAML text into the AI prompt. Unknown keys are rejected on load, so a misspelled key cannot silently change an answer.

## 7. Naukri portal

### 7.1 Session

The browser is launched with a persistent context pointed at `data/browser-profile`, so cookies survive between runs. On start the portal opens the Naukri home page and checks for a logged-in marker.

If not logged in: when email and password are configured, attempt the login form once. If that fails, or if no credentials are configured, print "Log in to Naukri in the browser window, then press Enter" and wait. After Enter, re-check the marker. This same pause is used whenever the session is lost mid-run or a captcha page is detected.

### 7.2 Search

For each keyword, the portal builds the search URL from the filters and opens it. The job list is read from Naukri's own search API response, captured with Playwright network interception while the page loads. This avoids parsing result cards and gives job id, title, company, URL, location, experience, salary, and posted date in one JSON object. If the capture does not fire within a timeout, the portal falls back to reading the result cards from the DOM.

Pagination continues until the configured page cap, an empty page, or the per-run application cap.

Jobs are yielded one at a time as an async iterable, so the runner can stop early without fetching every page.

### 7.3 Apply flow

For one job:

1. Open the job URL in the same tab.
2. If an "already applied" marker is present, return skipped with reason `already_applied`.
3. If the primary button leads to a company site, return skipped with reason `external_apply`.
4. If no apply button is found, return skipped with reason `no_apply_button`.
5. In dry run, the behaviour depends on a fact settled in the spike (7.5): whether clicking Apply submits by itself. If it does, dry run stops before the click and returns skipped with reason `dry_run`. If the click only opens the drawer, dry run clicks, parses and answers the first question, fills the widget without sending it, then returns skipped with reason `dry_run`. Stopping at the first question is deliberate: there is no way to know which answer is the last one before sending it.
6. Click Apply. Wait for either a success marker or the chatbot drawer.
7. If the drawer opened, run the questionnaire loop from 7.4 until the drawer closes or a success marker appears.
8. Confirm the success marker and return applied with the Q&A records. If neither success nor drawer appears within the timeout, return failed with reason `no_outcome` and a screenshot.

Every step is wrapped so that a thrown error becomes a failed outcome with the error message and a screenshot. The tab is reset to about:blank before the next job.

### 7.4 Questionnaire

The drawer is a chat-style panel. The bot posts a question, the user replies with one of several widgets, then the next question appears. The loop:

1. Wait for a new bot message that is awaiting input.
2. Read the question text and detect the widget: radio group, checkbox group, dropdown, contenteditable text box, or date picker.
3. Build a Question with the type, options in display order, and whether it is required.
4. Call the answer callback supplied by the runner.
5. Fill the widget: click the option labels for choices, type into the text box, pick the date.
6. Click Send or Save, whichever the widget uses.
7. Wait for the next bot message, the drawer closing, or the success marker.

Mapping from widget to type: radio becomes `single`, checkbox becomes `multi`, dropdown becomes `select`, a text box whose placeholder or question mentions years, amount, salary, or CTC becomes `number`, a date picker becomes `date`, everything else becomes `text`.

If the same question key is seen twice in a row for one job, the fill did not take. The portal retries the fill once, then returns failed with reason `fill_not_accepted`.

### 7.5 Selectors and the discovery spike

No public source documents reliable selectors for the current drawer, so every selector is a hypothesis until the spike confirms it. All selectors and text matchers live in `selectors.ts` and nowhere else.

The spike is a manual session before the portal is built:

1. Log in through the persistent profile.
2. Open a search and confirm the search API request shape and the URL parameters for keywords, location, experience, salary, job age, and page number.
3. Open a job with a questionnaire and click Apply. Record whether the click alone submits the application.
4. Save the drawer's HTML at each question type into `tests/fixtures/naukri/`, with a short note of what the correct parsed Question is.
5. Record the success marker, the already-applied marker, the external-apply marker, and the logged-in marker.
6. Write the confirmed values into `selectors.ts`.

Hypotheses to test first, taken from older automation projects and expected to have drifted: an apply button with id `apply-button`, an external button with id `company-site-button`, a drawer wrapper with a class containing `chatbot_Drawer`, option labels inside containers with classes containing `ssrc__radio` and `ssrc__checkbox`, a contenteditable `div.textArea`, and a send control with class `sendMsg`.

## 8. Answer service

`answer(question, context)` runs the tiers in order and returns the first Answer. Context carries the job and the profile.

1. **Rules.** Iterate `defaultAnswers`. For the first regex that matches the question text: if the question has options, pick the option whose normalized text equals, contains, or is contained by the rule's answer. If none matches, the rule does not apply and the loop continues. If more than one option matches by containment in either direction, the match is ambiguous and the rule does not apply either. For text types, use the rule's answer as is. Rule answers get `source: rule`.
2. **Cache.** Look up the question key in the Q&A log loaded at startup. Reuse the most recent answer whose source is `rule` or `human`, or `ai` with confidence at or above the minimum. Returned with `source: cache`.
3. **AI.** Build the prompt from section 8.1, call the provider chain, parse and validate the reply. Confidence below the minimum, invalid shape after one correction retry, or all providers exhausted counts as no answer.
4. **Human.** Only when the pause flag is on. Print the question and numbered options, read a reply from the terminal: option numbers separated by commas, free text for text types, `s` to skip this job, `q` to stop the run after this job. The bot fills the widget itself so the answer is captured and cached as `source: human`.

With the pause flag off, no answer means the job returns failed with reason `unanswered_question`.

### 8.1 AI prompt and reply contract

System message: you answer job application screening questions on behalf of a candidate, using only the candidate profile; when the profile does not cover something, choose the answer most consistent with the profile; never invent credentials or employers; reply with JSON only.

User message: the profile as YAML, the job title and company, the question text and type, and for choice questions the options as a numbered list starting at 0. The required output shape follows:

```json
{ "optionIndexes": [0], "confidence": 0.9 }
```

for single, multi and select, and

```json
{ "text": "30 days", "confidence": 0.8 }
```

for text, number and date. A short explanation field is allowed and ignored.

Validation: strip code fences, parse JSON, check the field matching the type exists, every index is an integer within range, single and select have exactly one index, multi has at least one, text is non-empty and at most 500 characters, number parses as a number, date matches the portal's format. One failed validation sends a correction message to the same provider once. A second failure moves to the next provider.

Temperature is fixed low. Max output tokens is small, since replies are short.

## 9. AI provider chain

### 9.1 Provider configuration

A provider is a name, a base URL, an API key, and a model id. Known names carry built-in base URLs. Unknown names need the base URL in env. Every provider needs its model id in env. Every provider is called the same way: POST to `{baseUrl}/chat/completions` with a bearer key and a chat messages body, read `choices[0].message.content`.

### 9.2 Fallback and cooldowns

`complete(messages)` walks the ordered list and skips any provider that is disabled or whose cooldown has not passed. The first provider that returns a reply wins. Errors are classified as follows:

| Signal | Action |
| --- | --- |
| HTTP 429 | Rate limited. Cooldown from the retry-after header when present, else exponential from the base: base * 2^(n-1) where n counts consecutive rate limits, capped at the maximum. Try the next provider. |
| HTTP 402, or 403 whose body mentions quota or credits | Exhausted. Cooldown set to the maximum. Try the next provider. |
| HTTP 401 | Bad key. Disable for the rest of the run, log a one-line hint. Try the next provider. |
| HTTP 408, 5xx, network error, timeout | Transient. Cooldown of thirty seconds. Try the next provider. |
| Other 4xx | Log the body. Count a failure, disable after three in a run. Try the next provider. |
| Empty reply | Treat as transient. |

A success resets that provider's consecutive rate-limit counter. If every provider is skipped or fails, the chain throws `AllProvidersExhausted`, which the answer service turns into no answer.

### 9.3 State file

`data/ai-state.json` holds, per provider: cooldown until, consecutive rate limits, last success time, and counters for calls, successes, rate limits, and failures. It is written after every classification and read at startup, so a restart respects an exhausted provider. Disabled-for-run state is not persisted.

### 9.4 Test command

`test-ai` sends one sample question through the chain, prints which provider and model answered, and prints the current state table. This is the first thing the user runs after acquiring keys.

## 10. Runner

```
load config and profile
runId = timestamp
open storage, load applied ids and Q&A cache
build provider chain with persisted state
build answer service with the four tiers
launch browser, ensure logged in
applied = 0, consecutiveFailures = 0
for each job from portal.search(filters):
  stop if applied >= MAX_APPLICATIONS_PER_RUN
  skip if id already in applied ids
  skip if title or company matches an exclusion
  outcome = portal.apply(job, answerService.answer)
  append ApplicationRecord and QaRecords
  if failed: consecutiveFailures += 1, abort if >= MAX_CONSECUTIVE_FAILURES
  else: consecutiveFailures = 0
  if applied: applied += 1
  wait a random delay between MIN_DELAY_MS and MAX_DELAY_MS
print the run summary
close the browser
```

Stop conditions: cap reached, no more jobs, consecutive failure limit, human typed `q`, or Ctrl+C. Ctrl+C finishes writing the current record before exiting.

Skipped records are written for exclusions and dry runs too, so the dashboard shows why a job was not applied to. Already-applied ids from earlier runs are not re-written.

CLI commands, run through tsx:

| Command | Does |
| --- | --- |
| apply | The loop above |
| dashboard | Starts the dashboard server |
| check-login | Opens the browser, reports whether the session is valid, pauses for login if not |
| test-ai | Section 9.4 |

## 11. Storage

`applications.jsonl` and `qa-log.jsonl` are append-only, one JSON object per line, written with a single `appendFile` call per record so a crash cannot leave a half-written line in the middle of the file. Reads parse line by line and skip a malformed trailing line with a warning.

The applied-id index is built at startup from `applications.jsonl` and includes only records with status `applied`. The Q&A cache is built from `qa-log.jsonl`, latest record per question key wins.

Screenshots are PNG files named `{runId}-{jobId}.png`.

## 12. Dashboard

A single Node HTTP server, started by the dashboard command, that serves:

| Route | Returns |
| --- | --- |
| GET / | The static page |
| GET /api/applications | All application records, newest first, with optional status, from, to, and text filters |
| GET /api/applications/:id/qa | The Q&A records for one application |
| GET /api/stats | Counts by status, by day, by answer source, by AI provider, and the current provider cooldowns |
| GET /api/runs | One row per run id with counts |

The page shows a stats strip, a per-day bar of applications, a filterable table of applications with status, company, title, posted date, and a link to the job, and an expandable Q&A panel per row. Reads happen on each request, no caching, so the page reflects a run in progress after a refresh.

## 13. Error handling summary

| Situation | Behaviour |
| --- | --- |
| Invalid env or profile | Exit before the browser opens, print every problem |
| Not logged in, captcha, session lost | Pause for the human, then continue |
| Job page throws or times out | Record failed with reason and screenshot, continue |
| Question cannot be answered | Pause for the human, or fail the job when pausing is off |
| AI provider rate limited or down | Cool down, next provider |
| All providers exhausted | Same as cannot be answered, and a warning once per run |
| Consecutive failures reach the limit | Abort the run, print a hint that selectors may have changed |
| Malformed line in a log file | Skip it with a warning |
| Ctrl+C | Finish the current record, close the browser, print the summary |

## 14. Testing

Unit tests with Vitest, no network and no Naukri:

- config: required values, defaults, malformed values, provider list expansion.
- profile: validation, rendering for the prompt.
- question key: stable across whitespace and option order.
- storage: append, read, malformed trailing line, applied index, cache lookup.
- rule answerer: regex order, option matching, non-matching rule falls through.
- cache answerer: source and confidence filters.
- parse-answer: fences, wrong shape, index out of range, text length, number and date.
- provider chain: fake fetch returning 429, 402, 401, 500, and success in various orders; cooldown math; state persistence; all exhausted.
- runner: fake portal and fake answer service, caps, exclusions, consecutive failure abort, record contents.

Parser tests with Playwright against saved fixtures: each HTML file from the spike is loaded with `page.setContent`, and the questionnaire reader must produce the expected Question. Fill logic is tested the same way by checking the DOM after a fill.

Manual integration: `check-login`, then `test-ai`, then `apply` with dry run on, then `apply` with a cap of one, before any larger run.

## 15. Security and privacy

- `.env`, `profile/`, and `data/` are gitignored. The repo holds only `.env.example` and `profile.example.yaml` with placeholders.
- API keys are read from env and never logged. Log lines that mention a provider print its name only.
- Email and phone are left out of the AI prompt.
- Browser session cookies stay in the local profile directory.
- The dashboard binds to localhost only.

## 16. Milestones

1. Scaffold: package, TypeScript, Vitest, Playwright, gitignore, env example, profile example, CLI skeleton.
2. Config, core types, question key, storage, with tests.
3. AI client, provider chain, state file, parse-answer, prompt, test-ai command, with tests.
4. Answer service with all four tiers, with tests.
5. Naukri discovery spike, producing fixtures and a confirmed selectors file.
6. Naukri portal: session, search, apply, questionnaire, with fixture tests.
7. Runner, delays, pause helpers, apply and check-login commands, with tests.
8. Dashboard server and page.
9. Hardening: dry run against Naukri, a cap-of-one real run, README.

## 17. Future work

- Indeed and Wellfound portals implementing the same interface.
- A helper command that drafts `profile.yaml` from the resume PDF with AI, for the user to edit.
- Scheduling through the OS task scheduler or a loop command.
- Dashboard actions such as retrying failed jobs.

## Appendix A: Acquiring free-tier API keys

These steps reflect provider sites as known at the time of writing. Free tiers change often, so confirm each on the provider's own site before relying on it. Each row's base URL is the built-in default the tool uses for that provider name.

| Name | Where to get a key | Base URL used by the tool |
| --- | --- | --- |
| groq | Sign up at console.groq.com, open API Keys, create a key | https://api.groq.com/openai/v1 |
| gemini | Sign in at aistudio.google.com, choose Get API key, create a key | https://generativelanguage.googleapis.com/v1beta/openai |
| openrouter | Sign in at openrouter.ai, open Keys, create a key. Free models carry a `:free` suffix in their id | https://openrouter.ai/api/v1 |
| cerebras | Sign up at cloud.cerebras.ai, open API Keys, create a key | https://api.cerebras.ai/v1 |
| mistral | Sign up at console.mistral.ai, pick the free experiment plan, create a key | https://api.mistral.ai/v1 |
| github | Create a fine-grained personal access token at github.com/settings/tokens with the models read permission | https://models.github.ai/inference |
| huggingface | Create a token at huggingface.co/settings/tokens | https://router.huggingface.co/v1 |
| nvidia | Sign in at build.nvidia.com, generate an API key | https://integrate.api.nvidia.com/v1 |

Any other OpenAI-compatible provider can be added by listing a new name in `AI_PROVIDERS` and setting its base URL, key, and model in env.
