# Job Auto Applier

Applies to matching jobs on Naukri, using the search settings in `.env`. It answers application questions from your profile, from answers saved in earlier runs, and optionally from free AI services. It writes everything to files on your computer, and a dashboard in your browser shows the results.

Naukri is the only job site supported so far. Indeed and Wellfound are planned.

## Setup

Run every command from the project folder, the one that holds `.env` and `data/`.

1. Install Node.js 22 or newer.
2. Run `npm install`, then `npx playwright install chromium`. The second command installs the browser the tool drives.
3. Copy `.env.example` to `.env` and edit it. `NAUKRI_KEYWORDS` (the words to search jobs for) must be set before `npm run apply` will run.
4. Copy `profile/profile.example.yaml` to `profile/profile.yaml` and fill in your details and default answers, which are the answers the tool gives to common questions.
5. Either get one free key from an AI provider and set it up as described under AI answers below, or set `AI_PROVIDERS=none` in `.env`. If you do neither, `npm run apply` and `npm run test-ai` stop with a configuration error.

`.env`, `data/`, and `profile/profile.yaml` are gitignored. Keys are sent only to the provider they belong to.

## AI answers

AI is optional. The tool tries your profile and your saved answers first, and asks an AI provider only when those cannot answer. An AI provider is an online AI service with a free tier.

- `AI_PROVIDERS` lists the providers to try, in the order listed. `.env.example` lists only Groq, so add the others as you get their keys, for example `AI_PROVIDERS=groq,gemini,openrouter`.
- Each listed provider needs its own key (`AI_<NAME>_API_KEY`) and model (`AI_<NAME>_MODEL`). If one is missing, the tool stops with a configuration error and does nothing else. List only the providers whose keys you have.
- With one key, set `AI_PROVIDERS` to that one provider name. This example uses Groq:

  ```
  AI_PROVIDERS=groq
  AI_GROQ_API_KEY=paste-your-key-here
  AI_GROQ_MODEL=openai/gpt-oss-120b
  ```

  Groq's limits page, console.groq.com/settings/limits, lists the models your account can use. Set `AI_GROQ_MODEL` to one of them.
- To run without AI, set `AI_PROVIDERS=none`. Each question that your profile and saved answers cannot settle then goes to the terminal prompt, as long as `PAUSE_ON_UNKNOWN_QUESTION=true` (the default).
- A provider name the tool does not know also needs `AI_<NAME>_BASE_URL`, the provider's API address.
- `AI_MAX_TOKENS` (default 1024) limits how long one AI reply can be, counted in tokens, which are small pieces of text. Some models think before they answer, and the thinking counts toward the limit. If `npm run test-ai` reports that a reply was cut off before any answer, raise it.
- Model names change, and a provider may offer your account only some of its models. The names below are the ones in `.env.example`. Confirm a name on the provider's own page before you use it.

| Provider | Key setting | Model setting |
| --- | --- | --- |
| groq | `AI_GROQ_API_KEY` | `AI_GROQ_MODEL=openai/gpt-oss-120b` |
| gemini | `AI_GEMINI_API_KEY` | `AI_GEMINI_MODEL=gemini-3.5-flash-lite` |
| openrouter | `AI_OPENROUTER_API_KEY` | `AI_OPENROUTER_MODEL=openrouter/free` |
| cerebras | `AI_CEREBRAS_API_KEY` | `AI_CEREBRAS_MODEL=qwen-3.8-27b` |

- Gemini: a new key from Google AI Studio starts with `AQ.`, not `AIza`.
- Cerebras: its key works only after you add a payment method to your Cerebras account. Until then, leave `cerebras` out of `AI_PROVIDERS`.

Keep your keys private. Never paste a key into a chat, an issue, or a screenshot. If a key ends up in one of those places, regenerate it at the provider and put the new one in `.env`.

## Commands

| Command | What it does |
| --- | --- |
| `npm run check-login` | Opens the browser so you can log in to Naukri once. The login is saved for later runs. No AI keys are needed. |
| `npm run test-ai` | Sends one sample question to your AI providers and shows the reply. |
| `npm run apply` | Searches Naukri and applies to matching jobs, up to the limits in `.env`. |
| `npm run dashboard` | Serves the dashboard at `http://127.0.0.1:3000`. The port is `DASHBOARD_PORT` (default 3000). No AI keys are needed. |
| `npm run spike:naukri` | Saves copies of Naukri pages to `data/fixtures-raw/` so you can inspect them when Naukri changes its pages. |

