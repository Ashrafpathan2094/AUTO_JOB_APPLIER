# Job Auto Applier

Applies to matching jobs on Naukri, using the search settings in `.env`. It answers application questions from your profile, from answers saved in earlier runs, and optionally from free AI services. It writes everything to files on your computer. A dashboard in your browser shows the results, what Naukri reports about each application, and how often recruiters find your profile.

Naukri is the only job site supported so far. Indeed and Wellfound are planned.

## Setup

Run every command from the project folder, the one that holds `.env` and `data/`.

1. Install Node.js 22 or newer.
2. Run `npm install`, then `npx playwright install chromium`. The second command installs the browser the tool drives.
3. Copy `.env.example` to `.env` and edit it. `NAUKRI_KEYWORDS` (the words to search jobs for) must be set before `npm run apply` will run.
4. Copy `profile/profile.example.yaml` to `profile/profile.yaml` and fill in your details and default answers, which are the answers the tool gives to common questions.
5. Copy `profile/resume.template.txt` to `profile/resume.txt` and fill it, by hand or with any AI chat. See Your resume for the AI below.
6. Either get one free key from an AI provider and set it up as described under AI answers below, or set `AI_PROVIDERS=none` in `.env`. If you do neither, `npm run apply` and `npm run test-ai` stop with a configuration error.

`.env`, `data/`, `profile/profile.yaml`, and `profile/resume.txt` are gitignored. Keys are sent only to the provider they belong to.

## Your resume for the AI

When the AI answers a screening question, it reads `profile/resume.txt`: a text file in a fixed format with your resume, your job preferences, and the facts recruiters often ask about, such as mentoring, code reviews, or night shifts. The more it holds, the fewer questions the tool has to guess.

- Make it from `profile/resume.template.txt`. Copy the template to `profile/resume.txt` and fill it in.
- To fill it by hand, write your answer after each colon, and leave a line empty when it does not apply.
- To fill it with an AI chat, copy the whole template into the chat, paste your resume after it, and send the request written at the top of the template. Then copy the reply over the part of the file between the START OF RESUME and END OF RESUME lines.
- After either, fill the Job preferences and Facts recruiters often ask about sections yourself, and check the rest. A resume rarely says them.
- Lines that start with `>` are instructions, and the tool never reads them.
- Your email and phone number stay in the file. The tool removes them, and anything else that looks like an email address or a phone number, before the text goes to an AI service.
- The total years, skills, job title, and summary in the file are also what the guesses and the dashboard use.
- While the file is missing, or holds fewer than five filled lines, the AI reads `profile/profile.yaml` instead. Each run says at the start which one it reads, and the Health page shows it too.
- `profile/profile.yaml` still holds your default answers, the rules the tool tries before the AI, so keep it.
- `RESUME_PATH` in `.env` can point to another place for the filled file.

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
- To run without AI, set `AI_PROVIDERS=none`. Each question that your profile and saved answers cannot settle then gets a guess, as described under During a run, or goes to the terminal prompt when `GUESS_UNKNOWN_ANSWERS=false`.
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
| `npm run sync` | Pulls Naukri's own status for every application you made: viewed, shortlisted, and so on, plus how often your profile appears in recruiter searches. A browser window opens for a few seconds. Runs by itself at the end of each live `apply` unless `SYNC_AFTER_RUN=false`. No AI keys are needed. |
| `npm run dashboard` | Serves the dashboard at `http://127.0.0.1:3000`. The port is `DASHBOARD_PORT` (default 3000). No AI keys are needed. |
| `npm run spike:naukri` | Saves copies of Naukri pages to `data/fixtures-raw/` so you can inspect them when Naukri changes its pages. |

`npm run sync` uses the login that `npm run check-login` saved. If that login has expired, it asks you to log in in the browser window and then press Enter in the terminal. Keep `HEADLESS=false`, because Naukri refuses a hidden browser. Do not start a sync while `npm run apply` is running, because both use the same saved browser. A sync takes longer when there are many new or changed applications, because it reads the details of each one, about one second apart. At the end it prints how many applications Naukri knows about and which statuses changed since the last sync. The Dashboard section below describes the Sync button, which does the same thing.

