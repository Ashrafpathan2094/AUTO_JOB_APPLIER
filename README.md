# Job Auto Applier

Applies to Naukri jobs that match filters from `.env`, answers screening questions from your profile, a cache, and free-tier AI, and logs everything to local files with a dashboard on top. Indeed and Wellfound are planned as further portals.

## Setup

1. Node.js 22 or newer.
2. `npm install` then `npx playwright install chromium`.
3. `cp .env.example .env` and edit it. `NAUKRI_KEYWORDS` is required.
4. `cp profile/profile.example.yaml profile/profile.yaml` and fill in your details and default answers.
5. Get at least one free-tier AI key (see the spec's Appendix A in `docs/superpowers/specs/`) and set `AI_<NAME>_API_KEY` plus `AI_<NAME>_MODEL`. Then set `AI_PROVIDERS` to that provider's name (see AI providers below).

`.env`, `profile/`, and `data/` are gitignored. Keys are sent only to the provider they belong to.

## AI providers

`AI_PROVIDERS` is a comma-separated list of providers, tried in the order listed. Each listed provider needs its own `AI_<NAME>_API_KEY` and `AI_<NAME>_MODEL`. If one is missing, the tool stops with a configuration error. `.env.example` lists four providers, so with a single key, set `AI_PROVIDERS` to that one name, for example `AI_PROVIDERS=groq`. A provider name the tool does not know also needs `AI_<NAME>_BASE_URL`.

If no provider can answer a question, the terminal asks you (see During a run).

## Commands

| Command | Does |
| --- | --- |
| `npm run check-login` | Opens the browser, lets you log in once, saves the session |
| `npm run test-ai` | Sends one sample question through the provider chain |
| `npm run apply` | Searches and applies, within the caps in `.env` |
| `npm run dashboard` | Serves the dashboard on `http://127.0.0.1:3000` |
| `npm test` | Offline test suite |
| `npm run spike:naukri` | Fixture capture tool for when Naukri changes its markup |

The dashboard listens on `127.0.0.1` only, so other devices on your network cannot open it.

## First run, in this order

1. `npm run check-login`
2. `npm run test-ai`
3. `npm run apply` with `DRY_RUN=true`
4. `npm run apply` with `DRY_RUN=false` and `MAX_APPLICATIONS_PER_RUN=1`
5. Raise the cap.

`.env.example` sets `DRY_RUN=true`, and it should stay on for the first runs. The code treats a missing `DRY_RUN` as `false`, so keep the line in `.env`.

## During a run

- When no tier can answer a question, the terminal asks you. Type an option number or text, `s` to skip the job, `q` to stop after this job.
- Ctrl+C finishes the current job, writes its record, and exits.
- Every failed job leaves a screenshot in `data/screenshots/`.

## When Naukri changes

Failures on every job with `no_apply_button` or `no_outcome` mean a selector drifted. Run `npm run spike:naukri`. It saves redacted captures to `data/fixtures-raw/`. Review them, then move the affected fixture into `tests/fixtures/naukri/`. Update `src/portals/naukri/selectors.ts` to match, and run `npm test`.

## Layout

See `docs/superpowers/specs/2026-10-25-naukri-auto-applier-design.md` for the design and `docs/superpowers/plans/` for the implementation plans.