The dashboard listens on `127.0.0.1` only, so other devices on your network cannot open it. It reads `applications.jsonl`, `qa-log.jsonl`, and `ai-state.json` from your data folder. Refresh the page to see new results.

## First run, in this order

1. `npm run check-login`. Log in to Naukri in the browser window.
2. `npm run test-ai`. Skip this step if you set `AI_PROVIDERS=none`.
3. `npm run apply` with `DRY_RUN=true`.
4. `npm run apply` with `DRY_RUN=false`, `MAX_APPLICATIONS_PER_RUN=1`, and `MAX_CONSECUTIVE_FAILURES=1`. The last setting stops the run at the first failed job.
5. When that run looks right, raise the limits.

`.env.example` sets `DRY_RUN=true`, and it should stay on for the first runs. In a dry run the tool does not submit applications. Jobs it would apply to are recorded as skipped with the reason `dry_run`. The code treats a missing `DRY_RUN` as `false`, so keep the line in `.env`.

Keep `HEADLESS=false`, which is the default in `.env.example`. You need a visible browser to log in and to solve a captcha, the "prove you are not a robot" check that Naukri sometimes shows.

## During a run

- If your profile, your saved answers, and the AI providers cannot answer a question, the terminal asks you, as long as `PAUSE_ON_UNKNOWN_QUESTION=true` (the default). Type an option number or text. Type `s` to skip this job, or `q` to stop after this job.
- With `PAUSE_ON_UNKNOWN_QUESTION=false`, a job with a question nothing can answer is marked failed instead of asking you.
- Ctrl+C finishes the current job, writes its record, and exits.
- A failed job normally leaves a screenshot in `data/screenshots/`, and its record names the file. If the browser cannot take the screenshot, the record has none.
- Only jobs applied to on Naukri itself are tried. Naukri's search reply says which jobs send you to the company's own site, and those are left out before their pages are visited; any that slip through are skipped as `external_apply` on their page.
- At most `MAX_APPLICATIONS_PER_COMPANY` applications (default 2) go to one company across all your runs (the record file is counted at start-up); that company's other postings are skipped as `company_cap`.
- `NAUKRI_REQUIRE_TITLE_KEYWORDS` (optional) keeps a broad search on your stack: a job whose title contains none of those words is skipped as `excluded_title_missing`.
- Radio-button and number questions in the application form have been proven on live applications. When the form shows a checkbox, dropdown, or date question, the tool saves a copy of that form to `data/drawer-captures/` so its layout can be checked if the answer is not accepted.

If the tool stops with "Access Denied", Naukri refused the automated browser. This always happens with `HEADLESS=true`, so set `HEADLESS=false` and run again. The login check reads Naukri's own search reply, so a changed page layout does not make the tool think you are logged out when you are not. It looks for a sign-in marker on the page only when that reply cannot be read.

## When Naukri changes its pages

If runs start skipping every job or failing on the questionnaire, Naukri has probably changed its page layout. Run `npm run spike:naukri`: a browser window opens. Browse to the page in question and type `save <name>` to save its HTML to `data/fixtures-raw/` (or `save <name> <CSS selector>` for one part of it), `count <CSS selector>` to see how many elements match, `url` for the current address, and `quit` to finish. Compare what you saved with the selectors in `src/portals/naukri/selectors.ts` and update them. Saved pages can contain personal details, so they stay in the gitignored `data/` folder.

## Where things are

- `.env`: your settings. Copy it from `.env.example`. Gitignored.
- `profile/profile.yaml`: your details and default answers. Gitignored. The example file beside it is committed.
- `data/`: everything the tool writes. Gitignored.
  - `applications.jsonl`: one line for each job the tool handled.
  - `qa-log.jsonl`: each question, its answer, and where the answer came from.
  - `ai-state.json`: the state of each AI provider.
  - `screenshots/`: screenshots of failed jobs.
  - `browser-profile/`: the saved Naukri login.
  - `fixtures-raw/`: captures from `npm run spike:naukri`.
- `src/`: the code.