## First run, in this order

1. `npm run check-login`. Log in to Naukri in the browser window.
2. `npm run test-ai`. Skip this step if you set `AI_PROVIDERS=none`.
3. `npm run apply` with `DRY_RUN=true`.
4. `npm run apply` with `DRY_RUN=false`, `MAX_APPLICATIONS_PER_RUN=1`, and `MAX_CONSECUTIVE_FAILURES=1`. The last setting stops the run at the first failed job.
5. When that run looks right, raise the limits.

You can also run `npm run sync` once after step 1. It fills the dashboard with the applications Naukri already lists for you and with how your profile is doing, before the tool has applied to anything.

`.env.example` sets `DRY_RUN=true`, and it should stay on for the first runs. In a dry run the tool does not submit applications. Jobs it would apply to are recorded as skipped with the reason `dry_run`. The code treats a missing `DRY_RUN` as `false`, so keep the line in `.env`.

Keep `HEADLESS=false`, which is the default in `.env.example`. You need a visible browser to log in and to solve a captcha, the "prove you are not a robot" check that Naukri sometimes shows.

## During a run

- If your profile, your saved answers, and the AI providers cannot answer a question, the tool guesses, so a run never stops to wait for you. This is `GUESS_UNKNOWN_ANSWERS=true`, the default. A choice question gets one option picked at random. A text box gets "Yes". A box that asks for a number gets your total years of experience from your resume text or profile, unless the question is a yes-or-no question, which gets "Yes". A date box gets today's date.
- A guessed answer is marked Guess on the dashboard, and its question is listed on the Answers page under Needs a rule, so you can write the answer you want as a rule. A later run never reuses a guess: it asks the AI again first.
- To be asked in the terminal instead, set `GUESS_UNKNOWN_ANSWERS=false`. The terminal then asks you, as long as `PAUSE_ON_UNKNOWN_QUESTION=true` (the default). Type an option number or text. Type `s` to skip this job, or `q` to stop after this job. With both set to false, a job with a question nothing can answer is marked failed.
- Each answered question prints one line saying what was answered and where the answer came from: a profile rule, an answer saved from an earlier run (the same question wording, type, and options), an AI provider with its model and confidence, a guess, or you. With `LOG_LEVEL=debug` the log also shows the question part of the prompt sent to the AI and the raw reply; your profile is never printed.
- Ctrl+C finishes the current job, writes its record, and exits.
- A live run ends with a sync (see `npm run sync`) while the browser is still open, so the window stays open a few seconds longer. A dry run, a run you stop with Ctrl+C, a run that ends with an error, and `SYNC_AFTER_RUN=false` skip it. If the sync fails, your applications are already recorded. The log says the sync failed, and you can run `npm run sync` again.
- A failed job normally leaves a screenshot in `data/screenshots/`, and its record names the file. If the browser cannot take the screenshot, the record has none.
- Only jobs applied to on Naukri itself are tried. Naukri's search reply says which jobs send you to the company's own site, and those are left out before their pages are visited; any that slip through are skipped as `external_apply` on their page. Each such job is recorded once, the first time it is seen, so the dashboard's Skipped page lists it with its link and you can apply yourself.
- A job you marked as applied on the Skipped page is never applied to by the tool.
- At most `MAX_APPLICATIONS_PER_COMPANY` applications (default 2) go to one company across all your runs (the record file is counted at start-up); that company's other postings are skipped as `company_cap`.
- `NAUKRI_REQUIRE_TITLE_KEYWORDS` (optional) keeps a broad search on your stack: a job whose title contains none of those words is skipped as `excluded_title_missing`.
- Radio-button and number questions in the application form have been proven on live applications. When the form shows a checkbox, dropdown, or date question, the tool saves a copy of that form to `data/drawer-captures/` so its layout can be checked if the answer is not accepted.

If the tool stops with "Access Denied", Naukri refused the automated browser. This always happens with `HEADLESS=true`, so set `HEADLESS=false` and run again. The login check reads Naukri's own search reply, so a changed page layout does not make the tool think you are logged out when you are not. It looks for a sign-in marker on the page only when that reply cannot be read.

## Dashboard

Run `npm run dashboard` and open the address it prints. It is `http://127.0.0.1:3000` unless you changed `DASHBOARD_PORT`. Press Ctrl+C in the terminal to stop it. The dashboard listens on `127.0.0.1` only, so other devices on your network cannot open it. It needs no AI keys, and it never shows your keys or your Naukri login.

It reads the files in your data folder. It also reads the skills, the current job title, and the first sentence of the summary from `profile/resume.txt`, or from `profile/profile.yaml` when there is no filled resume text, so it can compare them with jobs and with the words recruiters search for. It writes only when you save something of your own, such as a note or a stage, and when you press Sync. On a new install the pages are empty, and each one says what to do next.

Leave it open during a run. Every 10 seconds it checks for new results and updates the page by itself. While `npm run apply` is going, the top bar shows "Run in progress".

### Around the pages

- The sidebar lists the nine pages: Overview, Applications, Skipped, Pipeline, Companies, Answers, Runs, Visibility, and Health. The number beside Applications is how many applications you have in all. The number beside Skipped is how many skipped jobs are left for you to apply to by hand. The number beside Overview is how many things need your attention. The button at the bottom of the sidebar collapses it to icons.
- The search box in the top bar finds part of a job title, company, location, or question. From any page, it opens Applications with that search.
- The date range in the top bar offers 7d, 30d, 90d, All, and Custom, which takes two dates. It starts at the last 30 days. It applies to Overview, Applications, Skipped, Companies, and Runs, and each of those shows which range it is using. Pipeline, Answers, Visibility, and Health do not use it and say so.
- The Sync button is next to the date range. See Sync below.
- The sun or moon button switches between the dark theme and the light theme. The first time, the dashboard follows your computer's setting.
- The browser remembers your theme, your date range, and how you set up the Applications table: its filters, sort, columns, row height, and rows per page.
- Every page keeps its view in the address: the filters, the sort, the page, the open application, and the date range. A bookmark or a copied link opens the same view on this computer, and Back and Forward step through the views you have seen.

### Keyboard shortcuts

| Keys | What they do |
| --- | --- |
| `/` | Go to the search. On Companies it is the page's own search box. On other pages it is the one in the top bar. |
| `?` | Show the list of shortcuts. The Shortcuts button at the bottom of the sidebar shows it too. |
| `g` then `o`, `a`, `s`, `p`, `c`, `n`, `r`, `v`, or `h` | Go to Overview, Applications, Skipped, Pipeline, Companies, Answers, Runs, Visibility, or Health. |
| `j` and `k` | In a table or on the Pipeline board, move to the next or the previous row or card. |
| Enter | Open the row or card you are on. |
| Esc | Close the detail panel, a menu, or the list of shortcuts. |

None of them works while you are typing in a box.

### Sync

The Sync button in the top bar does what `npm run sync` does. The Visibility and Health pages have a Sync button too. A browser window opens for a few seconds and closes by itself. The top bar says when the last sync happened, for example "synced 12 min ago". When a sync finishes, a message says how many applications Naukri lists and which statuses changed.

The dashboard will not start a sync while `npm run apply` is running, because both use the same saved browser. If your saved Naukri login has expired, a sync started from the dashboard stops at once and tells you to run `npm run check-login` in a terminal. Then sync again.

### Overview

The six figures at the top cover the date range. They are Applications, Recruiter actions (applications a recruiter has acted on, for example by viewing them), Response rate, Shortlisted or further, Needs attention, and Follow-ups due. The first, second, and fourth show their change from the period before, except for All. Response rate is the share of applications that were viewed or went further, even if they were rejected later. Unknown outcomes are not counted in it. Needs attention and Follow-ups due count what is open now, whatever the date range is.

Below the figures are a chart of applications and recruiter actions, the funnel from Applied to Offer, the stages of your applications, and the latest activity. The Needs attention list shows unknown outcomes, questions the tool stopped at, follow-ups that are due, an AI provider that is waiting out a rate limit, and a sync that is more than a day old or has never been run.

### Applications

One row for each application: the ones the tool made, and the ones Naukri lists that the tool did not make. The columns are the job and company, location, when you applied, Naukri's latest status, Naukri's match score from 0 to 100, how many questions were asked and who answered them, the stage, and the follow-up date. Naukri's status and match score appear after a sync has read the application. Search by title, company, location, or the text of a question. The filters are Kind, Stage, Naukri status, Company, Run, Answer source, Match score, Has questions, Starred, and Follow-up. Each filter you use shows as a label with an x to remove it. Clear all removes the filters and the search, and sets the date range to All time. Click a column heading to sort. The Density and Columns buttons change the row height and which columns show.

The table starts with the last 30 days, and the label "Applied: Last 30 days" says so. Remove it, or choose All in the top bar, to see older applications. Export downloads every row that matches the current filters, search, and date range, not only the page you see, as `applications.csv`, a file that opens in a spreadsheet. It includes your notes and tags. Click a row, or press Enter on it, to open its details.

### Application details

The details panel opens at the right of the table. It also opens from the Pipeline and Answers pages. Its header has a star and a link that opens the job on Naukri. Press Esc to close it. It has four tabs:

- Overview: when you applied, the Naukri status, the match score and Naukri's rating of it, how many people applied, the stage, the run, the salary, experience, and work mode, the skills the job asks for (the ones in your profile are highlighted), the parts of your profile that matched, and the job description. A failed application also has a link to its screenshot.
- Questions and answers: each question, the answer given, who gave it, and a Wrong button. See Flagging a wrong answer below.
- Timeline: what the tool did and what Naukri reported, newest first.
- Notes: your own entries. See Notes, tags, and follow-ups below.

### Skipped

Every job the tool skipped, so you can apply to it yourself. Each row shows the job and company, the location, experience, salary, when it was posted, why it was skipped, when it was skipped, and an Open link to the job on Naukri. For a job that applies on the company's site, Open takes you to its Naukri page, where the button for the company's site is. Click the title, or press Enter on a row, to see the job's details.

The page has two tabs:

- **Pending**: jobs you have not applied to yet. After you apply on the job's page, press Mark applied. The job moves to Applied, and the tool never applies to it, in this run or later ones.
- **Applied**: jobs you marked, each with an Undo button. Only your own marks count. Nothing Naukri says moves a job here, not even after a sync, because you may apply somewhere Naukri cannot see, such as LinkedIn or the company's own site.

The buttons under the tabs filter by reason, each with its count. The search box finds part of a title, company, or location. The date range limits the list to jobs skipped in that period. Dry runs are not listed, since a live run applies to those jobs itself. The reasons are:

| Reason | What it means |
| --- | --- |
| Company site | The job is applied to on the company's own site, which the tool does not do. |
| Title word excluded | The title has a word in `NAUKRI_EXCLUDE_TITLE_KEYWORDS`. |
| Title lacks your words | `NAUKRI_REQUIRE_TITLE_KEYWORDS` is set and the title has none of those words. |
| Company excluded | The company matches `NAUKRI_EXCLUDE_COMPANIES`. |
| Company limit | The tool already applied to `MAX_APPLICATIONS_PER_COMPANY` jobs at that company. |
| No Apply button | The job page showed no Apply button, for example a walk-in, a closed posting, or a page that did not load fully. |
| Already applied | The job page said it was applied to already. Mark it applied if that is right. |
| Left Naukri, or Link not on Naukri | The job link led away from naukri.com, so the tool did not touch the page. |
| You skipped it, or You stopped the run | You typed `s` or `q` at the terminal prompt, which only shows with `GUESS_UNKNOWN_ANSWERS=false`. |

Jobs the tool applied to in an earlier run, or left with an unknown outcome, are not skipped again and are not listed here. They are under Applications.

### Pipeline

A board with seven columns, in this order: Applied, Viewed, Shortlisted, Interview, Offer, Rejected, and Withdrawn. Rejected and Withdrawn start collapsed, and a button on each opens it. Each application is a card with its title, company, when you applied, a match bar, and Naukri's latest status. Click the star on a card to turn it on or off. The three dots on a card open a menu that moves it to another stage. Reset to automatic, which shows only when you set the stage yourself, goes back to what the tool and Naukri say. An application whose outcome the tool could not confirm waits in Applied with an "Outcome unknown" label. Click a card, or press Enter on it, to open its details. The date range does not apply here.

### Companies

One row for each company you applied to. It shows the number of applications, how many outcomes are unknown, the newest Naukri status, the stages of the applications, the average match score, whether the limit for one company (`MAX_APPLICATIONS_PER_COMPANY`) is reached, and a trend for the last 30 days. Click a company to open Applications filtered to it. The search box finds a company by name. The date range changes which applications are counted. The limit and the trend do not follow it.

### Answers

Every question the tool was asked, grouped by its wording. Each group shows how often the question was asked, the answers given and how often, and who answered: your rules, answers saved from earlier runs, an AI provider, a guess, or you at the terminal. Each group also has a suggested rule with a Copy button. Paste the rule under `defaultAnswers` in `profile/profile.yaml`, after the rules already there and lined up with them. Rules are checked in order, and the first match wins. The suggested answer is the one given most often that you have not flagged and that was not a guess, so read it before you paste it.

If no answer can be pasted as it is, the box gives only the `match:` line and leaves `answer:` for you to write. That happens, for example, when none was given, when every answer is flagged, or when the answer holds an email address or a phone number. Questions that need a rule come first, under Needs a rule. They are questions the tool had to guess, questions that stopped an application, and questions whose every answer you flagged, as long as nothing has answered them since. Email addresses and phone numbers in answers show as `[email]` and `[phone]`. The date range does not apply here.

### Runs

One row for each run of `npm run apply`, newest first. It shows when the run started, how long it took, whether it was live or a dry run, how many applications it made, skipped, and failed, how many jobs it left out, and why it stopped. Left out means jobs that apply on the company's own site and jobs whose link could not be trusted. The arrow at the left of a row opens the search filters and limits that run used. A run from before runs were logged says "not recorded". The run id opens Applications with every attempt of that run, skipped and failed ones included. A run in progress is always on top. The date range changes which runs are listed.

### Visibility

How your profile does on Naukri, from the last sync. The four figures at the top are search appearances over 7 days and over 90 days, recruiter actions on your profile over 90 days (views, downloads, and the like), and the match of your applications: the share that Naukri rates a high or complete match for the job. The first three show their change since the previous sync, for example "+12 vs the previous sync". The first sync has nothing earlier to compare with, so it says "no earlier figure". Charts show search appearances by day and by month, how Naukri rated the applications, and which parts of your profile matched. A list shows the words recruiters searched for, each marked as in your profile or not. Add a missing word to your profile only if it is true of you. The Sync button is on this page too. The date range does not apply here.

### Health

Whether the tool can do its work. It lists the AI providers as ready, cooling down, or not in use, with their number of calls, successes, rate limits, and failures. It also shows the last sync, the version and the data folder, each data file with its size and number of lines, and the settings in use. The settings are the ones the dashboard read when it started, so restart the dashboard after you change `.env`. Keys and logins are never shown. The Sync button is on this page too. The date range does not apply here.

### Stages

A stage says where an application stands.

| Stage | What it means |
| --- | --- |
| Applied | The application went in. Naukri has reported nothing more yet. |
| Viewed | Naukri says a recruiter viewed your application or resume. |
| Shortlisted | Naukri says you were shortlisted or contacted. |
| Interview | You have an interview. You set this stage yourself. |
| Offer | You have an offer. You set this stage yourself. |
| Rejected | Naukri says you were rejected or not shortlisted. You can also set it yourself. |
| Withdrawn | You pulled out. You set this stage yourself. |

Viewed, Shortlisted, and Rejected come from Naukri's statuses after a sync. You set Interview, Offer, and Withdrawn. You can set any stage by hand, in the table, on the Pipeline board, or in the Notes tab. A stage you set always wins. Choose Reset to automatic to go back to what the tool and Naukri say. The funnel on the Overview counts the furthest step each application reached, so an application that was viewed and then rejected still counts as viewed.

### Naukri-only and unknown-outcome rows

- **Naukri only.** An application that Naukri lists but this tool did not make, for example one you made by hand, or before you used the tool. It has a "Naukri only" label, and no questions were recorded for it.
- **Unknown outcome.** The tool clicked Apply but did not see Naukri confirm it, so the application may or may not have gone through. Check it on Naukri. It stays under Needs attention on the Overview until Naukri lists it (its row then shows Naukri's status) or you set its stage. On the Pipeline board it waits in Applied with an "Outcome unknown" label.
- **Skipped and failed.** Jobs the tool did not apply to. Skipped jobs have their own page, Skipped, described above. In the Applications table both are hidden by default. Choose them under Kind in the filters, and a Reason column shows why. The figures, charts, Pipeline, and Companies count only real applications: those the tool made, unknown outcomes, and Naukri-only ones.

### Notes, tags, and follow-ups

In the Notes tab you can set the stage, a follow-up date, a star, tags, and a note. A tag is a short label. You can add up to 12, each up to 32 characters. A note can hold up to 4,000 characters, and it saves when you click away or press Ctrl+Enter. Everything else saves as soon as you change it, and a message says so. Stars also show in the table and on the Pipeline board. A follow-up that is due or overdue counts in the Follow-ups due figure on the Overview, and the Follow-up filter on Applications lists it. Your entries are kept in `data/annotations.jsonl`.

### Flagging a wrong answer

If the tool gave a wrong answer, open the application, go to the Questions and answers tab, and press Wrong beside it. Press it again to take the flag off. The next time `npm run apply` starts, the tool will not reuse that answer, so it answers that question again some other way. Flagging does not change an application you already sent, and it does not change the rules in your profile. If a rule gave the wrong answer, edit the rule. When every answer to a question is flagged, the question appears on the Answers page under Needs a rule, with a suggested rule to paste into `profile/profile.yaml`.

## When Naukri changes its pages

If runs start skipping every job or failing on the questionnaire, Naukri has probably changed its page layout. Run `npm run spike:naukri`: a browser window opens. Browse to the page in question and type `save <name>` to save its HTML to `data/fixtures-raw/` (or `save <name> <CSS selector>` for one part of it), `count <CSS selector>` to see how many elements match, `url` for the current address, and `quit` to finish. Compare what you saved with the selectors in `src/portals/naukri/selectors.ts` and update them. Saved pages can contain personal details, so they stay in the gitignored `data/` folder.

The sync does not read page layouts. It asks Naukri for the same information its own pages show, so it can stop working when Naukri changes how it answers. If a sync warns that it could not read a reply, set `LOG_LEVEL=debug` in `.env` and run `npm run sync` again. The log then shows the names and types of what each reply holds, never the values.

## Where things are

- `.env`: your settings. Copy it from `.env.example`. Gitignored.
- `profile/profile.yaml`: your details and default answers. Gitignored. The example file beside it is committed.
- `profile/resume.txt`: your resume for the AI, made from `profile/resume.template.txt`. Gitignored. The template is committed.
- `data/`: everything the tool writes. Gitignored.
  - `applications.jsonl`: one line for each job the tool handled.
  - `qa-log.jsonl`: each question, its answer, and where the answer came from.
  - `ai-state.json`: the state of each AI provider.
  - `runs.jsonl`: two lines for each run, one when it starts and one when it ends, with the filters and limits it used, its counts, and why it stopped.
  - `run-state.json`: written every 30 seconds while a run is going, and removed when it ends. The dashboard uses it to show that a run is in progress.
  - `naukri-status.jsonl`: Naukri's own status for each application, from the sync. A line is added only when something changed.
  - `naukri-performance.jsonl`: one line for each sync, with how often your profile appeared in searches, the recruiter actions, the words recruiters searched for, and your match ratings.
  - `annotations.jsonl`: what you set on the dashboard: stages, notes, tags, follow-up dates, stars, answers you flagged as wrong, and skipped jobs you marked as applied by hand.
  - `screenshots/`: screenshots of failed jobs.
  - `drawer-captures/`: copies the tool saves for checking: application forms with a checkbox, dropdown, or date question, and pages where it did not see how an application ended.
  - `browser-profile/`: the saved Naukri login.
  - `fixtures-raw/`: captures from `npm run spike:naukri`.
- `src/`: the code.
