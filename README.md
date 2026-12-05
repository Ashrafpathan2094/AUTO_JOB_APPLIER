# Job Auto Applier

Applies to matching jobs on Naukri for you. It searches with the settings in `.env`, opens each matching job, and answers the application questions from your own rules, from answers saved in earlier runs, and from a free AI service that reads your resume text. It writes everything to files on your computer. A dashboard in your browser shows your applications, what Naukri reports about each one, the jobs it skipped so you can apply to them yourself, and how often recruiters find your profile.

It applies on Naukri, on Indeed (Indeed's "Easily apply" jobs, whose form is on Indeed itself), and on Wellfound (from the jobs list your saved search shows, with a note the AI writes for each job). Each site runs on its own command, with its own search settings, and all three can run at the same time (`npm run apply:all`).

It can also keep your profile fresh on all three sites, so recruiters who search the sites for people like you find you sooner (`npm run refresh`, on a schedule if you like). See Keeping your profiles fresh for recruiters.

And it can read LinkedIn posts for openings that give an email address (`npm run posts`): the AI scores each job post against your resume, every post is kept on the dashboard's Posts page, and the addresses of the openings that fit and name one go to the Emails page. LinkedIn is a source of posts only; nothing is applied for there. See LinkedIn posts, and read its section on the risk to your account first.

## Contents

- [What you need](#what-you-need)
- [Setup, step by step](#setup-step-by-step)
  - [1. Download and install](#1-download-and-install)
  - [2. Create your settings file, .env](#2-create-your-settings-file-env)
  - [3. Create your profile file, profile/profile.yaml](#3-create-your-profile-file-profileprofileyaml)
  - [4. Create your resume file for the AI, profile/resume.txt](#4-create-your-resume-file-for-the-ai-profileresumetxt)
  - [5. Add a free AI key](#5-add-a-free-ai-key)
  - [6. Log in to Naukri once](#6-log-in-to-naukri-once)
  - [7. Optional: load what Naukri already knows](#7-optional-load-what-naukri-already-knows)
  - [8. Do a dry run](#8-do-a-dry-run)
  - [9. Apply to one job for real](#9-apply-to-one-job-for-real)
  - [10. Run it for real](#10-run-it-for-real)
- [Applying on Indeed](#applying-on-indeed)
- [Applying on Wellfound](#applying-on-wellfound)
- [Running every site at once](#running-every-site-at-once)
- [Keeping your profiles fresh for recruiters](#keeping-your-profiles-fresh-for-recruiters)
- [Emailing the addresses on the Emails page](#emailing-the-addresses-on-the-emails-page)
  - [Removing addresses](#removing-addresses)
  - [Adding addresses by hand](#adding-addresses-by-hand)
  - [Your email template](#your-email-template)
- [LinkedIn posts](#linkedin-posts)
  - [The risk to your LinkedIn account](#the-risk-to-your-linkedin-account)
  - [Setting it up](#setting-it-up)
  - [What a run does](#what-a-run-does)
  - [Which openings fit](#which-openings-fit)
  - [What a run prints, and how it stops](#what-a-run-prints-and-how-it-stops)
  - [Sending from the run](#sending-from-the-run)
  - [The Posts page](#the-posts-page)
  - [Posts on the Emails, Links, and Health pages](#posts-on-the-emails-links-and-health-pages)
- [Updating](#updating)
- [If something goes wrong](#if-something-goes-wrong)
  - [Why a run stopped](#why-a-run-stopped)
  - [Why a job failed](#why-a-job-failed)
- [Setting this up with an AI assistant](#setting-this-up-with-an-ai-assistant)
- [Your resume for the AI](#your-resume-for-the-ai)
- [AI answers](#ai-answers)
  - [Typed answers](#typed-answers)
- [AI match](#ai-match)
  - [Company-site jobs](#company-site-jobs)
  - [When your resume text changes](#when-your-resume-text-changes)
  - [Kept job descriptions](#kept-job-descriptions)
- [All settings](#all-settings)
- [Commands](#commands)
- [The browser window](#the-browser-window)
- [During a run](#during-a-run)
- [Dashboard](#dashboard)
  - [Around the pages](#around-the-pages)
  - [Keyboard shortcuts](#keyboard-shortcuts)
  - [Sync](#sync)
  - [Overview](#overview)
  - [Applications](#applications)
  - [Application details](#application-details)
  - [Skipped](#skipped)
  - [Links and Emails](#links-and-emails)
  - [Pipeline](#pipeline)
  - [Companies](#companies)
  - [Answers](#answers)
  - [Runs](#runs)
  - [Visibility](#visibility)
  - [Health](#health)
  - [Audit](#audit)
  - [Stages](#stages)
  - [Outside-the-tool and unknown-outcome rows](#outside-the-tool-and-unknown-outcome-rows)
  - [Notes, tags, and follow-ups](#notes-tags-and-follow-ups)
  - [Flagging a wrong answer](#flagging-a-wrong-answer)
- [When a site changes its pages](#when-a-site-changes-its-pages)
- [Where things are](#where-things-are)

## What you need

- A Windows, macOS, or Linux computer with a screen. The tool drives a visible browser window, because Naukri refuses hidden ones.
- Google Chrome, from google.com/chrome. The tool opens the Chrome installed on the computer, in a maximized window, rather than a browser of its own, and keeps the main signs that a program drives it out of the sites' sight (see The browser window).
- Node.js 22 or newer, from nodejs.org. To check, run `node --version`. It should print v22 or higher.
- Git, from git-scm.com, to download the project. To check, run `git --version`.
- A Naukri account with an up-to-date profile and resume. The tool applies with the resume your Naukri profile holds. It uploads nothing.
- Recommended: a free API key from at least one AI service, such as Groq, Google AI Studio for Gemini, or OpenRouter. Step 5 says how. Without one, set `AI_PROVIDERS=none` (with the line as `.env.example` has it and no key, every command that uses the AI stops with `Invalid configuration:`); the tool then runs, and a question your rules cannot answer is guessed.

## Setup, step by step

Open a terminal: PowerShell on Windows, or Terminal on macOS and Linux. Run every command from the project folder, the one that holds `package.json`. Each step ends with a check, so you know it worked before you go on. Where a command differs between systems, both forms are shown; on Windows, Git Bash takes the macOS and Linux form.

### 1. Download and install

```
git clone https://github.com/Ashrafpathan2094/AUTO_JOB_APPLIER.git
cd AUTO_JOB_APPLIER
npm install
```

The tool drives the Google Chrome installed on your computer, so there is no browser to download. If Chrome is missing, install it from google.com/chrome, or run `npx playwright install chrome`.

Check: `npm run typecheck` prints its own command line and no errors.

### 2. Create your settings file, `.env`

Copy the example, then open `.env` in any text editor.

```
cp .env.example .env                  # macOS, Linux, or Git Bash
Copy-Item .env.example .env           # Windows PowerShell
```

Set these lines for your search. Leave the others as they are for now. All settings, further down, explains every line.

| Setting | What to put |
| --- | --- |
| `NAUKRI_KEYWORDS` | The job titles to search for, separated by commas, for example `react developer,frontend developer`. Required. |
| `NAUKRI_LOCATIONS` | Cities, and `remote`, separated by commas. |
| `NAUKRI_EXPERIENCE_YEARS` | Your years of experience, as a whole number. |
| `NAUKRI_JOB_AGE_DAYS` | Only jobs posted within this many days. |
| `NAUKRI_EXCLUDE_TITLE_KEYWORDS` | Skip jobs whose title has one of these words, for example `senior,lead,manager`. |
| `DRY_RUN` | Keep `true` until step 9. A dry run applies to nothing. |
| `HEADLESS` | Keep `false`. Naukri blocks a hidden browser. |

Check: the commands in the next steps refuse to start when a required line is missing or wrong, and name the line.

### 3. Create your profile file, `profile/profile.yaml`

```
cp profile/profile.example.yaml profile/profile.yaml                  # macOS, Linux, or Git Bash
Copy-Item profile/profile.example.yaml profile/profile.yaml           # Windows PowerShell
```

Open it and replace the example details with yours: your name, email, phone, and city; your total years of experience, current title and company, current and expected CTC in lakhs, and notice period in days; your skills; your education; and a short summary.

The `defaultAnswers` part holds your rules, the answers the tool gives without asking anyone. Each rule has a `match`, a pattern looked for in the question text where capitals do not matter, and an `answer`. Rules are tried in order, and the first match wins. The example has rules for notice period, CTC, relocation, and total experience; change their answers to yours. For a question with options, write the answer the way the option reads. The dashboard's Answers page later suggests more rules for the questions you are asked.

Check: a later command stops with `Invalid profile:` and the name of the field when something required is missing. The required fields are your name, email, phone, current location, and total years of experience. A field the example does not have (a misspelt name, say), and a `match` that is not a valid pattern, are refused the same way, and a missing file says `cannot read profile at` and which file to copy.

### 4. Create your resume file for the AI, `profile/resume.txt`

```
cp profile/resume.template.txt profile/resume.txt                     # macOS, Linux, or Git Bash
Copy-Item profile/resume.template.txt profile/resume.txt              # Windows PowerShell
```

Fill it by hand, or with any AI chat: the request to send is written at the top of the file. Then fill the Job preferences and Facts recruiters often ask about sections yourself, since a resume rarely says them. Your resume for the AI, further down, explains the file.

Check: once an AI key is set up in step 5, the first lines of every run include `the AI reads your resume text from ./profile/resume.txt`. While the file is still the empty template, they say the AI reads `./profile/profile.yaml` instead.

### 5. Add a free AI key

Create a key with one or more of these services, and paste it into `.env` on its line. Keep the model lines as `.env.example` has them unless the service's page lists other models for your account.

| Service | Where to get a key | Lines in `.env` |
| --- | --- | --- |
| Groq | Sign in at console.groq.com and create an API key. | `AI_GROQ_API_KEY` and `AI_GROQ_MODEL` |
| Gemini | Sign in at aistudio.google.com and create an API key. | `AI_GEMINI_API_KEY` and `AI_GEMINI_MODEL` |
| OpenRouter | Sign in at openrouter.ai and create a key. | `AI_OPENROUTER_API_KEY` and `AI_OPENROUTER_MODEL` |
| Cloudflare Workers AI | Sign up at dash.cloudflare.com, open Workers AI, and choose Use REST API. Create a Workers AI API token there, and copy the Account ID shown on the same page. | `AI_CLOUDFLARE_API_KEY` (the token), `AI_CLOUDFLARE_ACCOUNT_ID`, and `AI_CLOUDFLARE_MODEL` |
| NVIDIA NIM | Sign in at build.nvidia.com, verify your phone number when it asks, and generate an API key. | `AI_NVIDIA_API_KEY` and `AI_NVIDIA_MODEL` |

None of these five asks for a card. As of November 2026, Cerebras, Mistral, and Hugging Face need a card or bought credits before their keys answer, and GitHub Models was retired on 2026-07-30.

Then list the services you have keys for in `AI_PROVIDERS`, in the order to try them, for example `AI_PROVIDERS=groq,gemini`. When one reaches its free limit, the next one answers. Every service you list needs its key and model (Cloudflare also its account ID), or the tool stops with a configuration error. With no key at all, set `AI_PROVIDERS=none`. AI answers, further down, has more detail.

Never paste a key anywhere but `.env`: not into a chat, an issue, or a screenshot. `.env` is never committed.

Check: `npm run test-ai` prints the service that answered and a line such as `Parsed: option 2 = "30 days", confidence 0.99`.

### 6. Log in to Naukri once

```
npm run check-login
```

A browser window opens at Naukri. When you are not logged in, the terminal says `Log in to Naukri in the browser window.` and `Press Enter to continue...`. Log in in that window, including any one-time code or "prove you are not a robot" check, then press Enter in the terminal. If you log in to Naukri through Google, do it with `npm run browser` instead, because Google can refuse a sign-in in a window a program drives, as the one `check-login` opens is; close that window when you are logged in, then run `npm run check-login` to confirm.

Check: it prints `Logged in. The session is saved in the browser profile for future runs.`, and on later runs `Naukri session is valid.` The login is kept in `data/browser-profile/`, so you log in again only when Naukri ends the session.

`NAUKRI_EMAIL` and `NAUKRI_PASSWORD` in `.env` are optional. With them, the tool tries Naukri's login form once before it asks you. Logging in by hand keeps your password out of the file.

### 7. Optional: load what Naukri already knows

```
npm run sync
```

This fills the dashboard with the applications Naukri already lists for you, and with how often recruiters find your profile. A browser window opens for a few seconds and closes by itself.

### 8. Do a dry run

With `DRY_RUN=true` still in `.env`, run:

```
npm run apply
```

The tool searches, opens the matching jobs, and stops before it applies.

Check: the first lines say `DRY RUN`, jobs end with `would click Apply` and `(dry_run)`, and near the end a line reads like `Run 20261101-140156 (dry run): applied 0, skipped 12, failed 0`, followed by `Stopped:` and why when the run stopped before its search ran out (see Why a run stopped), and by `Records:` and where they are.

Then open the dashboard in a second terminal, and leave it running there:

```
npm run dashboard
```

Go to http://127.0.0.1:3000. The Runs page shows the dry run, and the Skipped page lists the jobs left for you, such as those that apply on the company's own site. Press Ctrl+C in that terminal to stop the dashboard.

### 9. Apply to one job for real

In `.env`, set `DRY_RUN=false`, `MAX_APPLICATIONS_PER_RUN=1`, `MAX_CONSECUTIVE_FAILURES=1`, and `OPEN_COMPANY_SITE_JOBS=none`. The third stops the run at the first failed job. The last keeps the run to that one application: once a live run's applications are done, it presses Naukri's own "Apply on company site" for the company-site jobs it met, and on Naukri each press is an application in Naukri's list that counts toward the day's 50. Then run `npm run apply`.

Check: near the end, `Run 20261101-141502: applied 1, skipped 3, failed 0`, then `Stopped: cap reached`, then `Records:` and where they are. The application shows in Naukri's list of your applications and on the dashboard's Applications page. A live run ends with a sync, so the browser window stays open a few seconds longer.

### 10. Run it for real

Raise `MAX_APPLICATIONS_PER_RUN`, for example to 20, and `MAX_CONSECUTIVE_FAILURES`, for example to 5.

Then choose what a live run does with the company-site jobs it meets. Once its applications are done, it presses the job site's own "Apply on company site" once for each such opening, on the sites `OPEN_COMPANY_SITE_JOBS` names (Naukri and Wellfound when the line is empty or left out; `none` for no site). On Naukri each press is an application in Naukri's list and one of the day's 50. On a site that `AI_MATCH_COMPANY_SITE_JOBS` names, the AI scores those jobs first, and only an opening scored at or above `AI_MATCH_MIN_SCORE` is pressed. Keep `OPEN_COMPANY_SITE_JOBS=none` from step 9 to press none, or name the sites. During a run and Company-site jobs, under AI match, say more.

From then on:

```
npm run apply          # searches, applies, then syncs with Naukri
npm run dashboard      # in a second terminal, to watch and review
```

After a run, look at the dashboard's Answers page for questions the tool had to guess, and add rules for them to `profile/profile.yaml`. The Skipped page lists the jobs you can apply to yourself.

Your profiles are refreshed for recruiters only when you run `npm run refresh`: nothing runs by itself unless you register it. If you want the refresh to run by itself each morning, `npm run refresh:schedule` registers a Windows task that runs it every 30 minutes from 09:00 to 12:00, and `npm run refresh:unschedule` removes that task. See Keeping your profiles fresh for recruiters.

## Applying on Indeed

Indeed works like Naukri, with its own saved login, its own settings (the `INDEED_*` lines), and its own limits. Its search and filters are its own: an `INDEED_*` line left empty stays empty and never takes the `NAUKRI_*` line of the same name, so set `INDEED_KEYWORDS` (required), `INDEED_LOCATIONS`, and Indeed's exclusions yourself. It applies only to "Easily apply" jobs, whose application form is on Indeed. It uses the resume on your Indeed profile and uploads nothing, so add a resume there first.

1. Log in once. Run `npm run browser:indeed`: Chrome opens on Indeed's own saved profile, with nothing driving it, so any sign-in works, Google included. Sign in, then close the window. `npm run check-login:indeed` then says `Indeed session is valid.` (Logging in through plain `npm run browser` saves the login in Naukri's profile instead, where Indeed's runs do not see it.)
2. Do a dry run. Indeed stays in dry run until `INDEED_DRY_RUN=false`, whatever `DRY_RUN` says. Run `npm run apply:indeed`. Unlike Naukri's dry run, Indeed's fills in each application form, step by step, and stops at the review step without submitting. The answers are recorded and shown on the Answers page, so later runs reuse the good ones. Check: jobs end with `(dry_run)`, and the log shows each step it read.
3. Apply to one job for real. In `.env`, set `INDEED_DRY_RUN=false` (and `DRY_RUN=false`, which also turns Indeed's dry run on when it is `true`) and `INDEED_MAX_APPLICATIONS_PER_RUN=1`, then run `npm run apply:indeed`. Check the application on Indeed's My jobs page and on the dashboard. Then raise the limit to 5, and later to 10.
4. Follow your applications. A live run ends with a sync of Indeed's My jobs page; `npm run sync:indeed`, or Sync, then Indeed, on the dashboard, does it at any time. The statuses show in the Site status column and move each application to its stage (see Stages).

What the tool does on each step of Indeed's form:

| Step | What happens |
| --- | --- |
| Contact information | What Indeed filled in is kept. A required empty field (name, email, phone, city) is filled from `profile/profile.yaml`, never from the AI, and so is a field Indeed refuses. |
| Resume | The resume chosen on your Indeed profile is kept. With none chosen, the job is skipped as "No resume on Indeed". |
| Relevant experience | What Indeed filled in is kept. A required empty field takes your current title and company from the resume text or the profile. |
| Questions from the employer | Answered like Naukri's: your rules, saved answers, the AI, then a guess, including the ones Indeed filled in from an earlier application or a draft, so what is sent follows your rules as they are now (a question the rules and saved answers have nothing for keeps Indeed's value). A question that asks only for your name, email, or phone is filled from the profile. A question marked optional is answered only from your rules and saved answers, and left empty otherwise. An answer Indeed refuses is answered once more, with a different answer than the refused one; a second refusal fails the job. A choice shown as a box that opens a list ("Select an option") is answered like any other choice: the tool opens the list and picks the option. |
| "It looks like you don't meet these employer requirements" | A live run presses Apply anyway, always (your choice). A dry run stops here. Apply anyway leads to "Help Indeed learn more about why you're applying", whose "Reason for applying" box is optional and for Indeed alone: like any optional question it is filled only from your rules and saved answers, and left empty otherwise, and the tool presses Continue applying. |
| Documents | An optional cover letter or file is left empty. A required one, a file or a cover letter written in a box, skips the job as "Needs a document". |
| Phone verification | The run pauses once and asks you to verify in the window, then press Enter. |
| Review | A dry run stops here, and its log line says what a live run would meet: Submit enabled, or Indeed's "I'm not a robot" box above it (looked at, never pressed). A live run presses Submit, and from then on presses nothing: it only watches for Indeed's confirmation. With none in 30 seconds, or if the page goes elsewhere, closes, or loses the login, the job is recorded as an unknown outcome: counted toward the limits and never tried again. Check it on Indeed's My jobs. If Indeed shows its "I'm not a robot" box above Submit, the run waits for you: the window comes to the front and the terminal beeps. Tick the box in the window, and solve the picture puzzle if one shows, then leave Submit to the tool: it presses Submit as soon as Indeed enables it. If you press Submit yourself, the application counts once Indeed shows its confirmation. The tool itself never touches the box. A reload or a step back while it waits changes nothing; it keeps waiting. With nobody ticking it within `INDEED_CAPTCHA_WAIT_SECONDS` (5 minutes by default), nothing is sent, the job goes on the Skipped page as "Asked "I'm not a robot"", and a later run tries it again; the next box in that run then stops the run, since nobody is at the window. Ctrl+C ends the wait at once. |
| Anything else | A copy of the step is saved to `data/indeed/captures/`. If the step has nothing required, the tool presses Continue; otherwise the job fails as `unknown_step` with the step's heading. |

If Indeed shows a check ("verify you are human"), the run pauses and asks you to pass it in the window, then press Enter. The tool never solves or ticks a check itself; a second check in the same run stops the run, so try again later. The "I'm not a robot" box on the review step is different: the run waits for you to tick it (see Review above). Boxes you tick never stop the run; only a box that comes back after one went unticked does.

The tool waits a few seconds before each button press in Indeed's form (`INDEED_STEP_DELAY_MIN_MS`, `INDEED_STEP_DELAY_MAX_MS`), so a form is not raced through.

Indeed jobs that apply on the company's own site are listed on the Skipped page (`INDEED_LIST_COMPANY_SITE_JOBS`) but not pressed on Indeed: Indeed is not in `OPEN_COMPANY_SITE_JOBS` unless you add it. Pressing Indeed's "Apply on company site" opens the company's page, but Indeed does not mark the job applied (seen 2026-11-08), so its later searches still show it, and Indeed may charge the employer for the press. With Indeed added, the tool presses only Indeed's "Apply on company site" (whose link goes through Indeed to the company's page) or an Apply now that links off Indeed, never Indeed's own application form. With `INDEED_LIST_COMPANY_SITE_JOBS=false`, only the Indeed jobs skipped on their own page as `external_apply` are pressed.

With `indeed` in `AI_MATCH_COMPANY_SITE_JOBS`, an Indeed run scores those jobs too (see Company-site jobs, under AI match), whether or not Indeed is in `OPEN_COMPANY_SITE_JOBS`. Once its applications are done, it opens on Indeed the page of each company-site job its search left out, one posting per opening and within `AI_MATCH_COMPANY_SITE_MAX_PER_RUN`, after Indeed's pause between jobs (`INDEED_MIN_DELAY_MS`, `INDEED_MAX_DELAY_MS`), reads the description, and presses nothing. An opening already scored from your current resume text is not opened again. The log shows `match 64 of 100 for <title> at <company> (groq), a company-site job: <one sentence>` for each job scored, then `company-site jobs on Indeed: scored 2, 0 could not be read or scored, 5 wait for a later run`. The search lists those jobs only with `INDEED_LIST_COMPANY_SITE_JOBS=true`, the default; with `false`, only the jobs skipped as `external_apply` on their own page are scored, there. If Indeed shows a sign-in page or a check while the pages are read, the scoring stops for that run with `Indeed: Indeed is showing a check, so no more company-site jobs are scored in this run` (or `Indeed asked for a sign-in`), and the scoring does not wait for you. That is true of the scoring only: a live run's sync right after it can still stop at a check and ask you to pass it in the window.

Indeed keeps a form you leave unfinished as a draft, so a job a dry run went through can open on its review step next time, with the dry run's answers. A live run then sends it as it stands. If you changed a rule or flagged an answer on the dashboard since, open that job on Indeed and check its answers first.

## Applying on Wellfound

Wellfound works like the other two sites, with its own saved login, its own settings (the `WELLFOUND_*` lines, which take nothing from the other sites' lines), and its own limits. It works the way you do on wellfound.com/jobs: it opens the jobs list, presses Learn more on a job, and applies in the popup that opens. The application has no screening steps: the popup has a box or two the startup asks you to fill in, such as "What interests you about working for this company?". The AI writes that text for each job, from your resume text and the job's description.

1. Log in once. Run `npm run browser:wellfound`: Chrome opens on Wellfound's own saved profile, with nothing driving it. Sign in, then close the window. `npm run check-login:wellfound` then says `Wellfound session is valid.`
2. Set your search on wellfound.com/jobs, in your own browser or in that window: the role, the place, skills, experience, remote, and the other filters there, until the list shows the jobs you want. Wellfound keeps the search with your account, and the tool's runs see the same list.
3. Do a dry run. Wellfound stays in dry run until `WELLFOUND_DRY_RUN=false`, whatever `DRY_RUN` says. Run `npm run apply:wellfound`. Each job's popup is filled in, the text read back, and the popup closed: nothing is sent. Check: jobs end with `(dry_run)`, and each job's text shows in its details on the dashboard, under Questions and answers, marked Note.
4. Apply to one job for real. In `.env`, set `WELLFOUND_DRY_RUN=false` (and `DRY_RUN=false`), `WELLFOUND_MAX_APPLICATIONS_PER_RUN=1`, and `OPEN_COMPANY_SITE_JOBS=none`, then run `npm run apply:wellfound`. The last keeps the run to that one application: a run that reaches its cap goes on to press "Apply on company site" for the company-site jobs it met. Check the application on Wellfound's applications page and on the dashboard. Then raise the limit, and choose the company-site presses as step 10 of Setup says.

How the search works: the tool opens wellfound.com/jobs, which shows the search you set there, sets the list's "Sort by" to `WELLFOUND_SORT` (Most recent unless you choose Recommended or Last Active), and takes the jobs in the list's order. Wellfound does not keep that choice (your own browser shows Recommended again next time), so the tool sets it each time the list loads. When it has been through the jobs on the page, it scrolls down for more, `WELLFOUND_MAX_PAGES` loads in all (about 14 startups each); a run that reaches its limit stops scrolling. Before any popup is opened, it leaves out the jobs you applied to (as Wellfound's list or its applications page says), jobs posted longer ago than `WELLFOUND_JOB_AGE_DAYS`, and internships and co-founder posts (`WELLFOUND_JOB_TYPES`). Remote jobs are applied to wherever they hire, in India or not; to keep only the remote jobs open to certain places, name them in `WELLFOUND_REMOTE_PLACES`, and a remote job closed to all of them is left out too. One line in the log counts the jobs read and those left out, by reason, however the run ends, the limit included. Then each job's popup shows what the list does not: a job asking more years than `WELLFOUND_MAX_YEARS_REQUIRED` (or your own years) is skipped as `too_senior`, one that applies on the company's own site as `external_apply`, one asking for Wellfound's own AI assessment as `ai_assessment`, one you applied to already as `already_applied`, and one whose posting has closed (the list can still show it) as `no_apply_button`.

What the tool does in the popup:

| Box or field | What happens |
| --- | --- |
| A question that asks for something about you, such as "What interests you about working for this company?" or "Tell us about a project" | The AI writes 70 to 150 words in your voice from your resume text and the job's description: two or three points where your resume meets the job, nothing the resume does not say, no salary, notice period, links, email, or phone, no greeting to someone unnamed, no sign-off. Characters no keyboard types (the long dash, curly quotes, a non-breaking hyphen) are replaced with the plain ones. Email addresses and phone numbers are taken out of the description and of the box's question before either goes to the AI. A text that breaks a rule (an empty one always does, however small the box) is asked for once more; with no good text, nothing is sent and the job is skipped as `no_note`, for a later run. When no AI provider can answer at all (`AI_PROVIDERS=none`, or every provider failing or cooling down), the job is skipped the same way and the run stops there, with one line in the log saying why, instead of opening every job. A text is never reused for another job. |
| A box asking for a short fact: a link, GitHub, portfolio, LinkedIn, salary, notice period, years, a number, a date, a city | Answered like any question: your rules in `profile/profile.yaml` first, then saved answers, the AI, then a guess. A rule for your GitHub or portfolio link is the surest way to fill those. |
| A choice or a short text field | Answered the same way. An optional one with no answer is left empty. |
| A name, email, or phone box | Filled from `profile/profile.yaml`, never by the AI or a guess, and not kept with the answers. With nothing there for a required one, the job fails as an unanswered question. |
| A required file | The job is skipped as "Needs a document". The tool uploads nothing. |
| An "I'm not a robot" box or another check | The job is left unsent and a later run tries it again; a second check in the same run stops the run. The tool never ticks or solves a check. |
| A form Wellfound has turned off: its boxes disabled, often beside a notice that links to "update your profile" | Looked for before any box is filled and before the AI is asked anything. Nothing is sent, and the job is skipped as `form_disabled`, for a later run. The log says so in one line, and, when the notice shows, that Wellfound asks you to complete your Wellfound profile. A second such job in a row stops the run, since the rest would very likely be turned off too. Complete your profile at wellfound.com/profile/edit, then run again. |
| Every box it typed in | Read back before anything is sent. A box that cut an answer short (its length limit) or holds something else fails the job as `unknown_step`, and nothing is sent. |
| Apply, at the foot of the form | A dry run closes the popup instead. A live run presses the form's own Apply, never the popup's other Apply buttons, and then only watches. Wellfound holds the application for five minutes, with an Undo button, before it sends it, and only then lists it on its applications page. The tool takes that hold as the sign the application is in, and never presses Undo (press it yourself within the five minutes to take an application back). Anything else in 30 seconds is an unknown outcome, counted toward the limits and never tried again. The popup is then closed and the run goes on down the list. |

The tool waits a few seconds before Learn more and before Apply (`WELLFOUND_STEP_DELAY_MIN_MS`, `WELLFOUND_STEP_DELAY_MAX_MS`). A job whose popup sends you to the company's own site is skipped as `external_apply` and, after the run's applications, opened once more and its link to that site pressed (`OPEN_COMPANY_SITE_JOBS`), but only a link to the very company-site address Wellfound gives for the job (its query string aside). With `wellfound` in `AI_MATCH_COMPANY_SITE_JOBS`, such a job is scored in its popup first, and only one scored at or above `AI_MATCH_MIN_SCORE` is pressed (see Company-site jobs, under AI match). No such job had shown in your saved search by 2026-11-08, so how Wellfound marks it afterwards is not seen yet. A live run ends with a sync of Wellfound's applications page; `npm run sync:wellfound`, or Sync, then Wellfound, on the dashboard, does it at any time. The statuses show in the Site status column and move each application to its stage (see Stages). Wellfound holds each application for five minutes before it sends it, so the applications page, and so a sync, lists an application only after that.

## Running every site at once

`npm run apply:all` starts each site's run at the same time, each in a console window of its own titled with the site's name (on Windows; elsewhere it prints the three commands to run in three terminals). Each window is a full run with its own settings, limits, and prompts: a login or a check on one site is dealt with in that window while the others go on, and closing a window, or Ctrl+C in it, stops that site only. The windows take the settings of the terminal you started from, so this makes all three dry:

```
DRY_RUN=true npm run apply:all                    # macOS, Linux, or Git Bash
$env:DRY_RUN='true'; npm run apply:all            # Windows PowerShell
```

A setting given this way takes the place of the same line in `.env` for that command. In PowerShell it stays for the rest of that terminal's session: close the terminal, or run `Remove-Item Env:DRY_RUN`, to drop it. Each window stays open when its run ends, so you can read its summary. A site that is already running refuses in its own window. Watch them all on the dashboard.

## Keeping your profiles fresh for recruiters

Recruiters search the job sites' own candidate lists, and the sites rank and filter people by how recently they updated their profile or were last active. Naukri's help says recruiters are more likely to view recently updated profiles. `npm run refresh` keeps all three of your profiles fresh:

| Site | What the refresh does |
| --- | --- |
| Naukri | Opens your profile, adds a full stop to the end of your resume headline, or takes away the one it added last time, and saves it, so Naukri records your profile as updated. Your headline reads the same either way. The refresh counts only when Naukri's own "profile last updated" time moves, and its line says so. The first refresh of each day also records how often your profile appeared in recruiters' searches, for the Visibility page. With `NAUKRI_REFRESH_HEADLINE=false` it only opens the profile. |
| Indeed | Opens Indeed while you are logged in, which Indeed counts as recent activity when it matches job seekers to employers, and reads your Sourcing status: "Employers can find you" means employers can find your resume and invite you to apply. Nothing on Indeed is changed. |
| Wellfound | Opens wellfound.com/jobs while you are logged in, which Wellfound records as your last activity, and reads your job-search status ("Open to offers" and "Ready to interview" show your profile to recruiters; "Closed" hides it) and how many profile steps Wellfound still asks for. Nothing on Wellfound is changed. |

A browser window opens for each site in turn and closes by itself when that site is done. A Naukri refresh that fails can take over a minute, as it gives each step its time (up to 30 seconds) before saying which one gave up. The refresh never waits for you: a site whose login has expired is left as it is, and its line names the command that puts it right (`npm run check-login`, `npm run check-login:indeed`, or `npm run check-login:wellfound`); a site that shows a check is left too, and its line says so (`check shown`). A site whose run is going, or whose browser is open in `npm run browser`, is left for the next refresh. Every refresh is kept in `data/profile-refresh.jsonl`, and the dashboard shows them on the Health and Visibility pages.

The terminal shows `Profile refresh` with the time and the sites, then one line per site: the site, what came of it, and in brackets what it saw, for example `Naukri: refreshed (on Naukri's new profile page; headline added full stop; profile last changed 2026-11-21 09:30:05; 41 search appearances shown)`. What came of it is one of `refreshed`, `visited` (Indeed and Wellfound, and Naukri with `NAUKRI_REFRESH_HEADLINE=false`), `unchanged`, `login needed`, `check shown`, `busy`, or `failed`; If something goes wrong says what to do for each. The command ends with exit code 1 when any site's line is other than `refreshed`, `visited`, or `busy`, so a scheduled task's last result shows that something needs you.

`npm run refresh:naukri`, `npm run refresh:indeed`, and `npm run refresh:wellfound` refresh one site. `REFRESH_SITES` names the sites `npm run refresh` covers. `DRY_RUN` does not apply here: the refresh applies to nothing, and on Naukri it saves only the headline's full stop.

Naukri has two layouts of its profile page, an older one and a redesigned one. The refresh works on both, and its line says which one it met (`on Naukri's old profile page` or `on Naukri's new profile page`), as does its record in `data/profile-refresh.jsonl`.

Each refresh brings its browser window to the front for a few seconds. If you type into it then, the refresh sees that the headline box holds something other than your headline and saves nothing, so a stray keystroke never reaches your profile: a space or a line break counts too. It types nothing when the page does not show your headline outside its box, as it has nothing to check the box against. After saving, it reads your headline back from the reloaded page; if Naukri shows a headline that is neither the one it saved nor the one before, the refresh fails and says so. A headline that ends in more than one full stop, or one already at Naukri's 250-character limit, is not changed: the refresh says so, and you can shorten it.

To refresh every morning without starting it yourself, run this once (Windows):

```
npm run refresh:schedule
```

It registers a task in Windows Task Scheduler, "Job Auto Applier profile refresh", that runs `npm run refresh` from this folder every 30 minutes from 09:00 to 12:00, every day (`REFRESH_SCHEDULE_EVERY_MINUTES`, `REFRESH_SCHEDULE_FROM`, `REFRESH_SCHEDULE_TO`; run the command again after changing them). It runs only while you are logged on to Windows, because the browser must be visible. A run missed while the computer was off or asleep starts as soon as it is on again. It runs on battery too, never two at once, and gives up on a run after 20 minutes. A console window and the browser windows show while it runs, and each run adds its lines to `data/refresh.log`. The schedule cannot cross midnight, and `REFRESH_SCHEDULE_EVERY_MINUTES` must fit between `REFRESH_SCHEDULE_FROM` and `REFRESH_SCHEDULE_TO`. `npm run refresh:unschedule` removes the task. On macOS or Linux, `npm run refresh:schedule` prints the cron lines to add instead.

With the default schedule, each morning saves your Naukri headline seven times. If Naukri ever warns you about it, raise `REFRESH_SCHEDULE_EVERY_MINUTES` and run `npm run refresh:schedule` again.

## Emailing the addresses on the Emails page

The Emails page writes to every address in play, whether or not its list shows it at the moment (see Removing addresses): the ones found in job descriptions, the ones `npm run posts` hands over from LinkedIn posts (see LinkedIn posts, below), and the ones you add by hand. The AI writes one email to each address found in a job description, about the job it was found in, from that job's description and your resume. Your own template writes the email to each address you add by hand, with no AI, and to the found ones when the AI cannot be used or no AI provider answers (see Your email template, below). The tool sends them from your Gmail with your resume PDF attached. Nothing is sent until you press Send all and confirm it.

Set it up once:

1. Turn on 2-Step Verification on your Google account, if it is not on yet. A work or school account, an account that uses only security keys, or one under Advanced Protection cannot make app passwords.
2. Make an app password at [myaccount.google.com/apppasswords](https://myaccount.google.com/apppasswords): name it, for example, Job Auto Applier. Google shows a 16-character code once; copy it.
3. In `.env`, set `GMAIL_ADDRESS` to your Gmail address and `GMAIL_APP_PASSWORD` to that code (the spaces in it do not matter). Keep the code to yourself: it lets anything that has it send mail as you, until you delete it on that same page.
4. Put your resume, as one PDF, in `profile/resume-pdf/` (make the folder; `EMAIL_RESUME_DIR` moves it). Recipients see its file name, so name it well, for example `Your_Name_Resume.pdf`. Only that one PDF may be in the folder (other kinds of file are ignored), it must be a real PDF, not only named `.pdf`, and it may be at most 20 MB.
5. Run `npm run dashboard` and open Emails. The panel at the top, Email these addresses, has one line for each thing it needs, marked ✓ when it is ready and ! when it is not, with what to do: Gmail (the address it sends from), Resume (the PDF it attaches), and Template (the file your template is in, and what it writes to). Two more lines count how many emails went out today against `EMAIL_MAX_PER_DAY`, and how many addresses have no email written yet. Under the lines, Your template says whether your template can be used, with **Edit template** to write it on the page (see Your email template).

Then, on the Emails page:

1. **Write emails** writes an email for each address in play that has none yet, whether or not the list below shows it (see Removing addresses): first the addresses you added by hand, from your template, then the ones found in job descriptions, by the AI. The AI gets the job's title, company, and description with every email address and phone number taken out, and your resume text without your name, your profile links, and your contact details (the signature adds those); the address it writes to never goes to the AI. Each email names the role, makes two or three points where your resume meets the job, says nothing your resume does not, mentions the attached resume, and asks for a conversation. One that breaks a rule is asked for once more; still wrong, that address waits for the next press. When the AI cannot be used (`AI_PROVIDERS=none`, for example) or no provider answers, your template writes the found addresses' emails too, with each job's company and title, and the message after Write emails says how many and why (see When the AI cannot write, under Your email template). While it works, the line under the buttons counts the emails written; when it ends, it says how many were written, how many from your template, and which addresses wait and why. Each email shows its address, where it stands (Ready, Left out, Sending, Sent, Refused for now, Address refused, or Unknown), its job, when it was written or sent, its subject, and its text (click the subject).
2. Untick an email to leave it out. Tick it again to put it back. While emails are being sent, press Stop first.
3. **Send me a test** sends the first email to your own Gmail, marked `[Test]` and with your resume attached, so you see what recipients get. It counts for no one. To test one email in particular, such as one written from your template, click its subject and press **Send me this one** under its text.
4. **Send all** sends every ticked email after you confirm it (the button counts them, for example Send all 12, and the question names the Gmail address they go from). Gmail's login is tried first, so a wrong app password changes nothing. While they go, the line under the buttons counts the emails sent and says when the next goes. One goes every 1 to 2 minutes (`EMAIL_MIN_DELAY_MS`, `EMAIL_MAX_DELAY_MS`), at most `EMAIL_MAX_PER_DAY` (20) a day, India time; the rest wait for the next day's press. **Stop** ends it after the email being sent. Each email ends with the tool's own signature: "Best regards," your name, your phone, and your Gmail address, from `profile/profile.yaml`.

Each address gets one email, ever. Left out: addresses found in job descriptions that say no one reads them or that are not for applications (no-reply, privacy, legal, abuse, security, unsubscribe, postmaster, mailer-daemon, support, billing), unless you add one by hand (see Adding addresses by hand); your own; and anything that is not one plain address (two run together, for example). An address found in several jobs is written to about the latest.

When Gmail does not take an email:

- It refuses the address for now (a full mailbox, say): the email shows as "Refused for now" and is tried again on the next Send all.
- It refuses the address for good (one that does not exist): the email shows as "Address refused" and is never tried again, unless you added the address by hand, no job description holds it (or it is a no-reply or support kind), and you delete it and add it again.
- It refuses the login, says the account's sending limit is reached, blocks the email itself (its words or the resume attached, not the address), or cannot be reached: sending stops at once and nothing changes for the emails, so the next Send all picks them up. Check the two `GMAIL_` lines, send the rest later, or read Gmail's reason in the dashboard's window.
- The connection to Gmail is lost while an email is being sent, or the dashboard stops then: that email shows as Unknown and is never sent again, since it may have gone out. It counts toward the day's limit, and sending stops.

Gmail blocks an account from sending for 1 to 24 hours once it sends more than 500 emails in a day, so keep the daily limit low; recipients who get many unasked emails can also mark them as spam. Each run keeps the whole description of every job whose description has an email address (`data/jd-texts.jsonl`), so the emails are written from all of it; for addresses found before, only the first 600 characters of the description were kept. Every email written and sent, and every address you remove, is recorded in `data/email-outbox.jsonl`. The two `GMAIL_` lines are read from `.env` each time they are needed, so adding or correcting one needs no restart; after changing an `EMAIL_` setting, restart the dashboard.

### Removing addresses

Write emails writes to every address in play that has no email yet, not only the ones the list shows. To leave some out, remove them first.

The list shows only the addresses first found in the date range you chose in the page header (the last 30 days, unless you choose another), on the site the site switch is on, that match the search. When that hides any address still in play, a line under the search box says so with numbers, for example "Showing 12 of the 40 addresses in play", and **Show all** beside it empties the search and sets the date range to All and the site switch to All. So choose All (or press Show all) before you cull: Write emails writes to every address in play, shown or not.

- **Remove**, in an address's Emailing column, takes it out of the emailing: no email is written for it and none is sent. It moves to the Removed view.
- **Remove all … shown**, beside the search box (it names how many), removes every address the list holds under the search, the site switch, and the date range, on every page of the list, not only the rows on screen. It takes the search as the box holds it when you press it, even straight after typing. It asks first, naming how many it removes and what narrows the list, for example `Remove the 13 addresses shown (search "acme", Naukri, the last 30 days)? Each can be put back.`, and leaves as they are the ones that cannot be removed (below). Search for a company or a job title first to remove just those.
- An address whose email is written and not sent can be removed too: its email is kept, leaves the panel, and is never sent while the address is removed. An address already emailed, or whose email may have gone out (Unknown), cannot be removed, and neither can one Gmail refused for good; none of them is ever emailed again, unless it is one you added by hand that Gmail refused, no job description holds it (or it is a no-reply or support kind), and you delete it and add it again (see Adding addresses by hand).
- **Put back**, in the Removed view, gives an address back. One with an email written shows it in the panel again as it was: Ready, ticked to go with the next Send all, or Left out if you had unticked it (one Gmail refused for now comes back Ready). So removing addresses and putting them back keeps your unticks. One removed before its email was written gets one at the next Write emails.
- The two buttons over the list, **In play** and **Removed**, show the addresses still in the emailing (the list opens on these) or the removed ones. The number on Removed counts the removed addresses the search, the site switch, and the date range keep. The panel's line of addresses with no email written says how many are removed, for example "3 addresses have no email written yet, 2 removed."
- While emails are being written or sent, Remove, Remove all shown, Put back, Delete, and the form's Add are greyed out, and their tooltip says "Press Stop first".

### Adding addresses by hand

**Add email**, beside the search box, opens a form under it:

- **Email addresses**: one or more, one to a line, or separated by commas, semicolons, or spaces. Paste as many as you like; the page sends them 100 at a time.
- **Company**, **Role**, and **Name of the person**: optional, and the same for every address typed with them. They fill `{company}`, `{role}`, and `{name}` in your template. A name goes with one address, so its box is disabled while more than one is typed.

**Add** adds them, and a message says how many were added and how many changed. An address that is refused stays in the box, with why under the form; with none refused, the form closes and empties. **Cancel** closes the form and empties it; Escape, or Add email again, closes it and keeps what you typed for when you open it next. These are refused:

- anything that is not one plain email address, including one longer than 254 characters;
- your own address, `GMAIL_ADDRESS`;
- an address already emailed, or whose email may have gone out;
- an address Gmail refused for good, unless you added it by hand, no job description holds it (or it is a no-reply or support kind), and you delete it and add it again (it is then written and sent again);
- an address already on the list from a job description, unless it is a no-reply or support kind (below).

An address that says no one reads it or that is not for applications (no-reply, privacy, legal, abuse, security, unsubscribe, postmaster, mailer-daemon, support, billing) is taken when you type it in, and your template writes its email like any other you add. The page never writes on its own to such an address found in a job description, so the form takes one the list holds too: adding it is how it gets an email.

Each address you add shows on the list with **Added by hand** in its Found in column, followed by the role, the company, and the name you typed. It belongs to no job, so it shows whichever site the site switch is on, and it counts as first found when you last added it. Remove and Put back work on it as on the others. If a job description later holds an address you added, it keeps your details and is still written from your template.

To change an address's company, role, or name, add it again with them. The new ones replace all three, so type again each one you want to keep; a box left empty clears that detail. That works while no email is written for the address and it is not removed, whether or not a job description holds it too. After that the form refuses it: for an address no job description holds, it says to delete the address and add it again; for one a job description holds too, it says the address can no longer be changed, since once deleted it stays on the list, found and removed, and cannot be added again (see Delete, next). A no-reply or support kind of address is the exception, since the page never writes to such a found address on its own: deleted, it stays on the list only as the found address it was before you added it, with nothing in its Emailing column, and you can add it by hand again. So for such an address the form says to delete it and add it again, as for one no job description holds.

**Delete**, on an address you added, takes it off the list for good, with any email written for it and not sent. It asks first. An address already emailed, or whose email may have gone out, has no Delete: it is kept, so it is never emailed twice. If a job description on any site holds the address too (a no-reply or support kind of address aside, below), deleting it never leaves it waiting for an email: it stays on the list as a found address, under that job's site, and goes to the Removed view, without the email written from your details, and it cannot be added again. The message after the delete says it stays. **Put back** then gives the removed address to the AI like any found address: the AI writes to it, about that job, at the next Write emails. One Gmail refused for good is not removed when you delete it: it stays on the list as a found address, still refused, with no Put back, and is never emailed. A no-reply or support kind of address is the exception, since the page never writes to such a found address on its own: deleted, it stays on the list only as the found address it was before you added it, with nothing in its Emailing column, and you can add it by hand again. Deleting it works as for an address no job description holds: its details, any email written for it and not sent, and Gmail's refusal of it go, and it does not go to the Removed view, so Put back never hands it to the AI. Delete's question says it stays listed as a found address the page never writes to, and the message after the delete says only that it is deleted. Before you delete it, while the site switch hides that job, the address's row says "Also in a job description on another site".

The addresses you add, like the found ones, stay on this computer: they are kept in `data/email-added.jsonl`, they never go to an AI, and the log only counts them.

### Your email template

The email to the addresses you add by hand is your own, written once, as your resume text is, on the Emails page or in a file. It also writes to the addresses found in job descriptions, and those a posts run handed over from LinkedIn posts, when the AI cannot (see When the AI cannot write, below).

1. On the Emails page, press **Edit template** and then **Start from the example** (see On the Emails page, below). Or copy `profile/email-template.example.txt` to `profile/email-template.txt` (`EMAIL_TEMPLATE_PATH` names another place) and write in it with any text editor: it is the same file.
2. Lines that start with `#` are notes and are never sent. The first line that is not a note is the subject, written `Subject: ...`; everything after it is the body.
3. Write your own words in place of every part in [square brackets]. No email is written while one is left, so the example is never sent as it is. Only a `[` with a `]` after it counts as such a part: a `[` with no `]` is not caught, and goes into the email as it is.
4. `{name}`, `{company}`, and `{role}` are filled from what you typed with each address. For an address found in a job description, `{company}` is the job's company and `{role}` its title, and `{name}` has no value. For an address from a LinkedIn post, `{company}` is the company the post names (nothing when it names none, never the author's name) and `{role}` the role the post gives, or the words `the role in your post` when it gives none. Words after a bar are used when a placeholder has no value: `{company|your company}`, or `{role|}` for nothing at all. Empty words after a bar write nothing in the placeholder's place, and the words around it stay, so `Hello {name|},` becomes `Hello ,` for an address with no name: write the line so it reads well either way. A placeholder with no bar and no value leaves that address's email unwritten: a detail an address you added was added without, a job with no company or no title, and, for every found address, `{name}`.
5. End the body with your last sentence. Every email ends with the tool's own "Best regards," your name, your phone, and your Gmail address, and has your resume PDF attached, so a sign-off line in the last four lines of the template ("Best regards,", "Thanks and regards,", "Thank you," and the like) is cut, with everything under it. Any line that is only such a phrase counts, so a closing `Thank you` or `Thanks again` of your own in the last four lines is cut too, with the lines under it.
6. Save the file as UTF-8 (the page always does). A file saved in another encoding is refused, and the panel says so, since its letters outside plain English (a curly quote, say) would come out wrong in the email.

**On the Emails page.** Under the panel's lines, **Your template** names the template's file (`EMAIL_TEMPLATE_PATH`) and says **Ready**, or what is wrong with it. With no file yet it says `No template yet: press Edit template, then Start from the example.`; otherwise it names the problem: a file not saved as UTF-8, no `Subject:` line first, an empty subject or body, a subject over 150 characters or a body over 5,000, a placeholder it does not know, a `{` or `}` outside a placeholder, or a part still in square brackets. The panel's Template line above it, marked ✓ when the template is ready and ! when it is not, reads `Template: <file> writes the emails to the addresses you add by hand, and to the addresses found in job descriptions when the AI cannot be used or no AI provider answers.`

- **Edit template** reads the file again and opens it in a box, so an edit you made in the file meanwhile is what you see. Under the box, a line counts the characters left of the 10,000 a template may have. With no file yet, the box is empty and **Start from the example** puts the example's text in it; nothing is saved until you press Save.
- **Save** writes the box to the file, and keeps the file it replaces beside it as `<file>.previous` (`profile/email-template.txt.previous`), unless that file held the same text, so the version before your last Save can be got back by hand. It is greyed out while the box holds the template as it is saved, so two Saves in a row never lose that older version. A text that cannot be used yet is saved all the same, since you may be part way through: the page says `Saved, but it cannot be used yet:` and the problem, or `Saved. Your template is ready.` The box stays open for more changes.
- Save sends, with the box, the text the box opened with or last saved (unless that was over 10,000 characters), so it never replaces unseen a file that changed since: one you edited by hand, or saved from another tab. Then nothing is saved, and the page says `Not saved. The template file changed since you opened it (edited by hand, or saved from another tab): press Edit template to load it again, or Save again to replace it.`, with two buttons. **Load it again** puts the file's text in the box, after asking, since your changes in the box are lost. **Save anyway** replaces the file with the box, the file it replaces kept as `.previous`; pressing Save again does the same.
- **Cancel**, Escape, or Edit template again puts the saved text back and closes the box. With changes not saved, it asks first, and so does closing or reloading the tab, in any browser (the browser asks that in its own words). Going to another page of the dashboard asks only in a browser with the Navigation API (Chrome and Edge have it), and even there a Back press made before anything on the page was clicked goes ahead without asking.
- Saving is allowed while emails are being written or sent, and changes no email: Write emails reads the template once, when you press it.
- The text goes to the dashboard's own server, which writes it to that one file and nowhere else; the log says only whether it was saved and whether it is ready.

While the template cannot be used, the addresses you added wait, and so do the found ones the AI cannot write to; Write emails says why.

Write emails asks no AI for these emails: it fills in the template before the AI writes to the found addresses, and does so even when no AI provider is set or answering. It reads the template each time you press it. An address you added whose email would lack a detail the template asks for (a placeholder with no bar), or come out with an empty subject or body, or a subject over 150 characters or a body over 5,000, gets no email: its row shows **Needs a detail**, and Write emails names the placeholders missing, or says what would be wrong with the email. Add the address again with the detail, or give the placeholder words after a bar.

**When the AI cannot write.** Write emails asks the AI for the addresses found in job descriptions. When the AI cannot be used (`AI_PROVIDERS=none`, a provider listed without its key or model, or neither your resume text nor your profile can be read), or no AI provider answers, your template writes the found addresses it has not written yet, with the job's company as `{company}` and its title as `{role}`; `{name}` has no value for them, so the words after its bar are used, or that address waits. The message after Write emails says how many and why, and what you can do about them, for example `your template wrote 3 for addresses found in job descriptions, since the AI cannot be used (AI_PROVIDERS is none: set an AI provider in .env); they stay as written: untick any you would rather not send, or press Forget this email on one to have the AI write it next time`; when no provider answered, it reads `... since no AI provider answered (...)` and the same after it. A found address whose email from the template would lack a detail, or come out too long or empty, waits, and the message names the placeholders missing or the problem: give the placeholder words after a bar, or press Write emails again once the AI can write it. When the template cannot be used either, the found addresses wait, and the message gives both reasons. Any other problem in `.env`, one that keeps your settings from loading at all, leaves the found addresses waiting, with no email from the template, and the message says `the settings in .env could not be loaded, so no email can be written for the addresses found in job descriptions (...)` with the problems. When the AI cannot be used and the template wrote none of them, it reads `the AI cannot be used, so no email can be written for the addresses found in job descriptions (...)`. An address whose email from the AI broke a rule twice is not written from the template: it waits for the next press.

**Forget this email.** An email your template wrote for a found address stays as it is: the AI does not write over it on its own, even once it can, so a provider out for a minute would otherwise make it for good. To have the AI write one instead, click its subject in the panel and press **Forget this email**, under its text beside Send me this one. Its email is cleared, a message says `Forgotten: the AI writes it next time you press Write emails.`, and the address waits again: the next Write emails gives it to the AI, or to your template again while the AI still cannot write. The button is on an email your template wrote for an address found in a job description while it is not sent (Ready, Left out, or Refused for now). An email to an address you added has none (delete the address and add it again instead), and neither has one the AI wrote or one emailed. While emails are being written or sent it is greyed out until they end, or you press Stop.

The emails written show in the panel marked **From your template**, and can be read, unticked, tested with Send me this one, removed, and sent like the AI's; one written for a found address shows its job. They go as you wrote them, without the checks the AI's emails get (their length, no links, no email addresses or phone numbers). Changing the template does not change emails already written, and an email the template wrote for a found address stays too, until you press Forget this email on it (above). To have an email to an address you added written again, delete the address and add it again. An address a job description holds too cannot be: once deleted it stays listed as a found address, removed, and Put back gives it to the AI, which writes its email. A no-reply or support kind of address is the exception, since the page never writes to such a found address on its own: deleted, it stays on the list only as the found address it was before you added it, with nothing in its Emailing column, and you can add it by hand again (see Delete, under Adding addresses by hand).

## LinkedIn posts

Many openings never reach a job site: a recruiter or a founder posts them on LinkedIn with "send your resume to ...". `npm run posts` reads the newest LinkedIn posts for the search lines you set, has the AI judge each post against your resume text, keeps every post it read for the dashboard's Posts page, and hands the address of each opening that fits and names one to the Emails page, which writes to it and sends to it as it does for the addresses found in job descriptions. Nothing is sent unless you press Send all there, or turn on sending from the run itself (see Sending from the run).

LinkedIn is a source of posts here, not a site the tool applies on. The tool never applies to anything on LinkedIn, and LinkedIn is not one of the sites of the site switch, `apply`, `sync`, or `apply:all`; only `check-login` and `browser` take `--portal linkedin`. Nothing runs it by itself: you run it. With `LINKEDIN_POST_SEARCHES` left out, every other command and every page of the dashboard works as before, and the Posts page is in the sidebar all the same, saying what to set.

### The risk to your LinkedIn account

Read this before the first run. LinkedIn can restrict an account that it takes to be driven by a program, and nothing in the tool can make that risk nothing. A restricted account is yours to lose. The tool reads, and presses only what a comment needs (see the second item), and does only these things:

- A run reads. It opens your feed once, to see that you are logged in; opens the posts search page of each search line; and scrolls its results so that LinkedIn loads more posts. It presses nothing to read: each post's whole text is already in the page, so no "...more" and no show-more-results button is pressed. Nothing else is clicked, typed, or sent: no like, follow, connect, message, or form, and no profile or post is opened.
- A run presses three controls, and nothing else, to write a comment: the post's Comment button, the comment box it opens, and the button that sends the comment. It does so only on a post that asks people to comment and has an opening that fits (see What a run does), only with `LINKEDIN_POST_COMMENTS=true` (it is `false` unless you set it), never in a dry run, and never twice on one post or on one text. It writes only the words the post asks for, such as `Interested`, and at most `LINKEDIN_COMMENT_MAX_PER_RUN` (5) comments in a run and `LINKEDIN_COMMENT_MAX_PER_DAY` (10) in a day. LinkedIn publishes no limit on comments, so these two limits are the tool's own and are set low; the figures found in vendors' guides, 20 to 100 comments a day, are unverified: they come from blog.commentify.co (LinkedIn comment limit), yalc.ai (LinkedIn automation limits and rules), depost.ai (LinkedIn comment limit), and getwellmet.com (LinkedIn comment limits), read on 2026-12-05, none of them LinkedIn's own, and they disagree with one another. A comment is a write, which a read is not, so it adds to the risk above: leave `LINKEDIN_POST_COMMENTS` off if you do not want that.
- It waits a random time between two posts it reads, from `LINKEDIN_MIN_DELAY_MS` to `LINKEDIN_MAX_DELAY_MS` (4 to 9 seconds), and a short pause of 0.8 to 3 seconds before each scroll (see Random pauses, under The browser window). There is no pause before a post that has no text to read.
- It reads at most `LINKEDIN_POST_MAX_PER_SEARCH` new posts (20) for each search line and `LINKEDIN_POST_MAX_PER_RUN` (40) in a run, and opens one search page for each line. A post the tool has already judged from your current resume text is passed over and does not count toward those limits.
- It runs one at a time, in the browser window described in The browser window. It stops at the first login page or check, at its start or in the middle, never asks you for a login in the terminal, and retries nothing. It never solves or ticks a check.

What is left to you:

- Run `npm run posts` a few times a day at most.
- Never run it while you browse LinkedIn in the tool's own window (`npm run browser:linkedin`). The runs and that window share one saved browser, so keep LinkedIn out of that window while a run, `npm run check-login:linkedin`, or `npm run spike:linkedin` is going, and the other way round.
- Start with small limits, as Setting it up says, and look at what a run did before you raise them.

### Setting it up

1. Log in once. Run `npm run check-login:linkedin`. Chrome opens on LinkedIn's own saved profile (`data/linkedin/browser-profile/`) at your LinkedIn feed. When you are not logged in, the terminal says `No LinkedIn session yet.`, then `Log in to LinkedIn in the browser window.` and `Press Enter to continue...` (`LinkedIn is showing a check. Pass it in the browser window.` when LinkedIn shows a check). Log in in that window, with any code or check LinkedIn asks for, then press Enter. After three tries with no login, the command ends with `LinkedIn login was not completed`. Check: it prints `Logged in. The session is saved in the browser profile for future runs.`, and on later runs `LinkedIn session is valid.` If LinkedIn refuses a sign-in in that window, run `npm run browser:linkedin` instead: Chrome opens on the same saved profile with nothing driving it, so sign in there, close the window, and run `npm run check-login:linkedin` to confirm. A posts run never asks for a login: when it finds none, or finds a check, it prints one line naming `npm run check-login:linkedin` and ends with exit 1.
2. Set your searches. In `.env`, give `LINKEDIN_POST_SEARCHES` one or more search lines, separated by semicolons, since a line may hold commas: `LINKEDIN_POST_SEARCHES=hiring react developer; hiring node.js developer; frontend developer email your resume`. Each line is the keywords of LinkedIn's post search. `LINKEDIN_POST_DATE` (`past-24h`, `past-week`, or `past-month`) is the date filter of every search. Set `LINKEDIN_POST_LOCATIONS` to the places you can work, if they are not the places of `NAUKRI_LOCATIONS` (see Which openings fit). Fill `profile/resume.txt` (see Your resume for the AI) and set an AI provider: with `AI_PROVIDERS=none`, posts are kept but not scored.
3. Do a dry run with small limits:

   ```
   DRY_RUN=true LINKEDIN_POST_MAX_PER_SEARCH=5 LINKEDIN_POST_MAX_PER_RUN=5 npm run posts                      # macOS, Linux, or Git Bash
   $env:DRY_RUN='true'; $env:LINKEDIN_POST_MAX_PER_RUN='5'; $env:LINKEDIN_POST_MAX_PER_SEARCH='5'; npm run posts   # Windows PowerShell
   ```

   A dry run reads and scores the posts and keeps them, and hands nothing to the Emails page and sends nothing. Check: near the end a line reads like `Run 20261128-091502 (dry run): 5 posts read, 5 new, 2 job posts, 1 fit`, followed by `Records:` and where they are. In PowerShell the settings stay for the rest of that terminal's session (see Running every site at once).
4. Open the dashboard's Posts page (`npm run dashboard`). It lists the five posts with their verdicts and scores. Open a few and see whether the AI read them as you would: whether each is a job post, which address and place it took, and why an opening does or does not fit.
5. Do a live run: the same command without `DRY_RUN=true` (and with `DRY_RUN=false` when `.env` says `true`), and with the limits you want. It reads the posts of the dry run again, reuses their verdicts without asking the AI, and hands the addresses of the openings that fit and name one to the Emails page.
6. On the Emails page, press Write emails and then Send all, as Emailing the addresses on the Emails page says. The address of a post shows there with a LinkedIn label and `post by` the author's name.

### What a run does

1. It refuses to start with no search lines (`LINKEDIN_POST_SEARCHES: list at least one search line ...`), or while another posts run is going. It opens Chrome on LinkedIn's saved profile and opens your feed to check the login. With no login it prints `You are not logged in to LinkedIn: log in with npm run check-login:linkedin, then run this again.`, and with a check showing, `LinkedIn showed a check: pass it with npm run check-login:linkedin, then run this again.`; either way it writes a start line and a finish line (the login `needed` or `check`) to `data/linkedin-post-runs.jsonl`, reads nothing, and ends with exit 1. It never asks for a login in the terminal or the window, and never goes on after a check.
2. For each search line, in order, it opens LinkedIn's posts search for those keywords, newest first, within `LINKEDIN_POST_DATE`. It waits up to 15 seconds for the first post; a page with none ends that search with no posts.
3. It reads the posts in the page's order. LinkedIn's page gives no id or link for a post, so a post is known by its author and its text: its id is a short code worked out from the address of the author's page and the text, so the same post reads the same id on every run, and a post its author edits reads as a new post. A post it has handled before is passed over at once: one scored from your current resume text, whatever the verdict, unless a dry run made that reading. A post with no readable text is skipped at once, with no pause. Otherwise, after the pause (none before the first post of a search line), it takes the author's name, headline, and profile address (without its query), the age LinkedIn shows (such as `2h`), and the post's whole text, which the page holds even where it shows only three lines, cut at 6,000 characters. Nothing is pressed. As LinkedIn gives no link to the post, the address kept for it is a LinkedIn search for the post's first eight words, with any address, link, phone number, or word that looks like a web address left out. A post is found in the page as a list item holding one text box, whichever of LinkedIn's page layouts is served, and the "... more" label is cut off the end of its text. From the age and the time of reading it works out roughly when the post was made, which the Posts page shows. When the page has no post left to read, the run scrolls the results down (they scroll in a pane of their own, not in the window) so that LinkedIn loads more. The count of scrolls starts again only when a post was read. It ends the search at the limit, when six scrolls in a row bring no post it can read, or when three posts in a row cannot be read, with a warning that LinkedIn's page may have changed and naming `npm run spike:linkedin` (a search that found posts but read none is also warned about). It stops the whole run, as for a page off LinkedIn, when the page is no longer the posts search (LinkedIn's feed, or a post's own page).
4. On this computer, before anything goes to an AI service, it takes the post's email addresses and links out of the text and numbers them in the order found. The AI gets a copy of the post in which each address is `[email 1]`, `[email 2]`, and so on, each link is `[link 1]`, `[link 2]`, and each phone number is `[phone]`, with your resume text. An address written to dodge scrapers, with a bracketed `[at]`, `(at)`, `{at}`, `[dot]`, `(dot)`, or `{dot}` (in any case, with or without spaces), is read as the address it stands for, so it is numbered, hidden from the AI, and can be handed over; the plain words " at " and " dot " in a sentence are left as they are. The name LinkedIn shows above the post is masked as well: when the author's link is a person's profile, their full name and each part of it of three letters or more, as whole words, are `[author]` in the AI's copy and in the text kept for the email writer (a post word that equals a part of the name is masked too); a company page's name is left, since it is the company. The AI never gets the author's headline, the post's id or link, an address, or a link. LinkedIn's own links (`lnkd.in` and `linkedin.com`) count as links, since they often lead to the application form.
5. The AI is asked once for each new post. Its answer says whether the post is a job post, and for each opening the post lists (up to 10; a recruiter's post may list several): the role, the company (only when the post names it; a company equal to the author's name, ignoring case and punctuation, is dropped when the author is a person (a profile link, or no link), since a person is never a company; a post by a company page keeps its own name as the company), the place and the work mode (remote, hybrid, on-site, or not said), any limit on who may apply that you do not meet by your resume (see Which openings fit), which address and which link the opening says to apply through, how it asks for applications (by email, by a link, in a comment, by a message), the score, 0 to 100, of your resume against it, one sentence about it, and up to five points your resume meets and five it misses. An answer that cannot be read is asked for once more from the same service; a second failure keeps the post unscored, with the reason `the AI reply could not be read (<service>)`, and a later run reads it again. The scores come from the same free AI quota as every other AI request, so `LINKEDIN_POST_MAX_PER_RUN` bounds them (two requests for a post at worst).
6. A repost, the same text as a post already scored from your current resume text (capitals and spacing aside), costs no request: the stored reading is used again, with its service and model, and the rule of Which openings fit is applied again with today's settings. So is a post that a dry run read before, and a repost of a short post is itself kept as short, with no request. A post with fewer than `LINKEDIN_POST_MIN_WORDS` words and no email address is kept without a request, as unscored with the reason `fewer than N words` (N being that setting); it counts as handled while its text is still that short and holds no address, so later runs pass it over, and it is counted apart from the posts the AI could not score. A post that holds an email address is read whatever its length: a short "hiring, send your CV to ..." is the very post this is for.
7. Only an opening that fits and names an address hands that address to the Emails page (a fitting opening with no address stays on the Posts page): the address is recorded as one found in a job, with the role the AI named (or `the role in your post`) and the company the post names (never the author's name, and none when the post names none), the post's links go to the Links page, and the post's text, with its addresses and links replaced by numbered placeholders, is kept for the email to be written from. An address already on the Emails page (emailed, removed, or with an email written), or already handed over by an earlier post of the run, is not handed over again. An address of a no-reply or support kind is handed over like any other, and the Emails page leaves it out as it does any found address (see Emailing the addresses on the Emails page). Every address a post holds beyond those stays on the Posts page: copy it, or add it by hand on the Emails page.
8. The post is written to `data/linkedin-posts.jsonl`, whatever the verdict, with its text, author, addresses, links, and verdict.
9. A post may then be commented on. A post asks for a comment when an opening that fits says to apply in a comment and the post's own text mentions commenting and holds the words to write: the AI names the words (such as `Interested`), they are kept only when the post holds them (letters and digits compared, case and punctuation aside), and when the AI names none, a post that also mentions interest is read as asking for `Interested`. Each such post is counted as asking for a comment, whether or not the run comments on it. Only a live run with `LINKEDIN_POST_COMMENTS=true` comments, and a dry run comments on nothing: it logs `dry run: a live run would comment "Interested" on a post` for each such post. One attempt is made per post, ever: a post with a line in `data/linkedin-comments.jsonl`, by its id or by its text (a repost under another id), whatever the result, is never commented on again, so a comment that failed (`not_found`, `no_box`, or `failed`) is not tried again, and the Posts page shows why. The run stops at `LINKEDIN_COMMENT_MAX_PER_RUN` comments (5) and at `LINKEDIN_COMMENT_MAX_PER_DAY` (10) comments in a day of India time, counting the comments of earlier runs; each limit is said once in the log, and the posts asking for a comment after it wait for a later run: a post held back by a limit, or by a stop, has no line in the comments file, so the next live run reads it again (one page read, with no AI request, since its stored verdict is reused) and comments on it then. Before each comment it waits the pause between posts (`LINKEDIN_MIN_DELAY_MS` to `LINKEDIN_MAX_DELAY_MS`), and before each of the three presses the LinkedIn step pace (`LINKEDIN_STEP_DELAY_MIN_MS` to `LINKEDIN_STEP_DELAY_MAX_MS`); the words are typed at a human speed (see Random pauses, under The browser window). What came of it is one line in `data/linkedin-comments.jsonl`: `commented` (the comment shows under the post), `unverified` (the box emptied after the send but the comment was not seen under the post; it counts as made), `not_found` (the post was no longer on the page), `no_box` (no comment box or no send button showed; the box is emptied), or `failed` (the box still held the words after the send). Only `commented` and `unverified` count toward the two limits. A stop with Ctrl+C before the send records nothing. A login page, a check, or a page off the search ends the run, as it does while reading.
10. After the last search, with sending on, the run writes and sends its emails (see Sending from the run). When the AI stops answering during a run, the run finishes the posts of the search line it is in and reads no other search line. Then it ends with its summary lines, and a start line and a finish line go to `data/linkedin-post-runs.jsonl` for the Health page.

A post's text, its author's name, its addresses, and its links stay on this computer: in `data/`, and on the dashboard, which masks addresses and phone numbers in the text it shows. The log only counts them.

### Which openings fit

An opening is judged on its own, and fits when all three of these hold. The Posts page says which one failed, taking them in this order:

1. **No limit you do not meet.** The AI is told to give a limit only when it is a limit on who may apply that your resume shows you do not meet: a citizenship, a work permit or visa, a country or region you must live in, or a remote opening open only to a country or region you are not in (`Remote (US)`, `remote within the EU`), in the post's own words. A notice period, a joining date, years of experience, and skills are never a limit: they go in the points your resume misses, and the score. It leaves the limit out when the post states none or you meet it (a `Remote (India)` opening, for a resume in India). An opening with a limit never fits, whatever its score, remote or not. A limit the AI writes as `none`, `n/a`, `na`, `no limit`, `not specified`, `not mentioned`, or `null` counts as no limit. This rests on the AI's reading of where you live, which comes from your resume text.
2. **A place that fits** (`LINKEDIN_POST_LOCATIONS`). A remote opening is not held to your places: the AI states a remote opening open only to another country as its limit (see 1), and without one it fits wherever it is. An opening of unknown work mode whose place is only remote words (`Remote`, `Anywhere`, `WFH`, `work from home`) is a remote opening. An on-site or hybrid opening that names no place can fit. An on-site or hybrid opening, or one whose work mode is not said but that names a place, fits only when one of your places matches it. A place is matched by its words, in any case: the opening's place is split into words, and your place fits when all of its words are among them. So `new delhi` fits "New Delhi, India" but not "Delhi", and `delhi` fits both. The tool does not know that two names are one city: list `bengaluru` and `bangalore` both. `LINKEDIN_POST_LOCATIONS` is a list separated by commas; empty, it takes the places of `NAUKRI_LOCATIONS`, and `any` turns the rule off (so does an empty line when `NAUKRI_LOCATIONS` names no place); `any` listed together with places is refused as a problem with the setting, since it would read as a place.
3. **A score at or above `LINKEDIN_POST_MIN_SCORE`**, which is `AI_MATCH_MIN_SCORE` (60) when empty.

An address is not a condition of fitting. An opening that fits and names an address the post holds has that address handed to the Emails page. An opening that fits and names only a link, a comment, or a message is kept on the Posts page as fitting, with the fact that the post gives no address, so nothing is emailed: apply by its link, a comment, or a message yourself. Nothing is pressed or written on LinkedIn.

A post counts as fitting when any of its openings fits. A run counts `fit` for those posts, and `with an address` for the posts with a fitting opening that names an address the post holds, so `with an address` can be smaller than `fit`.

With `DRY_RUN=true` a run reads, scores, and keeps posts as a live run does and hands nothing to the Emails page. A post a dry run kept is marked Dry run on the Posts page. The next live run reads those posts again (so they count as new), reuses their verdicts with no AI request, and hands over their addresses.

### What a run prints, and how it stops

A run's lines, with the counts and no address, name, or text of a post:

```
the AI reads your resume text from ./profile/resume.txt
commented "Interested" on a post (1 of 5 this run, 1 of 10 today)
"hiring react developer": 18 posts, 12 new, 7 job posts, 3 fit, 2 with an address
posts run 20261128-091502: 18 read, 12 new, 7 job posts, 3 fit, 2 with an address, 2 addresses queued, 0 emails sent, 1 too short, 0 not scored
```

The first line says which file the AI reads; with `AI_PROVIDERS=none` it says `posts are not scored: AI_PROVIDERS lists no provider`. Each search line then has its own line: the posts it went through, including those passed over, how many were new, how many of the new ones the AI called job posts, how many fit, and how many of those fit and name an address. The run ends with `Run <id>: ... posts read, ... new, ... job posts, ... fit` (`(dry run)` after the id for a dry run), a second line with the posts with a fitting opening that names an address, the addresses handed to the Emails page, the posts too short to score, the posts the AI could not score, the posts that asked for a comment and the comments made (`..., 1 asked for a comment, 1 commented`), `... emails sent` with sending on in a live run, `Stopped:` and why when the run stopped early, and `Records:` and where the file is. A comment shows as a line of its own while its search line is read, before that search line's counts: `commented "Interested" on a post (1 of 5 this run, 1 of 10 today)`, or `could not comment on a post (no_box: no comment box opened)` with the outcome and its reason. A run says once that the run's limit (`the run's comment limit (5) is reached: ...`) or the day's limit (`the day's comment limit (10) is reached: ...`) is reached, and in a dry run says `dry run: a live run would comment "Interested" on a post` for each post that asks. The words written may be in the log; an author's name or a post's text never is. A post is not scored when it is too short (`fewer than N words`, counted as too short), or when the AI could not be used or answered (counted as not scored); the reason shows on the Posts page.

The command ends with exit code 0, or 1 when it stopped for a reason that needs you:

| What you see | What it means |
| --- | --- |
| `LINKEDIN_POST_SEARCHES: list at least one search line, separated by semicolons, to run npm run posts (see .env.example)` | No search line is set. Exit 1. |
| `A LinkedIn posts run is already going (run ..., last seen 12 s ago).` | Another posts run is going; it keeps `data/run-state-linkedin-posts.json` fresh every 30 seconds, and a file left by a run that ended badly counts as gone 90 seconds after it was last written. Exit 1. |
| `You are not logged in to LinkedIn: log in with npm run check-login:linkedin, then run this again.` | The saved browser has no LinkedIn login. The run reads nothing, and writes a start and a finish line (login `needed`). Run `npm run check-login:linkedin`. Exit 1. |
| `LinkedIn showed a check: pass it with npm run check-login:linkedin, then run this again.` | LinkedIn showed a check (a verification or a security check) when the run opened your feed. The tool never passes one, and does not go on. Run `npm run check-login:linkedin`, pass the check in its window, then run this again, later. The finish line says login `check`. Exit 1. |
| `LinkedIn could not be opened: ...` | The first page did not open (a timeout, a network drop). Exit 1. |
| `Stopped: LinkedIn asked for a login`, then `Log in again with npm run check-login:linkedin, then run this again.` | LinkedIn showed its login page in the middle of the run. The run does not ask you in the window, and retries nothing. The posts of the earlier search lines are kept; the search line it was in is not. Exit 1. |
| `Stopped: LinkedIn showed a check`, then `LinkedIn showed a check: open it with npm run check-login:linkedin, pass it, then run this again.` | LinkedIn showed a check (a verification or a security check) in the middle of the run. The tool never passes one. Run `npm run check-login:linkedin`, pass the check in its window, then run this again. Exit 1. |
| `Stopped: LinkedIn sent the browser away from the posts search` | A page led away from the posts search: another site, LinkedIn's feed, or a post's own page. The run ended. Exit 1. |
| `... posts in a row could not be read, so this search ended: LinkedIn's page may have changed; run npm run spike:linkedin`, or `... posts were found but none could be read ...` | The reader found posts it could take no text from (three in a row ends the search), so LinkedIn's page probably changed. The counts are all the log gives. See If something goes wrong, on the selectors. |
| `Stopped: no AI provider could score posts (...)` | Every service in `AI_PROVIDERS` is resting, refused its key, or failed; the brackets say which. When one will be back within 90 seconds the run waits for it, and otherwise finishes the posts of the search line it is in, keeping them unscored with that reason for a later run to read again, and reads no other search line. A run that stops this way sends no emails, even with sending on: its addresses wait on the Emails page. Exit 0. Look at the Health page, or run `npm run test-ai`. |
| `Stopped: you pressed Ctrl+C`, after `interrupt received, finishing the current post before stopping` | You pressed Ctrl+C while the run was reading or judging posts. The post in hand is finished and kept, and the run stops; posts it had read but not judged are left for a later run. A stopped run sends no emails: its addresses wait on the Emails page. Ctrl+C while the run is sending ends the sending after the email in hand, and the emails sent are counted. Exit 0. |
| `The posts run stopped: ...` | A page could not be reached in the middle of the run (a timeout, a network drop), or the run failed on something else. The posts kept before it stay, and the run still writes its finish line, with `the run failed: ...` and the counts so far, which the Health page shows. Exit 1. |

### Sending from the run

By default the addresses a run hands over wait on the Emails page for your Write emails and Send all, which is the safer way to start. To have the run itself write and send the emails for them, set one line in `.env`:

```
LINKEDIN_POST_SEND_EMAILS=true
```

Then a live run that handed over at least one address, and was not stopped, writes and sends their emails after its last search, in the way the Emails page does and over the same settings: the AI writes each email from the post's text (the placeholder copy, with the role and company the post names; when it names no company, the email names none), or your template does when the AI cannot be used or no provider answers, from your Gmail, with your resume PDF attached, with the pauses `EMAIL_MIN_DELAY_MS` and `EMAIL_MAX_DELAY_MS`, and with `EMAIL_MAX_PER_DAY` counted together with what the Emails page sent that day. Each address still gets one email, ever. The run writes to and sends to only the addresses it handed over in that run, never to another address waiting on the Emails page. The terminal ends with `... emails sent`.

When the run cannot go on, it says so in one warning and the addresses stay on the Emails page. The warning reads `the run's emails were not sent: ...; the addresses are on the Emails page` for a missing Gmail setting or resume PDF (checked before any email is written) or when none of the run's addresses has an email written, `the run's emails were not written: ...` for a lock held too long or a writing that could not start, and `the run's emails could not be sent (...)` for an unexpected failure. A dry run and a stopped run send nothing.

An address you remove, or tick out, on the Emails page while the run is writing is left alone: the run reads each address's entry again just before it writes the draft, and skips an address that has one, so a removal is never written over and its email never sent.

The Emails page and the run could otherwise write the outbox at the same moment, so whoever is writing or sending holds a lock, the file `data/email-outbox.lock`: the dashboard's Write emails and Send all, or the run's sending. Pressing Write emails or Send all while a run sends answers that the outbox is in use by the run, and to try again in a moment; press it again when the run has ended. A run that finds the lock held waits up to a minute, then gives up with the warning above. A lock left behind by a process that has ended (the window closed by force, say) is taken at once, so is one the dashboard itself left when its delete failed for a moment (it asks again once, and takes such a leftover at once), and one that has not been renewed for 20 minutes is taken too: a job that holds the lock renews it every minute. When the dashboard starts it marks emails left at Sending as Unknown, as before, except while another process (a posts run that is sending) holds the lock: then it leaves them alone. You never need to delete the file.

### The Posts page

The Posts page is in the sidebar after Emails, with or without search lines set. It lists the posts of `data/linkedin-posts.jsonl`, one row for each post, by its newest reading. The date range in the page header limits it by when the run read a post (the site switch does not apply, and a line in its place says so). A note at the top says what the page holds, and a note under the filters says the date range, or `All time`.

- The view buttons, each with its count (the counts follow the search, the date range, and the AI score filter, not the view): **Job posts** (the page opens on this: the posts the AI called a job post), **All** (every post, the unscored ones too), **Fit (score ≥ 60, place, no limit)** (job posts whose best opening fits, with or without an address, and with your `LINKEDIN_POST_MIN_SCORE` in place of 60), **Fit, with an address** (job posts with a fitting opening that names an address the post holds: the run's `with an address` count), **Emailed** (posts with an address that has been emailed), and **Not a job** (the posts the AI read and called not a job post). A post too short to be read, or one the AI could not score, is unscored: it shows under **All** only.
- **AI score** filters by the score of a post's best opening, with the score box of the Applications page: At least or Below a score you type, or Not scored. Its Your score button fills in your `LINKEDIN_POST_MIN_SCORE`. The search box finds part of a post's text, its author's name or headline, the search line that found it, the role or company the AI named, or an address. Esc empties it. At the right of the toolbar, a note counts the posts and the job posts.
- The columns are: **Posted**, how long ago the post was made, worked out from the age LinkedIn showed (`2h`) and the time the run read it (an estimate, since LinkedIn rounds the age; the age itself is shown when it could not be worked out), and its tooltip says when it was posted and read, with the age LinkedIn showed; **Author**, the name, with the headline under it; **Post**, the first words of the text with addresses and phone numbers masked, which opens the detail; **Search**, the line that found it; **Job?**, `Job post` (with the number of openings when there are several), `Not a job`, or `Unscored` (its tooltip says why: `fewer than N words`, or the AI could not score it); **Where**, the best opening's place and work mode, and `elsewhere` or its limit when that is why it does not fit; **AI score**, the best opening's score (a fitting opening's first, then the highest), green at or above `LINKEDIN_POST_MIN_SCORE`, with a dashed outline when it came from an earlier resume text, and its one-line reason in the tooltip; **Emails**, how many addresses the post holds with where they stand; **Links**, how many; and **Find**, a button that searches LinkedIn in a new tab for the post's first eight words (LinkedIn gives no link to a post itself, so this is how to get to it). In a narrow window Search, Links, and Where give way, in that order.
- Where an address stands: **Waiting** (the opening fits but its address was not handed over, as after a dry run), **Ready** (on the Emails page, with an email not written or written and waiting; an address another post of the run or a job description put there reads Ready too), **Not emailed** (the run handed it over, but the Emails page leaves it out: a no-reply or support address), **Skipped** (left out on the Emails page), **Sending**, **Sent**, **Failed**, **Address refused** (by Gmail, for good), **Unknown**, or **Removed**. A post with several addresses shows the first two different states, each once, and `+N`.
- Click the **Posted** or **AI score** heading to sort by it, and again to turn the order round. **Posted** sorts by when the run read the post, newest first, which is how the page opens; AI score starts with the highest. A post with no score comes last either way. Under the table, choose 25, 50, or 100 rows a page, and move with Previous and Next. **Export** downloads every post of the view that matches the search, the AI score, and the date range as `posts.csv`, one row for each post, with the verdict, the best opening's score, role, company, place, and limit, its one-line reason, the addresses and where each stands, and the links. The view, search, sort, and page are kept in the address, as on the other pages.
- Click a post, or press Enter on its row, for the detail panel at the right (Esc closes it, and its address is the post's own, so a link opens it). The header names the role and company the AI gave, or `Post by <author>`, with the post's age and a button that searches LinkedIn for the post. It holds: **Verdict** (Job post, Not a job, or Unscored with the reason, the service and model that scored it, and a Dry run label for a post a dry run kept); **Author** (the name, linking to their LinkedIn profile, and the headline); **Post** (the text, with addresses and phone numbers masked); **Openings**, each with its role and company, score, and Fits or Does not fit with the reason (`The score is under LINKEDIN_POST_MIN_SCORE (60)`, `Its place is not one you search`, or `A limit: ...`; a fitting opening that names no address says `Fits; the post gives no address, so nothing is emailed: apply by its link, a comment, or a message.`), the place, any limit, how it asks to apply, the address it names with its state and a Copy button, the link it names, the AI's sentence, and the points your resume meets and misses; **Addresses**, every address of the post, with its state, **Handed to Emails** on the ones the run handed over, and a Copy button; **Links**, every link of the post, opened in a new tab (an address that is not https is shown as text and never opened); and **Found**, when the run read the post, when it was posted (an estimate worked out from the age LinkedIn showed), and which search found it.
- A page with no posts says what to do: set `LINKEDIN_POST_SEARCHES` in `.env`, then run `npm run posts`.

### Posts on the Emails, Links, and Health pages

On the Emails and Links pages, a value that came from a LinkedIn post carries a LinkedIn label (`Li`) in its Found in column, and `post by <author>` in place of a job's title, as a link that searches LinkedIn for the post in a new tab, with `at <company>` when the post names one. Clicking the row (or pressing Enter on it) opens that post's detail on the Posts page. The search box also finds the author's name. A run hands the Links page every link of a post whose address it handed over; the links of other posts are on the Posts page only. LinkedIn is not one of the sites of the site switch, so these rows show under All, and a switch set to one site leaves them out.

The Health page has a **LinkedIn posts** block under AI match. It shows the newest posts run that finished (a run going now, or one cut off hard, does not hide it; a run that failed with an error has a finish line saying so): when it ended (with a Dry run label for a dry run), whether the LinkedIn login was good when it ended (`Logged in`, `Needs a login: run npm run check-login:linkedin`, or `LinkedIn showed a check: pass it with npm run check-login:linkedin`), the posts it read and how many were new, the job posts of those scored, how many fit your resume and, separately, how many of those name an address, the addresses handed to the Emails page, the emails the run sent, the posts too short to score, the posts the AI could not score, and why it stopped early. It also shows your search lines, the date filter, and whether the run sends the emails, as `.env` was when the dashboard started. The Runs page lists the runs of the job sites only.

## Updating

```
git pull
npm install
```

Your `.env`, `profile/profile.yaml`, `profile/resume.txt`, and the `data/` folder are not part of the project's files, so an update never touches them. After an update, compare your `.env` with `.env.example`, in case new settings arrived.

## If something goes wrong

| What you see | What to do |
| --- | --- |
| `Invalid configuration:` and a list | Each line names a setting in `.env` that is missing or wrong. Fix it and run the command again. |
| `Invalid profile:` and a list | Each line names a field in `profile/profile.yaml`. Fix it and run the command again. |
| `Unknown command`, `Unknown site`, or `Unknown argument` | Use a command as Commands lists it. `--portal` takes `naukri`, `indeed`, or `wellfound`, and `check-login` and `browser` also take `linkedin`; any other command refuses it with `linkedin is a source of posts, not a site the tool applies on: use npm run posts`. |
| "Access Denied", or `HEADLESS=true: Naukri refuses headless browsers` at the start | Naukri refused a hidden browser. Set `HEADLESS=false`. |
| `Chromium distribution 'chrome' is not found`, or `Google Chrome was not found.` | Google Chrome is not installed. Install it from google.com/chrome, or run `npx playwright install chrome`. |
| `npm run browser` says `Chrome closed at once.` | That site's saved browser is open already, from a run, a sync, or another `npm run browser`. Close that window, or wait for the run, and run it again. |
| `A Naukri run is already going (run ..., last seen 12 s ago).` | A run of that site is going, in another terminal or an `apply:all` window. Wait for it to end, or stop it with Ctrl+C there. A run that ended without removing its `data/run-state-<site>.json` (its window closed by force, say) counts as gone 90 seconds after it last wrote it, so run again then. |
| `warning: Playwright is installed as "playwright", not "rebrowser-playwright"` | The installed packages are older than the project, usually after `git pull` without `npm install`. Run `npm install`. Until then the runs work, but sites can notice that a program drives the browser (see The browser window). |
| `[rebrowser-patches] could not look up the page's context id without touching the page` | The rebrowser build of Playwright could not find a page's scripts its usual way, most likely after a Chrome update, and used a way pages can notice. The run goes on. The fix is a newer rebrowser build in `package.json`, then `npm install`. |
| Google says `This browser or app may not be secure` | Google refuses a sign-in to a Google account in a browser it takes for one a program drives. The tool's windows keep the signs of that out of sight (see The browser window), but Google can still refuse. The tool never needs a Google login: log in to Naukri with your email and password or a one-time code, not with "Continue with Google". To sign in to Google in the saved browser, run `npm run browser`, which opens Chrome with nothing driving it, and sign in there. |
| `Log in to Naukri in the browser window.` during a run | The saved login ended. Log in in that window and press Enter in the terminal. |
| `Naukri is showing a captcha. Solve it in the browser window.` | Solve it in the window, then press Enter in the terminal. |
| Warnings such as `ai: groq failed (rate_limited)` | Normal on free plans. The tool rests that service and asks the next one in `AI_PROVIDERS` (AI answers says how long each rests). A second service helps. |
| `ai: groq failed (bad_key)` | The service refused the key (HTTP 401). It is left out for the rest of that command. Put the right key in `.env`, then run `npm run test-ai`. |
| `Stopped: no AI provider can score jobs (...)`, or `no AI provider can write Wellfound's notes (...)` | Every service in `AI_PROVIDERS` is resting, refused its key, or failed; the brackets say which. The jobs are left for a later run. Look at the Health page, run `npm run test-ai`, add a second service, or run again once the rest ends. |
| Every job is skipped, or every questionnaire fails | The site may have changed its pages. See When a site changes its pages. |
| `Stopped: 5 consecutive failures (last: ...), Naukri selectors may have changed` | `MAX_CONSECUTIVE_FAILURES` jobs in a row failed. The reason in brackets is the last job's (see Why a job failed, below). When it is the same for every job, the site may have changed its pages: see When a site changes its pages. |
| `Stopped: 3 jobs in a row could not be scored (last: ...)` | With `AI_MATCH_JOBS=true`, three jobs in a row gave no description or no usable score. Run `npm run test-match` on a saved description; if it scores, the site's description may have moved. |
| `Stopped: dry run submitted an application` | A job in a dry run came back as applied, which a dry run must never do, so the run stopped at once. Check that job on its site. |
| `Port 3000 is already in use.` | Stop the other program, or set `DASHBOARD_PORT` to another number, such as 3001. |
| An application marked "Outcome unknown" | The tool clicked Apply (or Submit, on Indeed) but saw no confirmation. Check that job on its site. It is counted toward the limits and never tried again. |
| `Stopped: Naukri daily limit of 50 reached`, or `Naukri refused 2 applications in a row` | Naukri takes 50 applications a day, the ones you make by hand included. Run again after midnight, India time. |
| `Log in to Indeed in the browser window.` | Indeed's saved login ended, or was never made. Log in in that window and press Enter. With Google, close the run, log in with `npm run browser:indeed`, and run again. |
| `Indeed is showing a check. Pass it in the browser window.` | Pass it in the window, then press Enter in the terminal. |
| `Indeed asks you to verify your phone number. Do it in the browser window.` | Verify it in the window, then press Enter. |
| `Log in to Wellfound in the browser window.`, or `Wellfound is showing a check. Pass it in the browser window.` | Log in, or pass the check, in that window, then press Enter. To sign in with Google, close the run, sign in with `npm run browser:wellfound`, and run again. |
| `Wellfound asked for "I'm not a robot" a second time in this run.` | Wellfound showed its box on two jobs. Run again in a few hours. |
| `Wellfound disabled the application form of two jobs in a row` | Do what the rest of the line says: complete your profile at wellfound.com/profile/edit, or, when Wellfound gave no reason, open one of those jobs on Wellfound to see why. Then run again. |
| Indeed jobs skipped as "Asked "I'm not a robot"" | Indeed checks every visitor without showing anything, and adds the box when that check scores the session low. The tool's Chrome used to tell sites that a program drives it, and the box then showed on most applications. It no longer does (see The browser window), but Indeed's check weighs more than the browser, and the box can still show on many applications. A dry run's log says, at each job's review step, whether the box is there. The run waits `INDEED_CAPTCHA_WAIT_SECONDS` for you to tick it; a skip means nobody ticked it in time, or the run did not wait (the setting at `0`, or a headless run), and the next box in that run stops it (`Indeed asked for "I'm not a robot" again after an earlier box went unticked`). Stay near the window during Indeed runs, or raise the wait. The tool never ticks the box itself. |
| `Indeed showed a second check in this run.`, or `Wellfound showed a second check in this run.` | The site checks the browser too often for now. Wait a while, then run again. |
| An Indeed job skipped as "No resume on Indeed" | Indeed had no resume chosen for the application. Add a resume to your Indeed profile. |
| An Indeed job skipped as "Needs a document" | The employer asks for a file, such as a cover letter. The tool uploads nothing; apply by hand if you want the job. |
| An Indeed job failed as `unknown_step: ...` | The form showed a step the tool does not know. A copy of it is in `data/indeed/captures/`. See When a site changes its pages. |
| `Log in to LinkedIn in the browser window.`, or `LinkedIn is showing a check. Pass it in the browser window.` | `npm run check-login:linkedin` found no login, or a check. Log in, or pass the check, in that window, then press Enter. A posts run never asks: at its start, with no login or a check, it prints `You are not logged in to LinkedIn: ...` or `LinkedIn showed a check: ...` and ends with exit 1, and in the middle it ends with `Stopped: LinkedIn asked for a login` or `Stopped: LinkedIn showed a check`. Run `npm run check-login:linkedin`, then the posts run again: see What a run prints, and how it stops, under LinkedIn posts. |
| `A LinkedIn posts run is already going`, `Stopped: no AI provider could score posts (...)`, `the outbox is in use by ...`, or `the run's emails were not sent: ...` (or `not written`, or `could not be sent`) | See What a run prints, and how it stops, and Sending from the run, under LinkedIn posts. |
| `npm run refresh` says `login needed` | That site's saved login has expired. Run the command the line names (`npm run check-login`, `npm run check-login:indeed`, or `npm run check-login:wellfound`), then refresh again. |
| `npm run refresh` says `check shown` | The site showed a check (on Naukri, a captcha), and nothing was done. Run that site's `check-login` command, pass the check in the window, then run `npm run refresh:naukri`, `npm run refresh:indeed`, or `npm run refresh:wellfound`. |
| `npm run refresh` says `busy` | A run of that site was going, or its browser was open in `npm run browser`. The next refresh tries again. |
| `npm run refresh` says `unchanged` | Naukri took the headline but kept its "profile last updated" time, or its profile page did not say when the profile last changed. Try again later; if it keeps happening, Naukri may have changed its profile page. |
| `npm run refresh` says `failed` for Naukri, with a step such as `the headline's edit control did not show within 30 seconds` or `neither of Naukri's two profile page layouts showed its headline within 30 seconds` | The line names the step that gave up, and, once the refresh has found your headline, which layout of the profile page it met (`on Naukri's new profile page`). A step that ran out of time says how long it had; any other error follows the step after a colon. When the browser was on a web page and its window was still open, a copy of the page as it was then is kept in `data/refresh-captures/`, named by the time it was made on this computer's clock (`naukri-<date>-<time>.html`), with email addresses and phone numbers masked, those written with spaces or dashes included; the newest 10 are kept. Run `npm run refresh:naukri` again. If the same step keeps failing on the same layout, Naukri may have changed that layout: compare the copy with `PROFILE_LAYOUTS` in `src/portals/naukri/selectors.ts` (see When a site changes its pages). A line that ends `the change may have been saved` means Save was pressed but the refresh could not see it go through: check your headline on Naukri. |
| `npm run refresh` says `Naukri shows a headline that is not the one the refresh saved` | After saving, the reloaded profile page showed a headline that is neither the one the refresh saved nor the one before it. Open your Naukri profile, check your resume headline, and put it right by hand if it needs it. |
| `Could not register the scheduled task:` | The rest of the line is Windows' reason. A project folder or data folder whose path holds `"` or `%` cannot be scheduled: move the project to a plainer folder. |

### Why a run stopped

A run's last lines say what it did and, when it stopped before its search ran out, why: `Stopped:` and the reason, which the Runs page shows under Stopped because. A run that went through its search shows `completed` there.

| Reason | What it means |
| --- | --- |
| `cap reached` | The run made its number of applications (`MAX_APPLICATIONS_PER_RUN`, `INDEED_MAX_APPLICATIONS_PER_RUN`, or `WELLFOUND_MAX_APPLICATIONS_PER_RUN`). The company-site scores and presses still follow it. |
| `Naukri daily limit of 50 reached (...)` | The site's daily limit (`NAUKRI_MAX_APPLICATIONS_PER_DAY`, and Indeed's and Wellfound's own), India time. The next run can apply after midnight. |
| `Naukri refused 2 applications in a row (...)` | The site refused two applications in a row, most likely because its own daily limit is used up, the ones you made by hand included. Run again after midnight, India time. |
| `interrupted` | You pressed Ctrl+C. The job in hand was finished and recorded. |
| `company-site scores interrupted` (after the cap's or the day's reason when the run had reached one: `cap reached; company-site scores interrupted`) | You pressed Ctrl+C while the run read company-site jobs' pages to score them. Nothing was pressed after it. |
| `...; company-site opens interrupted` (after the cap's or the day's reason; `interrupted` when there is none) | You pressed Ctrl+C after the run's applications at another moment: while it pressed company-site buttons, or, on a site in `AI_MATCH_COMPANY_SITE_JOBS` with an AI provider set, before or after the scores, even in a run that then presses nothing (a dry run, say). Nothing was pressed after it. |
| `5 consecutive failures (...)`, `3 jobs in a row could not be scored (...)`, `no AI provider can ...`, `dry run submitted an application` | See the table above. |
| `stopped by user` | You typed `q` at the terminal prompt, or, on Naukri or Indeed, a lost login or a check could not be put right during the run (the warning before it says `could not restore the session`, and the job fails as `session_lost`). On Wellfound a second check in the run ends it with `Wellfound showed a second check in this run.` (`error: ...` on the Runs page). |
| `Indeed asked for "I'm not a robot" again after an earlier box went unticked`, `Wellfound asked for "I'm not a robot" a second time`, `Wellfound disabled the application form of two jobs in a row` | See the table above. |
| `error: ...` | On the Runs page only: the run ended with an error, which the terminal printed. |

### Why a job failed

A failed job's reason shows in the log line, in the Reason column of Applications (choose Failed under Kind), and in its details. A failed job is tried again by a later run, unless Apply or Submit was pressed.

| Reason | What it means |
| --- | --- |
| `unanswered_question` | A required question got no answer: nothing could answer it and the tool was set neither to guess nor to ask you, its options could not be read, or a name, email, or phone box had nothing in `profile/profile.yaml`. The Answers page lists it under Needs a rule. |
| `fill_not_accepted` | The site did not take an answer: the box could not be filled, the form showed the same question again after one retry, or, on Indeed, it refused an answer twice. |
| `submit_disabled` | Indeed: Submit stayed disabled with no "I'm not a robot" box in sight. Nothing was sent. |
| `unknown_step: ...` | A form step the tool does not know with something required on it (Indeed), or a Wellfound form it could not get through. A copy is in `data/indeed/captures/` or `data/wellfound/captures/`. |
| `no_outcome` | Shown as Outcome unknown: Apply or Submit was pressed and no confirmation came. Counted toward the limits and never tried again. Check the job on its site. |
| `session_lost` | Naukri and Indeed: the site's login or check came back on the same job after you had put it right once, and the run goes on; or it could not be put right, and the run stops (`stopped by user`). On Wellfound, a login lost again on the same job after you logged in once fails the job as `unexpected error: ...` instead, and the run goes on. |
| `apply_refused: ...` | The site refused the application with the message after the colon. Nothing was sent. |
| `error: ...`, `unexpected error: ...` | Something the tool did not expect; the message says what. A screenshot is in `data/screenshots/` when the browser could take one. |

## Setting this up with an AI assistant

You can hand this project to an AI coding assistant and ask it to set it up. It should follow Setup, step by step, in order, and keep to these rules. If you are that assistant, these rules are for you.

- Run every command from the project folder, with Node.js 22 or newer.
- Make `.env`, `profile/profile.yaml`, and `profile/resume.txt` from their templates. They are gitignored on purpose: never commit them, and never print their contents back.
- Ask the person for their search settings, their details, and their resume. Have them paste their AI keys into `.env` themselves. Never write a key into any other file, a commit, or a message.
- The person logs in to Naukri themselves, in the browser window that `npm run check-login` opens, because it may ask for a one-time code that only they receive. Wait for them to press Enter.
- Keep `HEADLESS=false`. Keep `DRY_RUN=true` until a dry run has worked and the person agrees to apply for real, then start with `MAX_APPLICATIONS_PER_RUN=1` and `OPEN_COMPANY_SITE_JOBS=none`: a run that reaches its cap goes on to press "Apply on company site" for the company-site jobs it met, and the first live run is meant to make exactly one application.
- Never delete the `data/` folder. It holds the saved Naukri login and the record of every application.
- The setup is done when `npm run typecheck` shows no errors, `npm run test-ai` shows an answer, `npm run check-login` says the session is valid, and a dry run lists jobs with `would click Apply`.
- The terminal logs, the dashboard, and the files listed under Where things are show what happened.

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
- To run without AI, set `AI_PROVIDERS=none`. Each question that your profile and saved answers cannot settle then gets a guess, as described under During a run, or goes to the terminal prompt when `GUESS_UNKNOWN_ANSWERS=false`. Only the AI writes Wellfound's texts, so a Wellfound run then stops at the first job that asks for one.
- The tool knows the address of groq, gemini, openrouter, nvidia, cerebras, mistral, and huggingface, and builds cloudflare's from `AI_CLOUDFLARE_ACCOUNT_ID`. Any other provider name also needs `AI_<NAME>_BASE_URL`, the provider's API address.
- When a provider fails, the log says so (`ai: groq failed (rate_limited): ...`), the next provider in the list is asked, and the failed one rests before it is asked again: after a rate limit, `AI_BASE_COOLDOWN_SECONDS` (60), doubling with each rate limit in a row up to `AI_MAX_COOLDOWN_SECONDS` (a day), or as long as the provider itself asks; after a used-up quota (HTTP 402, or a refusal that names the quota, credits, or billing), `AI_MAX_COOLDOWN_SECONDS`; after a server error, a lost connection, no answer within `AI_TIMEOUT_MS`, or an empty reply, 30 seconds. A refused key (HTTP 401), or three other refused requests in one command (HTTP 400 or 404, say), leave the provider out for the rest of that command. The rests are kept in `data/ai-state.json`, so the next command knows them, and the Health page shows them. When every provider is resting or out, the log warns once (`ai: every provider is unavailable, questions will fall through`) and each question goes on to the plain guess, or to you (see During a run).
- `AI_MAX_TOKENS` (default 1024) limits how long one AI reply can be, counted in tokens, which are small pieces of text. Some models think before they answer, and the thinking counts toward the limit. If `npm run test-ai` reports that a reply was cut off before any answer, raise it.
- `npm run test-ai` also prints how many tokens the prompt had, how many of them the provider took from its cache, and how many the reply used, for example `Prompt tokens: 412, cached: 384, completion: 36`. Groq caches the start of the prompts to its gpt-oss models by itself, and cached tokens do not count toward its rate limits, so run test-ai twice: cached tokens on the second run show the cache at work. The first run usually prints `cached: not reported`, because Groq leaves the count out when nothing came from its cache. Groq caches nothing shorter than a minimum of 128 to 1024 tokens, depending on the model, so test-ai's short prompt can show no cached tokens even when a run's longer prompts are cached; with `LOG_LEVEL=debug`, the log shows the first two counts for every AI reply.
- Every AI call is recorded in `data/ai-usage.jsonl`, one line for each provider asked (so a question that tries two providers has two lines): when, the command and run, what it was for (a screening answer, a best guess, a Wellfound note, an email, a job match, a company-site match, a LinkedIn post, or test-ai), a reference to the job or post (`naukri:123456`, never an address, a name, or text), the provider and model, whether it answered and why not, the time taken, and the token counts the provider reported. A line that cannot be written is warned about once and never fails a call. The dashboard's Audit page and Health show these figures.
- Model names change, and a provider may offer your account only some of its models. The names below are the ones in `.env.example`. Confirm a name on the provider's own page before you use it.

| Provider | Key setting | Model setting |
| --- | --- | --- |
| groq | `AI_GROQ_API_KEY` | `AI_GROQ_MODEL=openai/gpt-oss-120b` |
| gemini | `AI_GEMINI_API_KEY` | `AI_GEMINI_MODEL=gemini-3.5-flash-lite` |
| openrouter | `AI_OPENROUTER_API_KEY` | `AI_OPENROUTER_MODEL=openrouter/free` |
| cloudflare | `AI_CLOUDFLARE_API_KEY`, with `AI_CLOUDFLARE_ACCOUNT_ID` | `AI_CLOUDFLARE_MODEL=@cf/meta/llama-3.3-70b-instruct-fp8-fast` |
| nvidia | `AI_NVIDIA_API_KEY` | `AI_NVIDIA_MODEL=meta/llama-3.3-70b-instruct` |
| cerebras | `AI_CEREBRAS_API_KEY` | `AI_CEREBRAS_MODEL=qwen-3.8-27b` |

- Gemini: a new key from Google AI Studio starts with `AQ.`, not `AIza`.
- Cloudflare: its address names your account, so set `AI_CLOUDFLARE_ACCOUNT_ID` to the Account ID on Workers AI's Use REST API page, and the key to a Workers AI API token made on that page. The free plan gives 10,000 "neurons" a day, Cloudflare's own measure of use, counted again from midnight UTC; a bigger model uses more of them for each answer. Its models are listed at developers.cloudflare.com/workers-ai/models.
- NVIDIA: build.nvidia.com asks for no card, but asks you to verify your phone number before it makes a key. Its models are listed at build.nvidia.com/models.
- Cerebras, Mistral, and Hugging Face: as of November 2026, each needs a card or bought credits before its key answers (Cerebras: a payment method on your account). Until you add one, leave `cerebras`, `mistral`, and `huggingface` out of `AI_PROVIDERS`.
- GitHub Models was retired on 2026-07-30. If `AI_PROVIDERS` still lists `github`, the tool stops with a configuration error that says so: remove it.

Keep your keys private. Never paste a key into a chat, an issue, or a screenshot. If a key ends up in one of those places, regenerate it at the provider and put the new one in `.env`.

### Typed answers

When the answer to a question is typed as text, the AI is told to write it the way you would fill in the form yourself: short, exact, and in your own voice.

| The question | What the AI types |
| --- | --- |
| A yes-or-no question | `Yes` or `No`, alone or with the one fact asked about: `Yes, 4 years`, not "Yes, I have 4 years of experience in building...". |
| A question asking for a fact: a figure, a date, a place, a name, a link, skills | The fact alone: `4 years`, `Pune`, `React, Node.js`. |
| An open question: why, describe, detail, what would you bring | One plain sentence of about 15 words, on the one or two things that matter most for the job. A second sentence only when the question asks for two things. |
| Something your resume text does not say | The likeliest answer for a preference or a yes-or-no question, and `NA` for a fact only you know, with a low confidence either way (During a run says what happens to an answer the AI is not sure of). |

- The AI is told not to repeat the question, list every skill, explain itself, or use brochure words such as "leverage" or "passionate".
- The tool refuses a typed answer longer than 300 characters, and one written about you instead of by you: "The candidate has...", a remark on what "the resume" or "my resume" says or a pointer to it ("as per my resume"), "The profile does not mention...", "as indicated in my preferences", or an answer that starts "Not specified", "No information available", or "Unable to determine." As for any reply the tool cannot use, the provider is asked once to correct it, and then the next provider is tried. The check is a list of such wordings, not a reading of the answer, so it can miss one; "my resume parser" and "the profile page" are not among them.
- In each answer the AI writes, and in the texts it writes for Wellfound, characters no keyboard types are replaced with the plain ones: the long dash, curly quotes, and the non-breaking hyphen that models put in "full-stack", which a search for "full-stack" does not find. A saved answer is typed as it was saved.
- Saved answers: a typed answer the AI saved that is written about you instead of by you is never reused, and its question is answered afresh. One saved before these rules, and longer than six words, is asked for again when its question comes up, once in a run, and the log says `the answer saved for "..." was written under older rules for typed answers, so the AI is asked for it again`. The new answer takes its place only when the AI is sure of it (`AI_MIN_CONFIDENCE`). When it is not, or when no provider answers, the saved answer is used as before, however long it is, and the next run asks again. The saved answer to an optional question stays as it is, since the AI is never asked an optional question. With `AI_PROVIDERS=none` nothing is asked again.
- Reused as they are: a saved answer of six words or fewer (unless it is written about you), a choice, a number, a date, your own answers, and the answers from your rules.
- For the exact words you want in answer to a question, write a rule for it under `defaultAnswers` in `profile/profile.yaml`. A rule is tried before the AI and typed as you wrote it.

## AI match

With `AI_MATCH_JOBS=true`, the AI reads each job's description against your resume text before the tool applies, and the tool applies only to a job that scores at or above `AI_MATCH_MIN_SCORE`. The check comes after the site's own checks (exclusions, the company limit, jobs already applied to), so a job that was going to be skipped anyway costs nothing:

- Naukri: before the Apply click.
- Indeed: before Apply now, so a skipped job opens no form.
- Wellfound: in the job's popup, before any field is filled, so a skipped job costs no note and no answer.

A job that sends you to the company's own site is skipped as `external_apply` before this check: the tool never applies to it, so this check never scores it. `AI_MATCH_COMPANY_SITE_JOBS` scores such jobs on the sites it lists, and then decides which of them a live run presses on (see Company-site jobs below). On a site it does not list, a live run presses the job site's own "Apply on company site" once for each such opening, unscored, on the sites in `OPEN_COMPANY_SITE_JOBS`, and on Naukri each press is an application in its list. On Indeed, a job whose form sends you to the company's site only after Apply now is scored by this check first, because the page did not say so, and is then skipped as `external_apply` with that score.

The AI scores from 0 to 100 on this scale:

- 85 to 100: the resume meets every must-have (role, core skills, years) and most of the nice-to-haves.
- 70 to 84: the must-haves are met, with small gaps.
- 50 to 69: the right role and several core skills, but one must-have is missing: the years asked, a core skill, or a required qualification.
- 30 to 49: the same field, but a different role or stack.
- 0 to 29: a different field.

The default of 60 keeps every job where your resume fits the role and most of its must-haves, and drops jobs in another field, another role, or missing a hard requirement. Choose 70 if you want only jobs whose must-haves are all met.

To pick a threshold, do a dry run with the flag on and a small cap on the site's own per-run line, for example on Naukri:

```
DRY_RUN=true AI_MATCH_JOBS=true MAX_APPLICATIONS_PER_RUN=3 npm run apply                                 # macOS, Linux, or Git Bash
$env:DRY_RUN='true'; $env:AI_MATCH_JOBS='true'; $env:MAX_APPLICATIONS_PER_RUN='3'; npm run apply      # Windows PowerShell
```

On Indeed or Wellfound, cap `INDEED_MAX_APPLICATIONS_PER_RUN` or `WELLFOUND_MAX_APPLICATIONS_PER_RUN` instead, and run `apply:indeed` or `apply:wellfound`. These settings take the place of the same lines in `.env` for that command; in PowerShell they stay for the rest of that terminal's session, until you close it or remove each one (`Remove-Item Env:AI_MATCH_JOBS`). A dry run scores and records exactly as a live run does: the log has one line per job, such as `match 72 of 100 for <title> at <company> (groq): <one sentence>`, and the Skipped page shows the score and the AI's reason for each job below the threshold. Raise or lower `AI_MATCH_MIN_SCORE` until it keeps the jobs you would have wanted.

- What goes to the AI is the resume text it always reads, plus the job's title, company, and description. The description has its email addresses, phone numbers, and other contact details replaced first.
- The cost is one request to your AI providers for each job that reaches the apply step. Jobs your exclusions, the company limit, or the applied list leave out, and company-site jobs, cost none (`AI_MATCH_COMPANY_SITE_JOBS` spends requests of its own, within a limit of its own, below). The requests share each provider's free quota with the answers, and a job skipped as `low_match` does not count toward the site's own per-run cap (`MAX_APPLICATIONS_PER_RUN`, `INDEED_MAX_APPLICATIONS_PER_RUN`, `WELLFOUND_MAX_APPLICATIONS_PER_RUN`), so a run can score every job its search reaches. Keep the site's page limit at 1 (`NAUKRI_MAX_PAGES`, `INDEED_MAX_PAGES`, `WELLFOUND_MAX_PAGES`) on a first run so the requests stay few.
- Each score is kept in `data/job-matches.jsonl` and reused on later runs, so a job is not scored twice. A score is reused until your resume text changes (see When your resume text changes below), and it is compared with `AI_MATCH_MIN_SCORE` each time it is read, so you can change the threshold without scoring again. A job whose stored score is below the threshold is skipped before its page is opened, except, on a site in `AI_MATCH_COMPANY_SITE_JOBS`, a job last skipped as a company-site job: it goes on to its page, where it either stays under Company site with its score and is not pressed (see Company-site jobs below), or, if it can now be applied to on the site, is skipped as `low_match` on the same stored score, with no application and no AI request.
- The links and email addresses in a low-match job's description still reach the Links and Emails pages.
- `npm run test-match -- path/to/job.txt` scores your resume against a description you saved in a text file, without opening a browser, and prints the score for the current threshold. Use it to try a threshold on one description.

### Company-site jobs

`AI_MATCH_JOBS` scores only the jobs the tool applies to. To have the AI score the jobs you apply to on the company's own site as well, name their sites on this line of `.env`:

```
AI_MATCH_COMPANY_SITE_JOBS=naukri,indeed
```

The names are `naukri`, `indeed`, and `wellfound`, separated by commas. `none`, an empty line, or no line at all scores none; a name that is no site stops the command with `Invalid configuration:`. It needs an AI provider in `AI_PROVIDERS`, and it does not need `AI_MATCH_JOBS=true`: either can be on without the other, and only `AI_MATCH_JOBS` decides what is applied to. With a site listed and `AI_PROVIDERS=none`, a run of that site warns `company-site jobs cannot be scored on Naukri: AI_PROVIDERS lists no provider, so only an opening an earlier run scored at or above 60 is opened on its company site (AI_MATCH_COMPANY_SITE_JOBS)` (with your `AI_MATCH_MIN_SCORE` in place of 60) and scores nothing. Its presses still go by the score (see below): only an opening that an earlier run scored at or above `AI_MATCH_MIN_SCORE` from your current resume text is pressed, and none otherwise. Its applications are not affected.

Nothing is pressed on any site to score a job. The AI reads the description the job site shows, with its contact details replaced, as for every score. The job stays skipped as `external_apply`, now with its score, so the Skipped page shows it under Company site with its AI score. The links and addresses in its description reach the Links and Emails pages, as those of every description a run reads do.

- **A job whose page is open.** When a job's own page (Naukri, Indeed) or popup (Wellfound) shows that it is applied to on the company's site, its description has been read already, and the job is scored there and then. Wellfound's company-site jobs are met only this way.
- **A job the search left out.** Naukri's and Indeed's searches leave most company-site jobs out without opening them. Once the run's applications are done (the search ran out, or the run reached its cap or the day's limit), and before its company-site presses, the run opens each such job's page on the job site, after the site's pause between jobs, reads its description, and presses nothing there. The applications so get the time and the AI's free quota first. One posting is read per opening (the same site, title, and company), the newest postings first. Not read: an opening any of whose postings already has a score from your current resume text, a job your exclusions leave out, an opening you marked applied on the Skipped page, and a job the tool applied to. A run that ends any other way (Ctrl+C, failures in a row, an error) reads none. Only the jobs a run's search meets are scored: a company-site job already on the Skipped page is scored when a later search meets it again.

`AI_MATCH_COMPANY_SITE_MAX_PER_RUN` (30 by default, `0` for no limit) is the most company-site jobs one run sends to the AI, of both kinds together; a job whose first reply is unusable is asked about once more. A stored score costs none and does not count. The jobs left when the limit is reached wait for a later run. These requests come out of the same daily free quota of your AI providers as the applications' own scores and the answers to their questions.

The scoring ends for the rest of the run when its limit is reached, on Ctrl+C, when no AI provider can score a job, after three jobs in a row that gave no description or no score, and on a page only you can deal with. On Naukri a lost login or a captcha asks you in the window, as during the applications, and ends the scoring only when it cannot be put right; on Indeed a sign-in page or a check ends it at once, without waiting for you. The scoring never changes the run's applied, skipped, and failed counts, never fails a job, and never stops the applications: a job that cannot be scored stays as it was, for a later run. A Ctrl+C while the pages are read stops the run as one during its applications does, and nothing is pressed after it: the run's stop reads `company-site scores interrupted`, after the limit's reason (`cap reached; company-site scores interrupted`) when the run had reached its cap or the day's limit. A Ctrl+C at another moment after the applications reads `interrupted`, or the limit's reason and `company-site opens interrupted`: one while the run presses buttons, and, on a site `AI_MATCH_COMPANY_SITE_JOBS` lists with an AI provider set, one before or after the scores, even in a run that then presses nothing, such as a dry run. A dry run scores as a live one does, since reading a page and asking the AI apply to nothing. During a run shows the lines it prints.

On a listed site, a live run presses the site's own "Apply on company site" (`OPEN_COMPANY_SITE_JOBS`) only for an opening whose score from your current resume text is at or above `AI_MATCH_MIN_SCORE`. An opening scored lower, or not scored yet, is not pressed, and one line counts both. On Naukri each press is an application in Naukri's list and one of the day's 50, so the presses go to the jobs that fit. This holds with `AI_PROVIDERS=none` too: nothing is scored then, so only an opening an earlier run scored at or above the threshold from your current resume text is pressed. On a site not listed, the score plays no part in the presses.

### When your resume text changes

Each score is stored with a short hash of what the AI reads about you: `profile/resume.txt` as the AI is given it, without its instruction lines and contact details, or `profile/profile.yaml` when there is no filled resume text. A run reuses a stored score only when it came from the text the run reads now. Changing an instruction line, or the email, phone, or address lines of the resume text, changes nothing; a change to anything else the AI reads does.

`data/resume-state.json` keeps the hash of the text the last run read and when a run first read that text, and the same for the text before it. A run that finds the text changed since then says so in its first lines: `your resume text changed (the earlier text was first read 2026-11-18): scores made from it stay on the dashboard, and a job is scored again when a run next meets it`. From then on no earlier score is reused: a run that scores jobs scores each one again the next time it meets it, and that score becomes the job's latest. A changed `AI_MATCH_MIN_SCORE` needs no new score.

Nothing is deleted when the text changes: `data/job-matches.jsonl` only grows, and a job's newest line is its score. The dashboard shows each job's latest score, whichever text it came from. It compares each score with the resume text in your files as they are now, so as soon as you save a change, the scores made from another text are marked as from an earlier resume, until a run scores those jobs again. The Health page's AI match block says when the text last changed and how many scores come from each.

### Kept job descriptions

Each time a run scores a job, by `AI_MATCH_JOBS` or `AI_MATCH_COMPANY_SITE_JOBS`, it keeps the job's description, as text, in `data/job-descriptions/<site>/`. Each job has one file, `j-<job id>.json` (or `h-` and a hash, for a job id that cannot name a file as it is), holding the job's title, company, and link, the time of the score, and the description cut at 20,000 characters. A job scored again has its file written again; a job whose stored score is reused keeps the file it has. The dashboard's detail panel shows the text under Job description. A run scores one posting of an opening, so a newer posting of it has no file of its own: its panel shows the file of the posting its score came from, and says so (see Application details).

The files stay on this computer. What goes to the AI is the description with its email addresses and phone numbers replaced, as for every score, and the detail panel shows them as `[email]` and `[phone]`. A description that cannot be kept (a full disk, say) is one warning, and the score and the run go on. `AI_MATCH_KEEP_DESCRIPTIONS=false` keeps no more; the files kept already stay until you delete them, and only the detail panel reads them.

A file holds at most 20,000 characters of description and a few lines about the job: about 20 KB at most for a description in plain English, and less for a shorter one. So 1,000 scored jobs take at most about 20 MB.

## All settings

Every line of `.env`. A line that is left out, or left empty, takes its default.

Every command reads them as it starts, and refuses a value it cannot use with `Invalid configuration:` and the line's name. A yes-or-no line takes `true` or `false`, in lower case. A number line takes a whole number, 0 or more, unless its row says otherwise (`NAUKRI_SALARY_MIN_LPA` and `AI_MIN_CONFIDENCE` take fractions); a list takes its values separated by commas, except `LINKEDIN_POST_SEARCHES`, which takes semicolons, since a search may hold commas. Two pauses given as a pair (`MIN_DELAY_MS` and `MAX_DELAY_MS`, and the `NAUKRI_STEP_DELAY_`, `INDEED_`, `WELLFOUND_`, `LINKEDIN_`, and `EMAIL_` pairs) need the first no larger than the second. The dashboard reads them when it starts, so restart it after a change (the two `GMAIL_` lines aside).

| Setting | Default | What it does |
| --- | --- | --- |
| `NAUKRI_KEYWORDS` | none, required | The job titles to search for, separated by commas. Required for a Naukri run while `search` is in `NAUKRI_SOURCES`; the other commands do not need it. |
| `NAUKRI_LOCATIONS` | any | Cities, and `remote`, separated by commas. |
| `NAUKRI_EXPERIENCE_YEARS` | any | Your years of experience, a whole number, for Naukri's experience filter. |
| `NAUKRI_SALARY_MIN_LPA` | none | Optional. The lowest yearly salary in lakhs, for Naukri's salary filter. Any number, a fraction such as 4.5 included. |
| `NAUKRI_JOB_AGE_DAYS` | any | Only jobs posted within this many days. |
| `NAUKRI_MAX_PAGES` | 3 | Result pages read for each keyword, 20 jobs to a page. |
| `NAUKRI_EXCLUDE_TITLE_KEYWORDS` | none | Skip jobs whose title has one of these words. |
| `NAUKRI_REQUIRE_TITLE_KEYWORDS` | none | When set, skip jobs whose title has none of these words. |
| `NAUKRI_EXCLUDE_COMPANIES` | none | Skip jobs at companies whose name has one of these words. |
| `NAUKRI_SOURCES` | `nvites,recommended,search` | Where a Naukri run takes its jobs from, in this order: `nvites` (the jobs recruiters invited you to apply to, from your Naukri inbox), `recommended` (Naukri's Recommended jobs page), and `search` (the keyword search). Leave one out to skip it. Invites and recommended jobs keep to `NAUKRI_LOCATIONS` and `NAUKRI_EXPERIENCE_YEARS`; `NAUKRI_SALARY_MIN_LPA` is the keyword search's alone. |
| `NAUKRI_EMAIL`, `NAUKRI_PASSWORD` | none | Optional. The login step tries Naukri's login form with them once before it asks you. |
| `INDEED_DOMAIN` | `in.indeed.com` | The Indeed site of your account. |
| `INDEED_KEYWORDS` | none, required for Indeed | The job titles to search for on Indeed, separated by commas. Indeed's own: it never takes `NAUKRI_KEYWORDS`. |
| `INDEED_LOCATIONS` | any | Cities, and `remote`, for Indeed's search. Indeed searches one place at a time. |
| `INDEED_JOB_AGE_DAYS` | any | Only Indeed jobs posted within this many days. Indeed offers 1, 3, 7, and 14 days; other values up to 14 round up to the next, and a value above 14 searches Indeed with no age filter at all. |
| `INDEED_MAX_PAGES` | 3 | Result pages read for each keyword and place on Indeed. |
| `INDEED_EXCLUDE_TITLE_KEYWORDS`, `INDEED_REQUIRE_TITLE_KEYWORDS`, `INDEED_EXCLUDE_COMPANIES` | none | As on Naukri, for Indeed's jobs only. Each site's lines are its own: an empty one excludes nothing, whatever the `NAUKRI_*` lines say. |
| `INDEED_LIST_COMPANY_SITE_JOBS` | true | `true` lists the Indeed jobs that apply on the company's own site on the Skipped page, once each, with their link; `false` leaves them out. Only "Easily apply" jobs are applied to either way. |
| `INDEED_DRY_RUN` | true | Indeed stays in dry run until this is `false`, whatever `DRY_RUN` says. Indeed is dry when either line says so. |
| `INDEED_MAX_APPLICATIONS_PER_RUN` | 10 | An Indeed run stops after this many applications. |
| `INDEED_MAX_APPLICATIONS_PER_DAY` | 25 | At most this many Indeed applications go out in one day, India time. Indeed's own limit is unknown, so this starts low. |
| `INDEED_MIN_DELAY_MS`, `INDEED_MAX_DELAY_MS` | 8000, 20000 | The random pause between two Indeed jobs, in milliseconds. |
| `INDEED_STEP_DELAY_MIN_MS`, `INDEED_STEP_DELAY_MAX_MS` | 3000, 8000 | The random pause before each button press in Indeed's form (Apply now, Continue, Apply anyway, Submit), and before Indeed's "Apply on company site", in milliseconds; a short pause fixed in the program comes before smaller moves (see Random pauses). |
| `INDEED_CAPTCHA_WAIT_SECONDS` | 300 | How long a run waits for you to tick Indeed's "I'm not a robot" box above Submit; the tool then presses Submit. Unticked in that time, the job is left unsent for a later run, and the next box in the run stops it. `0` skips such a job without waiting, and the next box stops the run. A headless run never waits. |
| `WELLFOUND_SORT` | `most_recent` | The order of wellfound.com/jobs the tool reads: `most_recent` (newest first), `recommended` (Wellfound's own pick for you), or `last_active` (startups active most recently). Set each time the list loads, since Wellfound does not keep it. |
| `WELLFOUND_MAX_PAGES` | 10 | How many loads of wellfound.com/jobs are read: the first, then one per scroll for more, about 14 startups each; 1 or more. The search itself (role, place, skills, experience, remote) is the one you set on that page; Wellfound has no keyword line here. |
| `WELLFOUND_JOB_AGE_DAYS` | any | Wellfound jobs posted longer ago than this are left out. |
| `WELLFOUND_MAX_YEARS_REQUIRED` | your years | Wellfound jobs asking more years of experience than this are skipped as `too_senior`, read in each job's popup. Empty uses your own years, from the resume text or the profile. |
| `WELLFOUND_JOB_TYPES` | `full-time,contract` | The Wellfound job types kept. Internships (`internship`) and co-founder posts (`cofounder`) are left out unless listed. |
| `WELLFOUND_REMOTE_PLACES` | any place | Empty applies to remote Wellfound jobs wherever they hire. Name places (such as `India, Worldwide`) and a remote job is kept only when one of the places it accepts names one of them, or it names none. |
| `WELLFOUND_EXCLUDE_TITLE_KEYWORDS`, `WELLFOUND_REQUIRE_TITLE_KEYWORDS`, `WELLFOUND_EXCLUDE_COMPANIES` | none | As on Naukri, for Wellfound's jobs only. An empty one excludes nothing, whatever the other sites' lines say. |
| `WELLFOUND_DRY_RUN` | true | Wellfound stays in dry run until this is `false`, whatever `DRY_RUN` says. Wellfound is dry when either line says so. |
| `WELLFOUND_MAX_APPLICATIONS_PER_RUN` | 10 | A Wellfound run stops after this many applications. |
| `WELLFOUND_MAX_APPLICATIONS_PER_DAY` | 20 | At most this many Wellfound applications go out in one day, India time. Wellfound's own limit is unknown, so this starts low. |
| `WELLFOUND_MIN_DELAY_MS`, `WELLFOUND_MAX_DELAY_MS` | 10000, 25000 | The random pause between two Wellfound jobs, in milliseconds. |
| `WELLFOUND_STEP_DELAY_MIN_MS`, `WELLFOUND_STEP_DELAY_MAX_MS` | 3000, 8000 | The random pause before each button press on Wellfound (Learn more, and the form's Apply), in milliseconds; a short pause fixed in the program comes before smaller moves (see Random pauses). |
| `MAX_APPLICATIONS_PER_RUN` | 20 | A Naukri run stops after this many applications. |
| `MAX_APPLICATIONS_PER_COMPANY` | 2 | At most this many applications go to one company, across all runs, counted for each site on its own; 1 or more. |
| `NAUKRI_MAX_APPLICATIONS_PER_DAY` | 50 | At most this many Naukri applications go out in one day, India time, across all runs. Naukri's own limit is 50. |
| `DRY_RUN` | false | `true` applies to nothing, on any site. `.env.example` sets it to `true` for your first runs, so keep the line. |
| `HEADLESS` | false | Keep `false`. Naukri blocks a hidden browser, and a hidden Chrome names itself `HeadlessChrome` to every site, which nothing in the tool hides. |
| `GUESS_UNKNOWN_ANSWERS` | true | Guess a question that nothing else can answer, instead of asking you. |
| `PAUSE_ON_UNKNOWN_QUESTION` | true | With guessing off, ask you at the terminal. With both off, the job is marked failed. |
| `MIN_DELAY_MS`, `MAX_DELAY_MS` | 4000, 12000 | The random pause between two Naukri jobs, in milliseconds. |
| `NAUKRI_STEP_DELAY_MIN_MS`, `NAUKRI_STEP_DELAY_MAX_MS` | 3000, 8000 | The random pause before each press on Naukri (Apply, the questionnaire's Save or Send, "Apply on company site", and the refresh's Save), in milliseconds. |
| `MAX_CONSECUTIVE_FAILURES` | 5 | A run stops after this many failed jobs in a row. |
| `SYNC_AFTER_RUN` | true | A live run ends by syncing that site's statuses. |
| `OPEN_COMPANY_SITE_JOBS` | naukri,wellfound | The sites on which a live run, after its applications, opens each company-site job it met and presses the site's own "Apply on company site" once per opening (see During a run). Your exclusions and `MAX_APPLICATIONS_PER_COMPANY` apply to these presses too. On Naukri each press is an application in its list and counts toward its 50 a day, Naukri then lists the job as applied, and Naukri follows the company. On Indeed the press does not mark the job applied (seen 2026-11-08), and Indeed may charge the employer for it, so Indeed is left out unless you add it. On a site in `AI_MATCH_COMPANY_SITE_JOBS`, only an opening scored at or above `AI_MATCH_MIN_SCORE` is pressed. `none` turns it off for every site. |
| `NAUKRI_REFRESH_HEADLINE` | true | `true` lets `npm run refresh` add a full stop to the end of your Naukri resume headline, or take away the one it added, so Naukri records your profile as updated. `false` only opens the profile and reads its figures. |
| `REFRESH_SITES` | `naukri,indeed,wellfound` | The sites `npm run refresh` covers. |
| `REFRESH_SCHEDULE_FROM`, `REFRESH_SCHEDULE_TO` | 09:00, 12:00 | The first and the last scheduled refresh of each day, on this computer's clock, as HH:MM. Run `npm run refresh:schedule` again after changing them. |
| `REFRESH_SCHEDULE_EVERY_MINUTES` | 30 | The minutes between two scheduled refreshes, 5 or more. |
| `LINKEDIN_POST_SEARCHES` | none | The LinkedIn post searches `npm run posts` reads, separated by semicolons, since a search may hold commas (`hiring react developer; frontend developer email your resume`). `npm run posts` needs at least one; the other commands do not need it. |
| `LINKEDIN_POST_DATE` | `past-24h` | LinkedIn's date filter for those searches: `past-24h`, `past-week`, or `past-month`. |
| `LINKEDIN_POST_MAX_PER_SEARCH` | 20 | New LinkedIn posts read for each search; 1 or more. A post already judged from your current resume text is passed over and does not count. |
| `LINKEDIN_POST_MAX_PER_RUN` | 40 | New LinkedIn posts read in one run, and so the most posts one run sends to the AI (two requests for a post at worst); 1 or more. |
| `LINKEDIN_POST_MIN_WORDS` | 15 | A LinkedIn post with fewer words than this is kept but not scored (unscored, with no AI request), unless it holds an email address: a post with an address is read whatever its length. |
| `LINKEDIN_POST_MIN_SCORE` | `AI_MATCH_MIN_SCORE` | The lowest score, a whole number from 0 to 100, an opening in a LinkedIn post needs before its address goes to the Emails page. |
| `LINKEDIN_POST_LOCATIONS` | the places of `NAUKRI_LOCATIONS` | Where you can work, separated by commas: an opening in a LinkedIn post that is remote, names no place, or names one of these fits; one onsite or hybrid elsewhere does not. `any` lets every place fit, and so does an empty line while `NAUKRI_LOCATIONS` names no place; `any` listed together with places is refused. |
| `LINKEDIN_POST_SEND_EMAILS` | false | `true` has `npm run posts` write and send the emails for the addresses it handed to the Emails page, through the Emails page's own emailing. `false` leaves them waiting on the Emails page. |
| `LINKEDIN_MIN_DELAY_MS`, `LINKEDIN_MAX_DELAY_MS` | 4000, 9000 | The random pause between two LinkedIn posts a run reads (not between scrolls), in milliseconds; the first no larger than the second. See The risk to your LinkedIn account. |
| `LINKEDIN_STEP_DELAY_MIN_MS`, `LINKEDIN_STEP_DELAY_MAX_MS` | 3000, 10000 | The random pause before each press and move on LinkedIn (the three presses of a comment, and each page a run loads), in milliseconds; the first no larger than the second. |
| `LINKEDIN_POST_COMMENTS` | false | `true` has `npm run posts` comment the words a post asks for ("Interested") on a post that asks for a comment and has an opening that fits. Never in a dry run, never twice on one post. `false` makes no comment. LinkedIn publishes no limit on comments, and the figures vendors give are unverified. |
| `LINKEDIN_COMMENT_MAX_PER_RUN`, `LINKEDIN_COMMENT_MAX_PER_DAY` | 5, 10 | The most comments one run makes, and the most in one day, India time; 0 or more. |
| `DATA_DIR` | `./data` | Where the tool keeps its records and the saved login. |
| `LOG_LEVEL` | info | `debug`, `info`, `warn`, or `error`. `debug` adds detail, such as the question part of each AI prompt. `warn` and `error` show less. |
| `AI_PROVIDERS` | groq | The AI services to try, in order, or `none`. |
| `AI_<NAME>_API_KEY`, `AI_<NAME>_MODEL` | none | The key and model of each listed service, for example `AI_GROQ_API_KEY` and `AI_GROQ_MODEL`. |
| `AI_<NAME>_BASE_URL` | known for groq, gemini, openrouter, nvidia, cerebras, mistral, and huggingface; built from `AI_CLOUDFLARE_ACCOUNT_ID` for cloudflare | The web address of a service the tool does not know. |
| `AI_CLOUDFLARE_ACCOUNT_ID` | none | Your Cloudflare account ID, needed when `AI_PROVIDERS` lists `cloudflare`: Cloudflare's address names your account. `AI_CLOUDFLARE_BASE_URL`, a full address, takes its place when set. |
| `AI_MIN_CONFIDENCE` | 0.6 | A decimal from 0 to 1 (60 is refused). An AI answer less sure than this is not trusted: it is used as a guess (with `AI_GUESS_WHEN_UNSURE=true`) or not at all. |
| `AI_GUESS_WHEN_UNSURE` | true | `true` uses the AI's best guess when it is not sure of an answer or cannot give a valid one, and applies anyway, so no job is dropped for a question; with no AI provider answering, the plain guess answers, whatever `GUESS_UNKNOWN_ANSWERS` says. `false` drops an unsure AI answer, and the question goes on to the plain guess or to you. |
| `AI_MATCH_JOBS` | false | `true` scores each job's description against your resume, 0 to 100, before applying, and skips a job scoring below `AI_MATCH_MIN_SCORE` as `low_match`. Needs an AI provider in `AI_PROVIDERS`. A dry run scores too, so run one first. |
| `AI_MATCH_MIN_SCORE` | 60 | The lowest score, a whole number from 0 to 100, a job may get and still be applied to, and that a company-site opening needs to be pressed on the sites in `AI_MATCH_COMPANY_SITE_JOBS`. 60 keeps the right role with most of its must-haves; use 70 only when you want every must-have met. |
| `AI_MATCH_COMPANY_SITE_JOBS` | none | The sites whose company-site jobs are scored too, comma-separated (`naukri,indeed,wellfound`), or `none`. The AI reads the description the job site shows and nothing is pressed to score it; the job stays skipped as `external_apply`, with its score. On a listed site, a live run presses "Apply on company site" (`OPEN_COMPANY_SITE_JOBS`) only for an opening scoring at or above `AI_MATCH_MIN_SCORE`. Needs an AI provider in `AI_PROVIDERS`, not `AI_MATCH_JOBS`: with a site listed and `AI_PROVIDERS=none`, nothing is scored, and only an opening an earlier run scored at or above the threshold from your current resume text is pressed. See Company-site jobs, under AI match. |
| `AI_MATCH_COMPANY_SITE_MAX_PER_RUN` | 30 | The most company-site jobs one run sends to the AI (a job whose first reply is unusable is asked about once more); the rest wait for a later run, and a stored score costs none. `0` is no limit. |
| `AI_MATCH_KEEP_DESCRIPTIONS` | true | `true` keeps the description of each job a run scores in `data/job-descriptions/<site>/`, one file per job, for the dashboard's detail panel. It stays on this computer. `false` keeps no more; those kept already stay. |
| `AI_TIMEOUT_MS` | 30000 | How long to wait for one AI answer, in milliseconds. |
| `AI_MAX_TOKENS` | 1024 | The longest AI reply, in tokens; 64 or more. |
| `AI_BASE_COOLDOWN_SECONDS`, `AI_MAX_COOLDOWN_SECONDS` | 60, 86400 | How long a service rests after a rate limit: doubling each time, up to the maximum, unless the service asks for another time. A used-up quota rests the maximum (see AI answers). |
| `PROFILE_PATH` | `./profile/profile.yaml` | Your profile and rules. |
| `RESUME_PATH` | `./profile/resume.txt` | Your resume text for the AI. |
| `DASHBOARD_PORT` | 3000 | The dashboard's port. |
| `GMAIL_ADDRESS` | none | The Gmail address the Emails page sends from. Refused when it is not an email address. |
| `GMAIL_APP_PASSWORD` | none | An app password for that account, made at myaccount.google.com/apppasswords with 2-Step Verification on. Never shown by the tool. |
| `EMAIL_RESUME_DIR` | `./profile/resume-pdf` | The folder holding the one resume PDF attached to every email. |
| `EMAIL_MAX_PER_DAY` | 20 | At most this many emails a day from the Emails page, India time. Gmail blocks sending past 500 a day. |
| `EMAIL_MIN_DELAY_MS`, `EMAIL_MAX_DELAY_MS` | 60000, 120000 | The random pause between two emails, in milliseconds. |
| `EMAIL_TEMPLATE_PATH` | `./profile/email-template.txt` | Your own email for the addresses you add by hand on the Emails page, and for the addresses found in job descriptions when the AI cannot be used or no AI provider answers, written with no AI (see Your email template). Copy `profile/email-template.example.txt` there, or write it on the Emails page with Edit template, which saves it to this file and keeps the one it replaces as `<file>.previous`. It is read each time you press Write emails. |

## Commands

| Command | What it does |
| --- | --- |
| `npm run check-login` | Opens the browser so you can log in to Naukri once. The login is saved for later runs. No AI keys are needed. |
| `npm run browser` | Opens Chrome on the tool's saved Naukri profile as a normal browser, with nothing driving it, so you can use it yourself: look at a job or your profile, or sign in to Google, which can refuse the tool's own windows. It offers sites Indian English, as the runs do. Whatever you log in to there is kept for the runs. Close the window to finish. Do not start it while `apply` or `sync` is running, because they use the same saved browser. `npm run browser:indeed` and `npm run browser:wellfound` open Indeed's and Wellfound's own saved profiles the same way. No AI keys are needed. |
| `npm run test-ai` | Sends one sample question to your AI providers and shows the service that answered, its reply, the answer read from it, and the prompt's tokens and how many of them came from the provider's cache (see AI answers). Then it lists each provider's calls, successes, rate limits, failures, and rest (`cooldownUntil`), and whether it is left out (`disabled`). With `AI_PROVIDERS=none` it says there is nothing to test and ends with exit code 1. |
| `npm run test-match -- path/to/job.txt` | Scores your resume text against a job description in a text file, without a browser, and says whether a run would apply at the current `AI_MATCH_MIN_SCORE`. The first line of the file is the title, with ` at <company>` after it when you have one; the rest is the description. It prints the service, the score, the AI's one-line summary, what your resume meets (`Met`) and misses (`Gaps`), and the verdict. Nothing is stored. With no file named, it says what to give it; with no AI provider, or no usable score, it says so and ends with exit code 1. |
| `npm run apply` | Searches Naukri and applies to matching jobs, up to the limits in `.env`. The same as `npm run apply:naukri`. |
| `npm run apply:naukri`, `npm run apply:indeed`, `npm run apply:wellfound` | One run for one site. A second run of a site that is already going is refused with a line that names the run. The long form is `npm run apply -- --portal indeed`. See Applying on Indeed and Applying on Wellfound. |
| `npm run apply:all` | Starts every site's run at once, each in a window of its own. See Running every site at once. |
| `npm run check-login:indeed`, `npm run check-login:wellfound` | Opens the site's own saved profile and checks its login, asking you to log in in the window when there is none. |
| `npm run posts` | Reads the newest LinkedIn posts for each search in `LINKEDIN_POST_SEARCHES` (it refuses to start with none), scores the openings of the job posts against your resume with the AI, keeps every post for the Posts page, and hands the addresses of the openings that fit and name one to the Emails page. It only scrolls the results, and never applies, likes, follows, connects, or messages; its one write is the comment a post asks for ("Interested"), pressed through the post's Comment button, its box, and its send button, only with `LINKEDIN_POST_COMMENTS=true`, on a post that asks for one and has an opening that fits, within `LINKEDIN_COMMENT_MAX_PER_RUN` and `LINKEDIN_COMMENT_MAX_PER_DAY`, and never twice on one post. With `DRY_RUN=true` it hands over nothing and comments on nothing; with `LINKEDIN_POST_SEND_EMAILS=true` it writes and sends the emails for the addresses it handed over. It never asks for a login: with none, or a check showing, at its start, it prints one line naming `npm run check-login:linkedin`. It ends with exit code 1 when LinkedIn showed a login page or a check (at the start or in the middle), or led the browser away from the posts search, when a page could not be reached, when a posts run is already going, or when it could not start (see What a run prints, and how it stops). LinkedIn is a source of posts, not a site the tool applies on. See LinkedIn posts, and its section on the risk to your account first. |
| `npm run check-login:linkedin` | The long form is `npm run check-login -- --portal linkedin`. Opens LinkedIn's own saved profile (`data/linkedin/browser-profile/`) at your feed and checks its login, asking you to log in in the window, and press Enter in the terminal, when there is none (`LinkedIn session is valid.`, or `Logged in. The session is saved in the browser profile for future runs.`). It never asks for or types a password. `npm run posts` uses that login. No AI keys are needed. |
| `npm run browser:linkedin` | The long form is `npm run browser -- --portal linkedin`. Opens Chrome on LinkedIn's own saved profile, at your feed, as a normal browser with nothing driving it, as `npm run browser` does for Naukri. Whatever you log in to there is kept for `npm run posts`. Do not start it while a posts run, `check-login:linkedin`, or `spike:linkedin` is going, because they use the same saved browser; and keep your own LinkedIn browsing to this window, never alongside a run. No AI keys are needed. |
| `npm run sync` | Pulls Naukri's own status for every application you made: viewed, shortlisted, and so on, plus how often your profile appears in recruiter searches. A browser window opens for a few seconds. Runs by itself at the end of each live `apply` unless `SYNC_AFTER_RUN=false`. No AI keys are needed. |
| `npm run sync:indeed` | Pulls Indeed's status for every application from its My jobs page: Applied, Application viewed, Employer reached out, Interviewing, Not selected by employer, Offer received, Hired. Indeed gives no dates, so each status is dated by the sync that first saw it. Runs by itself at the end of each live `apply:indeed` unless `SYNC_AFTER_RUN=false`. |
| `npm run sync:wellfound` | Pulls Wellfound's status for every application from its applications page: Pending (the company has not decided; Wellfound lets an application expire after two weeks without one), Accepted (the company wants to go on with screening), or Rejected (what Wellfound's help calls Not Accepted: the company decided not to include you). Wellfound gives the time each application went out, so an application counts on that day; a later status is dated by the sync that first saw it. Nothing on the page is clicked, and applications you archived on Wellfound (its Archived tab) are not read. Runs by itself at the end of each live `apply:wellfound` unless `SYNC_AFTER_RUN=false`. |
| `npm run dashboard` | Serves the dashboard at `http://127.0.0.1:3000`. The port is `DASHBOARD_PORT` (default 3000). No AI keys are needed. |
| `npm run refresh` | Refreshes your profile on every site in `REFRESH_SITES`, so recruiters find you sooner. See Keeping your profiles fresh for recruiters. No AI keys are needed. |
| `npm run refresh:naukri`, `npm run refresh:indeed`, `npm run refresh:wellfound` | Refreshes one site's profile. |
| `npm run refresh:schedule`, `npm run refresh:unschedule` | Registers, or removes, the Windows task that runs `npm run refresh` every morning. `refresh:schedule` prints when the task runs, its next run, and where its output goes; running it again replaces the task. `refresh:unschedule` says whether there was a task to remove. On macOS or Linux, the first prints cron lines and the second says to remove them with `crontab -e`. |
| `npm run spike:naukri` | Saves copies of Naukri pages to `data/fixtures-raw/` so you can inspect them when Naukri changes its pages. See When a site changes its pages. |
| `npm run spike:indeed` | Saves copies of Indeed's pages to `data/indeed/study/`, one step at a time (`-- login`, `-- search`, and so on), for the study of Indeed's pages. See When a site changes its pages. |
| `npm run spike:linkedin` | Saves masked copies of LinkedIn's pages to `data/linkedin/study/`, one step at a time, each in a folder of its own, for the study of LinkedIn's pages: `-- login` (your feed) and `-- search "<words>" [past-24h\|past-week\|past-month]` (one posts search, scrolled twice, and nothing else done to it). It opens LinkedIn's saved profile, asks you in the window to log in or pass a check when it must, and prints only what the page is made of (how many posts and which parts of them were found, and the lengths of the first three posts' parts), never a post's text, a name, or an address. See When a site changes its pages. No AI keys are needed. |
| `npm run typecheck` | Checks the project's code for mistakes without running it. It prints its own command line and, when all is well, nothing else; step 1 of Setup uses it as its check. |

A command with a `:<site>` form also takes `-- --portal <site>` in its place (`npm run sync -- --portal indeed` is `npm run sync:indeed`); an unknown command, site, or argument is refused with a line that says so (an unknown command with the list of commands). A command that ends with an error prints it and ends with exit code 1.

Each run is for one site. Naukri, Indeed, and Wellfound can run at the same time, in three terminals or with `npm run apply:all`, because each site has its own saved browser profile; the records, the saved answers, and the AI state are shared, so a question answered on one site is reused on the others.

`npm run sync` uses the login that `npm run check-login` saved. If that login has expired, it asks you to log in in the browser window and then press Enter in the terminal. Keep `HEADLESS=false`, because Naukri refuses a hidden browser. Do not start a sync while `npm run apply` is running, because both use the same saved browser. A sync takes longer when there are many new or changed applications, because it reads the details of each one, about one second apart. At the end it prints how many applications Naukri knows about and which statuses changed since the last sync. The Dashboard section below describes the Sync button, which does the same thing.

## The browser window

Every run, sync, and login check opens the Google Chrome installed on the computer, maximized, on the site's saved profile, in the light theme, on India time, offering sites Indian English (`en-IN`) first. A program drives that window, and Chrome as Playwright normally starts it shows sites as much: it says so in `navigator.webdriver`, its DevTools connection can be noticed by a page's scripts, and it runs with switches no everyday Chrome has. The tool keeps the main signs out of the sites' sight:

- `navigator.webdriver` reads `false`, as in any Chrome, in pages and their frames.
- Playwright is installed as the rebrowser build (`rebrowser-playwright`, under the name `playwright`, see `package.json`), which drives Chrome without the DevTools calls that pages can detect. If the terminal says `Playwright is installed as "playwright"`, run `npm install`.
- Chrome blocks popups that open without a click, rate-limits history updates, and loads extensions and its own components (Google's speech voices among them), as it does for you. An extension you add to a saved profile in `npm run browser` therefore loads in the runs too.
- The page and its workers say `en-IN,en`, and the `Accept-Language` header `en-IN,en;q=0.9`, from Chrome's own language switches, as in a Chrome set to Indian English. Chrome's menus, and the dates and numbers a page formats by itself, follow British English (Chrome has no Indian English of its own), so a page shows 100,000 where Indian English would show 1,00,000.
- No bar under the address bar says anything about the browser. The window opens with one tab, the run's own.

Some signs remain. The tool reads some pages by running its own code in them, which a site that watches its own page code closely can notice; the page always thinks it has the focus, even with the window behind others; and timers keep full speed in the background. Bot checks also weigh how fast and how often a visitor acts, which is why the runs pause between steps and keep to their limits. None of this changes what the tool does on a site: it still never solves or ticks a check itself. `HEADLESS=true` gives itself away regardless: a hidden Chrome names itself `HeadlessChrome`. `npm run browser` opens the same profile with nothing driving it, for anything that refuses the runs' window.

**Random pauses.** A person does not press a button the moment a page is ready, so the runs wait a random time before they act, on every site:

- Between two jobs, the pause of the site's own pair: `MIN_DELAY_MS` and `MAX_DELAY_MS` (Naukri), `INDEED_MIN_DELAY_MS` and `INDEED_MAX_DELAY_MS`, `WELLFOUND_MIN_DELAY_MS` and `WELLFOUND_MAX_DELAY_MS`, `LINKEDIN_MIN_DELAY_MS` and `LINKEDIN_MAX_DELAY_MS` (between posts).
- Before each press that sends something or moves to another page, the site's step pace: `NAUKRI_STEP_DELAY_MIN_MS` and `_MAX_MS` (Apply, each question's Save or Send, "Apply on company site", the refresh's Save), `INDEED_STEP_DELAY_*`, `WELLFOUND_STEP_DELAY_*`, and `LINKEDIN_STEP_DELAY_*`. A dry run waits for no press it will not make.
- Before a smaller move, a short pause of 0.8 to 3 seconds that is fixed in the program and has no setting: a scroll, choosing an option, filling a field, closing a popup, picking a sort, pressing "Show more", opening the next page of a search, and opening each invited job's page on Naukri.
- While typing in a box, 35 to 95 milliseconds between two characters, one speed for each box, so a box is typed at the speed of a person.
- Between Naukri's sync calls, one second and up to 2 seconds more, drawn again for each call.

The pauses come before the move, and the checks that the move depends on (the profile refresh's check of its headline box, for one) are made after the pause, so a pause never makes a check stale.

## During a run

- When the AI is not sure of an answer (its confidence is below `AI_MIN_CONFIDENCE`), or cannot give a valid one, the tool uses the AI's own best guess and applies anyway, so no job is dropped for a question it cannot answer. This is `AI_GUESS_WHEN_UNSURE=true`, the default. The AI's guess comes from your resume and the job, so it is far better than the plain guess below; but for a fact the AI cannot know about you, such as your date of birth or a document number, it is still a guess. Write a rule for each such question in `profile/profile.yaml` (the Answers page lists them under Needs a rule). With `AI_GUESS_WHEN_UNSURE=true`, a question no AI provider answers at all (every one down or cooling down) gets the plain guess below, even with `GUESS_UNKNOWN_ANSWERS=false`. Set `AI_GUESS_WHEN_UNSURE=false` to drop an unsure AI answer instead.
- If your profile, your saved answers, and the AI providers cannot answer a question, the tool guesses, so a run never stops to wait for you. This is `GUESS_UNKNOWN_ANSWERS=true`, the default. A choice question gets one option picked at random. A text box gets "Yes". A box that asks for a number gets your total years of experience from your resume text or profile, unless the question is a yes-or-no question, which gets "Yes". A date box gets today's date.
- A guessed answer is marked Guess on the dashboard, and its question is listed on the Answers page under Needs a rule, so you can write the answer you want as a rule. A later run never reuses a guess: it asks the AI again first.
- To be asked in the terminal instead, set `GUESS_UNKNOWN_ANSWERS=false` and `AI_GUESS_WHEN_UNSURE=false`. The terminal then asks you, as long as `PAUSE_ON_UNKNOWN_QUESTION=true` (the default). Type an option number or text. Type `s` to skip this job, or `q` to stop after this job. With both set to false, a job with a question nothing can answer is marked failed.
- Each answered question prints one line saying what was answered and where the answer came from: a profile rule, an answer saved from an earlier run (the same question wording, type, and options; Typed answers says which saved answers the AI is asked for again first), an AI provider with its model and confidence, the AI's best guess when it was not sure, a plain guess, or you. With `LOG_LEVEL=debug` the log also shows the question part of the prompt sent to the AI and the raw reply; your profile is never printed.
- A run's first lines say what it will do: how questions are answered, the AI match and company-site score lines below, which file the AI reads about you, and one line such as `run 20261101-140156: Naukri, live, cap 20, daily limit 50 with 13 made today, 240 jobs already applied or left with an unknown outcome`. Each job then has its lines, ending `applied:`, `skipped:` with the reason, or `failed:` with the reason. The run ends with `Run <id>: applied 1, skipped 3, failed 0` (`(dry run)` after the id for a dry run), `Stopped:` and why, when it stopped early (see Why a run stopped), and where the records are.
- Ctrl+C finishes the current job, writes its record, and exits.
- A live run ends with a sync of its site (see `npm run sync`, `npm run sync:indeed`, and `npm run sync:wellfound`) while the browser is still open, so the window stays open a few seconds longer. A dry run, a run you stop with Ctrl+C, a run that ends with an error, and `SYNC_AFTER_RUN=false` skip it. If the sync fails, your applications are already recorded. The log says the sync failed and names the command that runs it again.
- A failed job normally leaves a screenshot in `data/screenshots/`, and its record names the file. If the browser cannot take the screenshot, the record has none.
- A Naukri run takes its jobs from three places, in the order `NAUKRI_SOURCES` names them: the jobs recruiters invited you to apply to (NVites, in your Naukri inbox), the jobs on Naukri's Recommended jobs page, then the keyword search. A job met twice is taken once. Invites you have applied to already are left out. While the invites are read, each invited job's page is opened once for its company, which the invite does not name, so your company exclusions and the company limit apply to invites as to every job; an invite whose page does not name its company is left for a later run. The recommended jobs keep to `NAUKRI_JOB_AGE_DAYS`, and both keep to `NAUKRI_LOCATIONS` and `NAUKRI_EXPERIENCE_YEARS`, read from each job's own place and experience range (a job that names neither is kept); `NAUKRI_SALARY_MIN_LPA` applies to the keyword search alone. Everything else applies to them as to searched jobs: your title exclusions, AI match, and the daily limit. The log counts each source's jobs, for example `naukri: recruiter invites: 9 jobs to consider`.
- Only jobs applied to on Naukri itself are tried. Naukri's search reply says which jobs send you to the company's own site, and those are left out before their pages are visited; any that slip through are skipped as `external_apply` on their page. Each such job is recorded once, the first time it is seen, so the dashboard's Skipped page lists it with its link and you can apply yourself.
- With its site in `AI_MATCH_COMPANY_SITE_JOBS`, a run scores the company-site jobs it meets (see Company-site jobs, under AI match). Its first lines say `company-site jobs are scored on Naukri, up to 30 a run (AI_MATCH_COMPANY_SITE_MAX_PER_RUN)`; with `AI_MATCH_JOBS` off and some of the site's stored scores made from an earlier resume text, the line ends `; 2 scores from an earlier resume text are not reused` (with `AI_MATCH_JOBS` on, the AI match line counts them). With `AI_PROVIDERS=none` the first lines warn `company-site jobs cannot be scored on Naukri: AI_PROVIDERS lists no provider, so only an opening an earlier run scored at or above 60 is opened on its company site (AI_MATCH_COMPANY_SITE_JOBS)` instead, with your `AI_MATCH_MIN_SCORE` in place of 60. Each new score prints a line such as `match 64 of 100 for <title> at <company> (groq), a company-site job: <one sentence>`. Once the applications are done, the run reads the pages of the company-site jobs its search left out, and one line counts them, for example `company-site jobs on Naukri: scored 3, 0 could not be read or scored, 12 wait for a later run`. A warning says why when the scoring ends early: no AI provider could score a job, three jobs in a row gave no description or no score, or the site needs you. The presses below then go by the score, and one line counts the openings not pressed: `5 company-site jobs are not opened on Naukri: 2 scored below 60, 3 have no score yet`.
- Once a live run's applications are done, it also opens each company-site job it met on the job site itself and presses that site's own "Apply on company site" button once, then closes the company's page without touching it (`OPEN_COMPANY_SITE_JOBS`: Naukri and Wellfound unless you change it). Naukri then lists the job as applied, so its later searches show it as applied, and its job page shows only Applied from then on: the address of the company's page that opened is kept, and the Skipped page links to it, so you can still apply there. One posting is pressed per opening: Naukri lists one opening many times, once per city and experience band, and the tool counts them as one.
  - On Naukri each press is an application in Naukri's own list: it counts toward Naukri's 50 a day and toward `MAX_APPLICATIONS_PER_COMPANY`, and Naukri also follows the company for you. The presses come after the run's applications and stop at the day's limit, or when Naukri shows its refusal message; a company at its limit is passed over, and the rest go on. `MAX_APPLICATIONS_PER_RUN=0` still presses them.
  - Jobs your exclusions leave out (`*_EXCLUDE_COMPANIES`, `*_EXCLUDE_TITLE_KEYWORDS`, `*_REQUIRE_TITLE_KEYWORDS`) are never pressed, nor is an opening you marked applied on the Skipped page.
  - Each press waits the site's step pace first (`NAUKRI_STEP_DELAY_MIN_MS` and `NAUKRI_STEP_DELAY_MAX_MS` on Naukri; see Random pauses, under The browser window). Three failed presses in a row stop them for the run. A run stopped by Ctrl+C, a stop, or an error presses none, and a dry run presses nothing and says how many it would have pressed. A job not pressed is left for a later run whose search meets it again.
  - Every press is kept in `data/company-site-opens.jsonl`.
- A job you marked as applied on the Skipped page is never applied to by the tool.
- With `AI_MATCH_JOBS=true`, a job scoring below `AI_MATCH_MIN_SCORE` is skipped as `low_match` with its score. A job that cannot be scored is skipped as `match_unscored` and left for a later run: the site gave no description, the AI gave no usable reply, or no AI provider could score it. Three unscored jobs in a row stop the run, because the site's description may have moved or the model gives no usable reply. When no AI provider can score at all, the run waits out a cooldown of up to 90 seconds if one ends in that time and otherwise stops, as it does when no provider can write Wellfound's notes. A low-match job's description still feeds the Links and Emails pages, as every job's does.
- At most `MAX_APPLICATIONS_PER_COMPANY` applications (default 2) go to one company across all your runs (the record file is counted at start-up); that company's other postings are skipped as `company_cap`.
- Naukri takes at most 50 applications a day from one account, and the ones you make by hand count too. After the 50th, every Apply, in the tool or in your own browser, gets "There was an error while processing your request, please try again later" until midnight, India time. So a run stops with `daily limit of 50 reached` once the record file shows `NAUKRI_MAX_APPLICATIONS_PER_DAY` applications (default 50) for the day, counting the company-site jobs the tool opened on Naukri that day (see `OPEN_COMPANY_SITE_JOBS`), since Naukri counts those too. If Naukri refuses two applications in a row anyway, for example because you applied to some jobs by hand that day, the run stops and says so. One refusal alone can be that job's own trouble, so the run goes on after it. A refused job is marked failed as `apply_refused`. Nothing was sent, so a later run tries it again.
- `NAUKRI_REQUIRE_TITLE_KEYWORDS` (optional) keeps a broad search on your stack: a job whose title contains none of those words is skipped as `excluded_title_missing`.
- Radio-button, checkbox, text, and number questions in the application form have been proven on live applications. When the form shows a dropdown or date question, the tool saves a copy of that form to `data/drawer-captures/` so its layout can be checked if the answer is not accepted.

If the tool stops with "Access Denied", Naukri refused the automated browser. This always happens with `HEADLESS=true`, so set `HEADLESS=false` and run again. The login check reads Naukri's own search reply, so a changed page layout does not make the tool think you are logged out when you are not. It looks for a sign-in marker on the page only when that reply cannot be read.

## Dashboard

Run `npm run dashboard` and open the address it prints. It is `http://127.0.0.1:3000` unless you changed `DASHBOARD_PORT`. Press Ctrl+C in the terminal to stop it. The dashboard listens on `127.0.0.1` only, so other devices on your network cannot open it. It needs no AI keys, and it never shows your keys or your logins.

It reads the files in your data folder. It also reads the skills, the current job title, and the first sentence of the summary from `profile/resume.txt`, or from `profile/profile.yaml` when there is no filled resume text, so it can compare them with jobs and with the words recruiters search for. It writes only when you save something of your own, such as a note, a stage, or an address you add or remove on the Emails page, when you press Write emails or Send all there, and when you press Sync; and, as it starts, it marks an email that was being sent when it last stopped as Unknown (see Emailing the addresses on the Emails page). On a new install the pages are empty, and each one says what to do next.

Leave it open during a run. Every 10 seconds it checks for new results and updates the page by itself. While a run is going, the foot of the sidebar shows it as a run card, for example "Naukri" and "3 sent" side by side, with a thin bar under them that fills as the site's live applications today go toward its daily limit (the bar is left out while the limit is not known). Each other site whose run is going at the same time gets a card of its own, in its site's colour, and the Overview's top section says so too.

### Around the pages

- The sidebar lists the thirteen pages in three groups: The hunt (Overview, Applications, Skipped, Pipeline, Companies), Reach out (Emails, Links, Posts), and The tool (Answers, Runs, Visibility, Health, Audit). Each page has its own colour, on its icon in the sidebar; the page you are on is a raised pill with its icon in that colour (in the light theme the pill is a card with a soft shadow). The sidebar sits on the window's backdrop, with no fill of its own, and the page sits on a raised sheet of its own, inset from the window's edges, that scrolls by itself. The number beside Applications is how many applications you have in all. The number beside Skipped is how many skipped jobs are left for you to apply to by hand. The number beside Overview is how many things need your attention. Above the pages, **Search or jump to** opens the command palette (see below). At the foot of the sidebar are a card for each site's run going now (collapsed to the site's short label), when the last sync happened with the Sync button, and three small buttons: the theme, the keyboard shortcuts, and one that collapses the sidebar to icons (the number beside Overview then shows as a dot; in a narrow window the sidebar is always icons).
- Each page opens with its header: its name in a display typeface and, while a detail panel is open, the item it shows (for example the job and company) after it; under the name, one line: today's date and the date range on the Overview ("Sunday 29 November, the last 30 days"), the date range alone ("Last 30 days") on a page that uses it, and nothing on a page that does not; at its right, the page's own controls, the Site switch and the date range, each only on a page that uses it. The header stays at the top while the page scrolls under it.
- The command palette, opened with Ctrl K (Cmd K on a Mac), with Search or jump to, or with `/` on a page that has no search box of its own, is one box for going anywhere and doing anything: type to narrow its **Pages** (each with its `g` shortcut) and **Actions** (sync every site or one, switch the theme, collapse or expand the sidebar, keyboard shortcuts). From two letters on it also lists up to six **Applications** whose title, company, place, or questions hold the words, over all time (Enter opens one's details), and **Search all applications for** the words, which opens Applications with that search over all time. Up and Down move, Enter opens, Esc closes.
- The Site switch in the page header shows every site together (All) or one site alone, as a row of buttons with the number of applications on each: All, Naukri, Indeed, Wellfound. The numbers show once the dashboard has read them, a moment after the page opens. It applies to Overview, Applications, Skipped, Links, Emails, Pipeline, Companies, and Runs, and the numbers in the sidebar follow it. Posts, Answers, Visibility, Health, and Audit do not split by site, so their header has no switch (LinkedIn is not a site of the switch; see LinkedIn posts). Each site has its own colour and short label (N for Naukri in teal, In for Indeed in orange, W for Wellfound in raspberry), used the same way on the switch's dots, and on every row, card, chip, meter, column, and run card, so the sites are told apart at a glance even under All. Wellfound's own red is the dashboard's colour for a failure, so its raspberry is that red turned toward pink.
- The date range in the page header offers 7d, 30d, 90d, All, and Custom, which takes two dates. It starts at the last 30 days. It applies to Overview, Applications, Skipped, Links, Emails, Posts, Companies, Runs, and Audit, and each of those shows which range it is using (Links and Emails go by when a value was first found, Posts by when a run read a post, and Audit by when an AI call was made). Pipeline, Answers, Visibility, and Health do not use it, so their header has none, and their notes say so.
- The Sync button is at the foot of the sidebar. See Sync below.
- The sun or moon button at the foot of the sidebar switches between the dark theme and the light theme. The first time, the dashboard follows your computer's setting. Both themes use the same colours for the same things: purple for what you can press or have chosen (buttons, links, the active filter, the open row), green, amber, red, and blue for how something stands, each site's own colour for its site, and a colour of its own for each page, figure, and card heading. A company's initials in a table, and on a Pipeline card, are tinted in a colour of the company's own, the same on every page, so the rows of one company stand out. In the dark theme the cards have no border and are marked by their lighter surface; in the light theme they have a soft shadow with a faint edge. Titles and figures are set in Bricolage Grotesque and the rest in Plus Jakarta Sans; both are served from the computer the dashboard runs on, so no page asks another site for a font, and their licences (SIL Open Font License 1.1) are beside them in `src/dashboard/public/fonts`.
- The browser remembers your theme, your site, your date range, and how you set up the Applications table: its filters, sort, columns, row height, and rows per page.
- Every page keeps its view in the address: the filters, the sort, the page, the open application, the date range, and the site (`site=indeed`; All is left out). A bookmark or a copied link opens the same view on this computer, and Back and Forward step through the views you have seen.

### Keyboard shortcuts

| Keys | What they do |
| --- | --- |
| Ctrl K (Cmd K on a Mac) | Open the command palette, from anywhere, even while typing in a box. |
| `/` | Go to the page's own search box (on Applications, Skipped, Companies, Links, Emails, and Posts), or open the command palette on a page that has none. |
| `?` | Show the list of shortcuts. The question-mark button at the foot of the sidebar shows it too. |
| `g` then `o`, `a`, `s`, `p`, `c`, `n`, `r`, `v`, or `h` | Go to Overview, Applications, Skipped, Pipeline, Companies, Answers, Runs, Visibility, or Health. |
| `j` and `k` | In a table or on the Pipeline board, move to the next or the previous row or card. |
| Enter | Open the row or card you are on. |
| Esc | Close the detail panel, a menu, or the list of shortcuts. |

None of them but Ctrl K works while you are typing in a box.

### Sync

The Sync button at the foot of the sidebar opens a small menu: Naukri, Indeed, Wellfound, or All sites. Naukri's sync does what `npm run sync` does; Indeed's does what `npm run sync:indeed` does; Wellfound's does what `npm run sync:wellfound` does. Each site's block on the Health page has its own Sync button, and the Visibility page has one for Naukri. A browser window opens for a few seconds for each site and closes by itself; two sites can sync at the same time, since each has its own saved browser. The foot of the sidebar says when the last sync happened, for example "synced 12 min ago", and the Health page says it for each site. When a sync finishes, a message says how many applications the site lists and which statuses changed.

The dashboard will not start a site's sync while a run of that site is going, because both would use its saved browser; a run of another site does not stop it, and the menu marks the site that is busy. If a site's saved login has expired, or the site shows a check, a sync started from the dashboard stops at once and tells you which command to run in a terminal (`npm run check-login`, `npm run check-login:indeed`, or `npm run check-login:wellfound`). Then sync again.

### Overview

The page opens on its top section, in two parts. At its left are a greeting, the day in one sentence (how many applications went out today, how many things need you, and how many recruiter actions the date range holds), a line for each site's run going now, and a meter per site, described below. At its right is the hunt calendar, with three streak tiles under it. In a window narrower than 1100 px the calendar sits under the greeting and the day's words instead of at their right.

The hunt calendar draws the last 26 weeks, one cell for each day, a week to a column with Monday on top, month names over the columns, and Mon, Wed, and Fri at the left. A day's shade (five steps, with a Less to More key under the grid) is its number of applications, counted as Applications per day counts them: applied and unknown outcomes. The four shades above empty are the distinct counts shown, split into quarters, and the highest count is always the darkest, so many days at a daily limit read dark rather than pale. Today is outlined, and the days after today in this week have no cell. Hover over a day, or tab to the grid and move with the arrow keys, and a line at the left of the Less to More key gives its date and count, for example "Sat 7 Nov: 72 applications" (screen readers read the same words from the day itself); press a day (or Enter on it) to open Applications for that one day. The calendar follows the Site switch and ignores the date range, and its cells sweep in once when the page first opens, unless your computer asks for reduced motion. The tiles under it are Current streak (the days in a row, up to today, with at least one application; it stays alive until today ends, so a day with none yet does not break it), Longest streak (over the weeks shown), and Best day (the most applications in one day over the weeks shown, with its date; of days with an equal count, the latest). Weekends count as days.

When something changed since you were last here, a strip under the top section says so: "Since Saturday 22:10" (the date when it is more than six days back), then each of these that is above zero, as a link: recruiter actions (applications a site has said something about after that moment, each counted once; it opens Applications with Heard back), applications sent (live ones, no dry runs; it opens Applications from that day to today), and runs finished (live runs of the site shown; it opens Runs). Mark as seen hides the strip and moves that moment to now. A visit counts as seen in two ways: the first time the Overview opens in a browser tab, that tab keeps the time you were last here as its moment and records the present time, and leaving the tab (it becomes hidden, or the page is closed) records the time again, at once, under a browser setting of its own that the other saved choices never touch. So a tab keeps counting from the moment it started with until you press Mark as seen, and a new tab starts from the last time any tab was opened or left. The strip is not shown when there was no earlier visit or when nothing changed, and it follows the Site switch.

Under it, the six figures share one card, titled by the date range and split by thin lines, beside the Needs attention list, so what to act on is on the first screen; the list scrolls inside its card. The figures count up and the meters fill once when the page first opens, unless your computer asks for reduced motion. The six figures cover the date range. They are Applications, Recruiter actions (applications a recruiter has acted on, for example by viewing them), Response rate, Shortlisted or further, Needs attention, and Follow-ups due. Each has its own colour and icon, and all but Response rate have a small sparkline at their foot. The first, second, and fourth show their change from the period before, except for All, as a small label: green when it went up, red when it went down. Response rate is the share of applications that were viewed or went further, even if they were rejected later. Unknown outcomes are not counted in it. Needs attention and Follow-ups due count what is open now, whatever the date range is. Click Needs attention to go to its list, and Follow-ups due to open Applications with the follow-ups that are due.

Today's meter for each site, a bar in the site's colour with the count over it, fills as live applications go out today against the site's daily limit, India time, for example 13 / 50 for Naukri, whatever the date range or site shown. It counts the way a run does: each job once, by its newest record, an application or an Apply whose outcome is unknown, and no dry run, plus the company-site jobs the tool opened that the site now lists as applied (Naukri's). So it is the number the next run starts its daily limit from. Below the figures and Needs attention are Applications per day, as columns split by site in the sites' colours with the recruiter actions as a line over them (hover over a column, or move along with the arrow keys, for each site's count), beside **How far they got**: the funnel from Applied to Offer as labelled bars, each with its count and its share of the step before, and under a rule, Where they stand now, the stages of your applications as one stacked bar with a legend of each stage and its count. Then come What gets replies and the latest activity (a round icon for each: an application sent, something a site said, a run ended). The Needs attention list shows unknown outcomes, questions the tool stopped at, follow-ups that are due, an AI provider that is waiting out a rate limit, a sync that is more than a day old or has never been run (with a Sync now button), and a site whose profile refresh needs you: the newest refresh that ran (one left for later does not count) found the saved login expired, failed, stopped at a check, or saved the headline without Naukri counting it; Indeed says employers cannot find your resume; or your Wellfound job-search status hides your profile from recruiters. An item for a refresh that did not work carries the refresh's own line, which may be the only place that says what to do, such as shortening a headline that is at Naukri's length limit. A profile refresh item, and a provider's, opens the Health page, which says what to do; an item about an application opens its details.

Each Needs attention item has its title (a link) with the time at its right, its detail under it, and its buttons on a row under that. Unknown outcome: **Mark applied** (sets your stage to Applied, as the Pipeline's menu does) and **Check on Naukri**, **Check on Indeed**, or **Check on Wellfound**, which opens the job's page in a new tab. Follow-up due: **Done** (clears the follow-up date) and **In 3 days** (moves it to three days from today). Question needs you: **Add a rule** (opens Answers). Provider cooling down and Profile refresh: **Open Health**. Sync overdue: **Sync now**. A button shows it is working while it saves, then a message says what was done (for example "Marked Backend Engineer as applied.") and the page reloads quietly, with the keyboard moving on to the next item's first button (or the list's title when none is left); while a save runs, the item's buttons stay disabled even if the page reloads, and if the save fails, a message says so and the item stays as it was. Marking an application applied or setting a follow-up here is the same save as in the details panel and the Pipeline, and the last one saved wins.

**What gets replies** looks at all time on the site shown, not the date range, since replies come days after applying. It counts the applications the Response rate counts (made by the tool or listed by a site; unknown outcomes left out), and a reply is what the Response rate counts: viewed or further, even if rejected later. A sentence comes first. Once the jobs the AI scored 70 or more and the scored rest (under 70) each have at least ten applications, it says how they compare, for example "Jobs the AI scored 70 or more got a reply 3 times as often as the rest." (from 1.25 times up), "got replies about as often as the rest" with both rates (between 0.8 and 1.25 times), or "got replies less often than the rest" with both rates (0.8 times or less); where the rest has had none and the others some, it says the rest got none yet. With fewer than ten on either side it says "Too few scored applications to compare yet." When both sides have enough and neither has had a reply, it says "No scored application has had a reply yet." Your threshold (`AI_MATCH_MIN_SCORE`) follows it: "Your threshold is 60." Under it are two sets of bars, each with its rate and its count (for example "8.2% of 191"): **By site**, and **By AI score** in the bands 85 and up, 70 to 84, 50 to 69, and under 50 (a score of 85 is in the first, 70 in the second, and so on), plus a **Not scored** row for the applications a run never scored, shown when there are any. A row with no applications reads "none yet", and By site lists only the sites that have applications. The bands use the AI score, never Naukri's own match score.

### Applications

One row for each application: the ones the tool made, and the ones a site lists that the tool did not make (the kind "Outside the tool"). The columns are:

- a star: click it to star the application, or to take the star off;
- the site, and the job and company;
- Location, and Applied: when you applied (`not known` for an Indeed application made outside the tool, see Outside-the-tool and unknown-outcome rows);
- Site status: the site's latest status and when it came, `not synced` until a sync has read the application, `no status yet` when the site gave none, or Outcome unknown;
- Match: Naukri's match score from 0 to 100 (a dash for other sites), with a short bar that is red under 34, amber under 67, and green from 67, and AI score (see below);
- Questions: how many were asked, with a dot for each of the first four answers, coloured by who gave it (hover for the counts);
- Stage: a list that sets the stage yourself, with Reset to automatic once you have;
- Follow-up: the date you set, coloured when it is today or past;
- Reason: why a job was skipped or failed, shown only when Kind includes Skipped or Failed.

Naukri's status and match score appear after a sync has read the application.

Above the search box, **quick views** are a row of pills (in a narrow window it wraps onto a second line), each with a small dot in its own colour, that set the common filters in one click (they carry no counts):

| Quick view | What it shows |
| --- | --- |
| All | Every application, with no filter. |
| Waiting to hear | Stage Applied: nothing from the site since. |
| Heard back | Viewed, Shortlisted, Interview, Offer, or Rejected. |
| Shortlisted or further | Shortlisted, Interview, or Offer. |
| Follow-up due | Follow-up dates that are today or earlier. |
| Starred | The applications you starred. |
| Strong AI match | An AI score of your `AI_MATCH_MIN_SCORE` or more (70 until the dashboard has read it). |

A view replaces every filter with its own and leaves the search, the date range, and the site as they are. It stays pressed while the filters are exactly its own; change a filter by hand and none is pressed.

Search by title, company, location, or the text of a question; Esc empties the box. Each filter is a button that opens its choices:

- Kind: Applied by the tool, Unknown outcome, Outside the tool, Skipped, and Failed. The first three are chosen to begin with, and one must stay chosen.
- Stage, Site status, Company (with its own search box), and Run: tick one or more, each with its count.
- Answer source: AI, Rule, Cache (an answer saved from an earlier run), You, Guess, and Note (Wellfound's text).
- Match score (Naukri's figure) and AI score: a box for a score, see below.
- Has questions, Starred, and Follow-up (Due or overdue).

The Site switch in the page header filters too. Each filter you use shows as a label with an x to remove it. Clear all removes the filters and the search, and sets the date range to All time and the site switch to All, for every page. Click a column heading to sort by it, and again to turn the order round; the job column sorts by Job or by Company. Density chooses Comfortable (52 px rows) or Compact (40 px rows), and Columns which of the columns from Location to Follow-up show; in a narrow window some give way, and Columns names them. Under the table, choose 25, 50, or 100 rows a page, and move with Previous and Next.

The table starts with the last 30 days, and the label "Applied: Last 30 days" says so. Remove it, or choose All in the page header, to see older applications. Export downloads every row that matches the current filters, search, date range, and site, not only the page you see, as `applications.csv`, a file that opens in a spreadsheet. It includes a site column, and your notes and tags. Its last two columns are the AI score (`ai_score`) and the resume text it came from (`ai_score_from`: `current resume` or `earlier resume`, empty where the dashboard cannot tell). Click a row, or press Enter on it, to open its details.

Match and AI score are two different figures. Match and the Match score filter are Naukri's own match score, which a sync reads. AI score is the AI's score of your resume text against the job's description, from 0 to 100, for a job a run scored (see AI match): the job's latest score, whichever resume text it came from. It shows as a ring with the score in the middle and an arc as long as the score: green at or above `AI_MATCH_MIN_SCORE`, amber below it, with a dashed track when it came from an earlier resume text; its tooltip says when it was made and gives the AI's one-line reason. The same ring stands for the AI score on Skipped, Pipeline, Posts, and in the details. Sorted by AI score, the jobs with no score come last.

The Match score and AI score filters each open a box for a score from 0 to 100, with At least and Below above it. At least 70 keeps the scores of 70 and more, and Below 70 the scores under 70, so the two split the jobs at one number with none in both, as `AI_MATCH_MIN_SCORE` splits the jobs a run applies to from the ones it skips. A job without the figure is in neither. The table follows as you type, Enter closes the box, and an empty box means any score; a box that holds anything but a whole number from 0 to 100 says so and leaves the filter as it was. The buttons under the box put a score in it and apply it at once, keeping At least or Below as chosen: 25, 50, and 75 for Match score; for AI score, Your score (your `AI_MATCH_MIN_SCORE`), then those of 50, 70, and 85 that are not your score, each with what it means on the AI's scale in its tooltip. AI score has a third choice beside At least and Below: Not scored. The chip shows the filter it applies (≥ 70), and the address keeps it, so a bookmark opens the same view. A link made before the box keeps its filter, apart from the old "your score" choices, which open with any score.

### Application details

The details panel floats at the right of the page, inset from the window's edges, over the table. It also opens from the Pipeline and Answers pages. Its header has the company's initials in the company's colour, the title in the display typeface, the company, the site's label and the stage, the AI score's ring for a job a run scored, a star, and a link that opens the job on its site ("Open on Naukri", "Open on Indeed", "Open on Wellfound"). Press Esc to close it. It has four tabs:

- Overview: when you applied, the stage, the run, the salary, experience, and work mode, the skills the job asks for (the ones in your profile are highlighted), and, under Description (first lines), the start of the job description as the job's record keeps it. A Naukri application also shows the Naukri status, Naukri's match score and its rating of it, how many people applied, and the parts of your profile that matched. A job a run scored (see AI match) also has an AI match section, the AI's figure and not Naukri's: the job's latest score out of 100, when it was made, a line when it came from an earlier resume text, its one-line reason, what the resume meets and misses, and the provider that scored it. A run scores one posting of an opening, so a job with no score of its own that the Skipped page lists with other postings of its opening shows the newest score among them, the one its row shows, with a muted line under the score: `Scored on another posting of this opening.` A job's own score, however old, always comes first. Under Description (first lines), Job description shows the description kept when a run scored the job, read when you open it: a line says when it was kept (such as `Kept 2 d ago`), and a muted line under the text says that email addresses and phone numbers show as `[email]` and `[phone]` there. A job with none of its own shows the one kept for the posting its score came from, with the same `Scored on another posting of this opening.` line under its Kept line. A job with neither (one scored before descriptions were kept, one never scored, or with `AI_MATCH_KEEP_DESCRIPTIONS=false`) says `No description is kept for this job.` A failed application also has a link to its screenshot.
- Questions and answers: each question, the answer given, who gave it, and a Wrong button. See Flagging a wrong answer below.
- Timeline: what the tool did and what the site reported, newest first.
- Notes: your own entries. See Notes, tags, and follow-ups below.

### Skipped

Every job the tool skipped, so you can apply to it yourself. Each row shows the site, the job and company (with up to three of your tags under them), the location, experience, salary, when it was posted (Posted), why it was skipped (Why skipped), the AI score, when it was skipped (Skipped), an Open link to the job on its site (Link), and Mark applied (Applied?). For a job that applies on the company's site, Open takes you to its page on the job site, where the button for the company's site is, until the tool presses it on Naukri: Naukri's page then shows only Applied, and the row's Company link takes you to the company's page instead. Click the title, or press Enter on a row, to see the job's details. The Site switch in the page header limits the list to one site.

One opening is one row. A site often lists the same job many times, once per city or experience band, each under its own id (Accenture's "Custom Software Engineer" came 78 times in two days on Naukri). Postings with the same site, title, company, and reason are one row, standing for the newest of them, with an "N postings" chip whose tooltip lists their places; the Location column lists them too. When a live run opened a company-site job on its job site (see `OPEN_COMPANY_SITE_JOBS`), a short line under its reason says what came of it: "Opened, listed as applied" (Naukri), "Company site opened" (the site does not mark it), "Already listed as applied", or "Opening did not work". When the company's page opened, the row also links to it: on Naukri that is the only way left to it, since the job page then shows only Applied.

The page has two tabs:

- **Pending**: jobs you have not applied to yet. After you apply on the job's page, press Mark applied. The job moves to Applied, and the tool never applies to it, in this run or later ones. On a row of several postings, Mark applied marks every one of them (the button counts them as it saves), and Undo clears them all.
- **Applied**: jobs you marked, each with an Undo button. Only your own marks count. Nothing a site says moves a job here, not even after a sync, because you may apply somewhere the site cannot see, such as LinkedIn or the company's own site. A row counts as applied once you marked any of its postings: a later posting of the same opening (the same title and company) is then neither applied to nor pressed by the tool, and if it is skipped it joins the row as applied, not as a new pending job.

The buttons under the tabs filter by reason, each with its count, All reasons first. The tab counts, the reason counts, and the number beside Skipped in the menu count rows, not postings. The search box finds part of a title, company, or location of any posting; Esc empties it. Click the Job, Posted, AI score, or Skipped heading to sort by it, and again to turn the order round; the list starts with the newest skips first. Under the list, choose 25, 50, or 100 rows a page, and move with Previous and Next. The date range limits the list to jobs whose newest skip falls in that period. The jobs a dry run would have applied to are not listed, since a live run applies to them itself; a dry run's other skips, its company-site scores among them, are. Hover over when a job was skipped for the exact time and, when it was skipped more than once, how many times: each run counts once for each posting it skipped, so a run that left a company-site job out and then scored it counts once.

The AI score column shows the AI's score of a skipped job a run scored, as on Applications: one skipped as Low AI match, or a company-site job (`AI_MATCH_COMPANY_SITE_JOBS`). A row of several postings shows the newest score among them. A run scores one posting of an opening, so the posting a row stands for (the newest) often has no score of its own: its details then show the row's score, with its reason and the description kept for the posting that was scored, marked `Scored on another posting of this opening.` A posting with a score of its own shows its own. Click the column's heading to sort by it; the AI score filter is the same score box as on Applications. A line at the top of the page says which sites' company-site jobs are scored, or which line of `.env` turns it on. Like the Health page's AI match block, it shows `.env` as it was read when the dashboard started: restart the dashboard after changing the line.

The reasons are:

| Reason | What it means |
| --- | --- |
| Company site | The job is applied to on the company's own site, which the tool does not do. A live run may press the job site's own button for it once (`OPEN_COMPANY_SITE_JOBS`): Naukri then lists it as applied and its job page shows only Applied, so the row links to the company's page that opened. The application itself, on the company's site, is yours to make. With its site in `AI_MATCH_COMPANY_SITE_JOBS`, the row has the job's AI score (see AI match). |
| Title word excluded | The title has a word in the job's own site's line: `NAUKRI_EXCLUDE_TITLE_KEYWORDS`, `INDEED_EXCLUDE_TITLE_KEYWORDS`, or `WELLFOUND_EXCLUDE_TITLE_KEYWORDS`. |
| Title lacks your words | The job's own site's `*_REQUIRE_TITLE_KEYWORDS` line is set and the title has none of those words. |
| Company excluded | The company matches the job's own site's `*_EXCLUDE_COMPANIES` line. |
| Company limit | The tool already applied to `MAX_APPLICATIONS_PER_COMPANY` jobs at that company. |
| No Apply button | The job page showed no Apply button, for example a walk-in, a closed posting, or a page that did not load fully. |
| Already applied | The job page said it was applied to already. Mark it applied if that is right. |
| Left the site, or Link not on the site | The job link led away from the job site, or was not an address on it, so the tool did not touch the page. |
| No resume on Indeed | Indeed had no resume chosen for the application. Add a resume to your Indeed profile, then run again. |
| Needs a document | The application asks for a file or a written cover letter. The tool uploads nothing. |
| Asked "I'm not a robot" | The site showed its "I'm not a robot" box, or another check, before the application could be sent, and nobody ticked it in time (on Indeed, the run waits `INDEED_CAPTCHA_WAIT_SECONDS` for you, unless that is `0` or the run is headless). Nothing was sent; a later run tries again. |
| No note written | Wellfound: no AI provider could write a note that passed its checks. Nothing was sent; a later run tries again. |
| Asks more years | Wellfound: the job's popup asks more years of experience than `WELLFOUND_MAX_YEARS_REQUIRED`, or your own years when that is empty. Nothing was sent. |
| Needs Wellfound's AI assessment | Wellfound asks for its own AI assessment before this job's application. The tool does not take it; nothing was sent. |
| Wellfound disabled the form | Wellfound turned the job's form off, its boxes disabled, often until your Wellfound profile is complete (the popup then links to "update your profile"). Nothing was sent; a later run tries again. |
| Low AI match | The AI scored your resume against the job description below `AI_MATCH_MIN_SCORE`; the AI score column holds the score, with the reason in its tooltip, and the detail panel the full match. |
| Not scored by the AI | No description was read, the AI gave no usable score, or no provider could score it; nothing was sent, and a later run tries again. |
| You skipped it, or You stopped the run | You typed `s` or `q` at the terminal prompt, which only shows with `GUESS_UNKNOWN_ANSWERS=false` and `AI_GUESS_WHEN_UNSURE=false`. |

Jobs the tool applied to in an earlier run, or left with an unknown outcome, are not skipped again and are not listed here. They are under Applications.

### Links and Emails

Two pages of what the job descriptions held. Every run reads the description of each job it takes up, on every site, whatever became of the job (applied, skipped as a company-site job, already applied), and keeps the links and the email addresses in it in `data/jd-contacts.jsonl`. The descriptions of jobs the search leaves out are not read, unless the run reads them to score them (`AI_MATCH_COMPANY_SITE_JOBS`).

- **Links** lists each link once: application forms, company pages, briefs. Links to the job sites themselves and to the pages' own images are left out, and so is anything that is not an http or https address. Each link is kept as the full address a browser makes of it, so one address written two ways, such as `https://site.in` and `https://site.in/`, is listed once. A link opens in a new tab.
- **Emails** lists each email address once, in lower case, without example addresses such as name@example.com, and without package versions such as react@18.2.0, which only look like addresses, and with them the addresses you add by hand. An address opens your mail program. The addresses stay on this computer: they never go to an AI service, the log only counts them, and the tool writes to them only from the panel at the top of the page, when you press Send all (see Emailing the addresses on the Emails page).

Each row shows how many jobs held the value, up to three of those jobs with their site (click one for its details), and when the value was first found. A value found in a LinkedIn post shows the post in place of a job: see Posts on the Emails, Links, and Health pages, under LinkedIn posts. Click a row, or press Enter on it, for the details of the first job that held it. Copy puts the value on the clipboard. The search box finds part of the value, of a link's text, or of a job's title or company, and on Emails of the company, role, or name typed with an address you added. Esc empties the search box. The site switch and the date range (by when a value was first found) apply. Under the list, choose 25, 50, or 100 rows a page, and move with Previous and Next. Export downloads every row that matches as a CSV file (`contacts-link.csv` or `contacts-email.csv`), with the columns `value`, `text`, `jobs`, `first_seen`, `sites`, `titles`, and `companies`.

On Emails:

- Two buttons over the list show the addresses **In play**, still in the emailing, which the page opens on, or the **Removed** ones, with their number. Export downloads the rows of the one you are on.
- In play, when the date range, the site switch, or the search hides any address still in play, a line under the search box says how many the list shows of how many are in play, with **Show all**, which empties the search and sets the date range and the site switch to All (see Removing addresses).
- The Emailing column shows where an address stands, where that helps: **Needs a detail** (your template cannot be filled in for the address; its tooltip says why and what to do), **Removed**, **Sent**, **Address refused** (by Gmail, for good), or **Unknown** (its email may have gone out). Beside it are the address's **Remove**, **Put back**, or **Delete** (see Removing addresses and Adding addresses by hand). An address the tool never writes to, such as a no-reply one found in a job description and not added by hand, has nothing there. In a narrow window the Jobs and First found columns give way first.
- An address you added reads **Added by hand** in its Found in column, followed by the role, the company, and the name you typed. One only added by hand has no job, so its Jobs count is 0 and clicking its row opens nothing. One a job description holds too lists that job under it, or, while the site switch hides that job, says "Also in a job description on another site".
- The Emails export ends with one more column, `source`: `job description`, `added by hand`, or `both` (an address you added that a job description on any site holds, whatever the site switch shows). An address you added gives its role as its title and its company as its company. The Links export keeps the seven columns above.

### Pipeline

A board with seven columns, in this order: Applied, Viewed, Shortlisted, Interview, Offer, Rejected, and Withdrawn. Rejected and Withdrawn start collapsed, and a button on each opens it. Each column's name has a dot in the stage's colour, and its count a tint of it, the same colours as on the Overview's How far they got. Each application is a card with the company's initials (in the company's colour) at the start of its title line, its title, company, the site's label, when you applied, a match bar with Naukri's own match score, the AI score when a run scored the job (as on Applications), and the site's latest status. The Site switch in the page header limits the board to one site. Click the star on a card to turn it on or off. The three dots on a card open a menu that moves it to another stage. You can also drag a card to another column: the column under it shows a dashed slot at its top, "Drop to mark as shortlisted" (or the column's own stage), which stays in view while the column scrolls, and dropping saves the stage as the menu does, with the same message. Dropping a card on Rejected or Withdrawn opens that column, so you see where it went. A card dropped on its own column does nothing, and a save that fails shows its message and leaves the board as the server has it. The title link and the buttons on a card are not dragged, so pressing them still opens or acts; dragging is for a mouse, and the keyboard and touch use the menu, with j and k moving between cards as before. Reset to automatic, which shows only when you set the stage yourself, goes back to what the tool and the site say. An application whose outcome the tool could not confirm waits in Applied with an "Outcome unknown" label. Click a card, or press Enter on it, to open its details. The date range does not apply here.

### Companies

One row for each company you applied to, across every site. It shows the number of applications, how they split by site (for example "Naukri 2, Indeed 1"), how many outcomes are unknown, the newest status a site gave, the stages of the applications, the average of Naukri's match scores (Average match), on which site the limit for one company (`MAX_APPLICATIONS_PER_COMPANY`, counted for each site on its own) is reached, and a trend for the last 30 days. Click the Company, Applications, Unknown outcomes, Newest site status, Average match, or Cap heading to sort by it. Click a company to open Applications filtered to it. The search box finds a company by name. The date range changes which applications are counted. The limit and the trend do not follow it.

### Answers

Every question the tool was asked, grouped by its wording, whichever site asked it: answers are shared by all sites, and each group carries the labels of the sites it was asked on. Each group shows how often the question was asked, the answers given and how often, and who answered: your rules, answers saved from earlier runs, an AI provider, a guess, or you at the terminal. Each group also has a suggested rule with a Copy button, and the applications that asked it: click one for its details. A group says what kind of question it is (Single choice, Multiple choice, Dropdown, Text, Number, or Date), its options, when it was last asked, and how sure the AI was on average.

The buttons at the top show All the questions, or only those that Need a rule, were Answered by AI, Answered by rules, Answered by you, Guessed, or Flagged, each with its count. Sort puts the newest asked, the most asked, or the flagged first. Paste the rule under `defaultAnswers` in `profile/profile.yaml`, after the rules already there and lined up with them. Rules are checked in order, and the first match wins. The suggested answer is the one given most often that you have not flagged and that was not a guess, so read it before you paste it.

If no answer can be pasted as it is, the box gives only the `match:` line and leaves `answer:` for you to write. That happens, for example, when none was given, when every answer is flagged, or when the answer holds an email address or a phone number. Questions that need a rule come first, under Needs a rule. They are questions the tool had to guess, questions that stopped an application, and questions whose every answer you flagged, as long as nothing has answered them since. Email addresses and phone numbers in answers show as `[email]` and `[phone]`. The date range does not apply here.

### Runs

One row for each run, newest first, with the site's label beside the run id. It shows when the run started, how long it took, whether it was live or a dry run, how many applications it made, skipped, and failed, how many jobs it left out, and why it stopped. Left out means jobs that apply on the company's own site and jobs whose link could not be trusted. The arrow at the left of a row opens the search filters and limits that run used. A run from before runs were logged says "not recorded". Stopped because says `completed` for a run that went through its search, and otherwise why it stopped (see Why a run stopped). Hover over the skipped count for the skips by reason, and over the left-out count for its two parts. The run id opens Applications with every attempt of that run, skipped and failed ones included, over All time; the Site switch stays as it is. A run in progress is always on top. The date range changes which runs are listed.

### Visibility

How your profile does on Naukri, from the last sync. The four figures at the top are search appearances over 7 days and over 90 days, recruiter actions on your profile over 90 days (views, downloads, and the like), and the match of your applications: the share that Naukri rates a high or complete match for the job. The first three show their change since the previous reading, for example "+12 vs the previous reading": a reading is a sync, or the first `npm run refresh` of a day, which records the same figures. The first reading has nothing earlier to compare with, so it says "no earlier figure". Charts show search appearances by day and by month, how Naukri rated the applications, and which parts of your profile matched. A list shows the words recruiters searched for, each marked as in your profile or not. Add a missing word to your profile only if it is true of you.

Profile refresh shows Naukri's side of `npm run refresh`: when the last refresh ended and what came of it, when Naukri last recorded a change to your profile, and how many refreshes the last 7 days had. Recruiters can sort their search by how recently a profile changed, and a refresh saves your resume headline with a full stop added or taken away so that Naukri records a change. With `NAUKRI_REFRESH_HEADLINE=false` a refresh only opens your profile, which does not move that time, and the card says to set it to `true` instead. A table lists the last 10 Naukri refreshes, newest first: when, what came of each, what was done to the headline, and the search appearances Naukri's profile page showed then.

Before and after the first refresh compares your search appearances a day before your first Naukri refresh that worked with those after it. Before is up to 7 days before the day of that refresh; after is every day after it. That day itself counts on neither side, since Naukri's figures are whole days and the refresh came partway through it. Each average says how many days it covers, and each day's figure comes from the newest sync or refresh that has it. With fewer than 3 days on either side, it says there are not enough days yet. Other things move the count too, such as the jobs you apply to and the day of the week.

Skills the jobs ask for counts the skills of every job opening the tool met, on every site, dry runs included: the skills a job lists, and on Naukri the tags of its search too (Indeed's tags are job types, such as Full-time, so they are left out). An opening counts once, however many times its site listed it, and a skill counts once per opening. Its spellings count as one skill, compared the way the searched words are compared with your profile (React.js and ReactJS are one), and it shows as most postings spell it. The 20 that the most openings list show with how many openings list each, marked as in your profile or not, the same way as the words recruiters searched for. Add a skill to your profile only if it is true of you.

The Sync button is on this page too. The date range does not apply here, and neither does the Site switch: this page is Naukri's (only the skills the jobs ask for cover every site's jobs), and Indeed and Wellfound have no profile performance data.

### Health

Whether the tool can do its work. It lists the AI providers as ready, cooling down, or not in use (one `data/ai-state.json` remembers that `AI_PROVIDERS` no longer lists), with each one's model, its number of calls, successes (in green), rate limits (in amber), failures (in red), and tokens used all time (from the call log, `data/ai-usage.jsonl`), and until when it rests. An AI usage block under them says how many tokens the AI calls used today, in the last 7 days (today and the six days before), and all time, each with the number of calls, and each provider's tokens all time, with a link to the Audit page; with no call recorded yet it says calls are recorded from this version on. The AI match block under that shows the AI match settings, as the dashboard read them from `.env` when it started (restart the dashboard after changing one): whether applying is held back by the score (`AI_MATCH_JOBS`), your score (`AI_MATCH_MIN_SCORE`), which sites' company-site jobs are scored and how many a run may score, and whether job descriptions are kept. It also says when the runs' resume text last changed, and how many jobs' scores come from the current resume text and how many from earlier ones; when you changed the resume text after the last run, a line says so. A block per site shows that site's search (for Wellfound, your saved search on wellfound.com/jobs), its limits, whether it is in dry run, whether its saved browser profile exists, and whether a run of it is going now. Each site's block also says when that site last synced and has its own Sync button. A LinkedIn posts block, between the AI match block and the sites, shows the last posts run (see Posts on the Emails, Links, and Health pages, under LinkedIn posts).

Profile refresh, under the sites, has a block per site for `npm run refresh`. It says when the last refresh ended and what came of it, when the last one that worked ended, and how many refreshes the last 7 days had, for example "8: 4 worked, 4 left for later". What came of it is Refreshed (Naukri recorded your profile as changed), Visited (the site was opened while you were logged in, which it counts as activity), Saved, not counted (the headline was saved, but Naukri kept its last-change time), Login expired, Stopped at a check, Left for later (a run of the site was going, or its saved browser was open elsewhere), or Failed, with the refresh's own line under it when it has one. Refreshed and Visited are the ones that worked. Then comes your profile as the refreshes read it, each fact from the newest refresh that read it: on Naukri, when it last changed; on Indeed, the Sourcing status; on Wellfound, your job-search status, the profile steps it still asks for, and when it last saw you active. A status the newest refresh did not read itself says when it was read.

A warning in the warning colour says what to do in each case below. A refresh left for later learned nothing, so it neither raises a warning nor clears one: the warnings about the refresh itself go by the newest refresh that ran.

- The newest refresh that ran found the saved login expired. Run `npm run check-login`, `npm run check-login:indeed`, or `npm run check-login:wellfound`, log in in the window, then run `npm run refresh:naukri`, `npm run refresh:indeed`, or `npm run refresh:wellfound`.
- The newest refresh that ran failed, stopped at a check, or saved the headline without Naukri counting it. The warning gives the refresh's own line, which may be the only place that says what to do, for example to shorten a headline that is at Naukri's 250-character limit by one character. After a check, run the site's `check-login` command, pass the check in the window, and refresh that site again.
- Your Naukri profile last changed more than 2 days ago. Run `npm run refresh:naukri`. When your refreshes only open the profile (`NAUKRI_REFRESH_HEADLINE=false`), that time does not move, and the warning says to set `NAUKRI_REFRESH_HEADLINE=true` instead.
- Employers cannot find your Indeed resume. Turn on "Employers can find you" in the Sourcing status on profile.indeed.com.
- Your Wellfound job-search status hides your profile from recruiters: set it to Ready to interview or Open to offers on Wellfound. Or Wellfound still asks for profile steps: finish them on wellfound.com.

A site with no refresh yet says Never and names its own command, such as `npm run refresh:indeed`. With no refresh at all, the block says to run `npm run refresh`, or to schedule it with `npm run refresh:schedule`.

The page also shows the last sync of any site, the version and the data folder, the commands to know (each site's `apply`, `check-login`, and `browser`, `apply:all`, the syncs, `refresh` and `refresh:schedule`, `test-ai`, and `dashboard`), each data file with its size and number of lines, and the shared settings in use. The settings are the ones the dashboard read when it started, so restart the dashboard after you change `.env`. Keys and logins are never shown. The date range does not apply here.

### Audit

Every AI call the tool made, with its tokens, from the call log `data/ai-usage.jsonl` (see AI answers). The date range at the top applies: it limits the figures, the chart, the tables, and the list to the calls made in that period. Five figures sit at the top: the tokens used, the calls (with how many were made today), the failed calls (with their share), the cached share (the part of the prompt tokens a provider served from its cache), and the tokens per call (over the calls that carried a count, with how many did not). A call whose provider reported no count adds to the calls and adds no tokens; a call's tokens are the provider's own total, or the prompt and the reply added when it gave none.

Under them are a chart of the tokens used each day, one colour for each provider, with the number of calls of the day in the heading of its tooltip (a call whose time in the log is not a readable date is in no day, no period, and not in today or the last 7 days, and a line under the chart says how many were left out); three tables that sum the calls by purpose (screening answer, best guess, Wellfound note, email, job match, company-site match, LinkedIn post, test-ai, or other), by provider and model, and by command and run (the run of an `apply:` command links to the Runs page); and the list of the calls, newest first, with when, the command, the purpose, the job or post it was about (a reference such as `naukri:123456`, never an address, a name, or text), the provider and model, the prompt, cached, completion, and total tokens, the time, and whether the provider answered or failed and why. A narrow window drops the columns it has no room for, the About, Model, Cached, and Completion ones first.

The list can be kept to one provider, one purpose, one command, or one outcome (answered or failed), and is paged (25, 50, or 100 a page). Export downloads every call the filters and the date range keep as `ai-usage.csv`, with a header line of `at`, `command`, `run`, `purpose`, `second_ask`, `about`, `provider`, `model`, `outcome`, `failure`, `status`, `ms`, and the five token counts. Calls are recorded from the version that added the log on, so an earlier call is not here; with none recorded, the page says so and names `npm run test-ai`, which makes one.

### Stages

A stage says where an application stands.

| Stage | What it means |
| --- | --- |
| Applied | The application went in. The site has reported nothing more yet. |
| Viewed | Naukri says a recruiter viewed your application or resume, or Indeed says "Application viewed". |
| Shortlisted | Naukri says you were shortlisted or contacted, or Indeed says "Employer reached out". |
| Interview | Indeed says "Interviewing", or you set this stage yourself. |
| Offer | Indeed says "Offer received" or "Hired", or you set this stage yourself. |
| Rejected | Naukri says you were rejected or not shortlisted, or Indeed says "Not selected by employer". You can also set it yourself. |
| Withdrawn | You pulled out. You set this stage yourself. |

Viewed, Shortlisted, Interview, Offer, and Rejected come from the sites' statuses after a sync (Naukri's words, Indeed's, and Wellfound's, as above). You set Withdrawn, and Interview and Offer for Naukri. Wellfound's Accepted counts as Shortlisted; Pending moves nothing. You can set any stage by hand, in the table, on the Pipeline board, or in the Notes tab. A stage you set always wins. Choose Reset to automatic to go back to what the tool and the sites say. The funnel on the Overview counts the furthest step each application reached, so an application that was viewed and then rejected still counts as viewed.

### Outside-the-tool and unknown-outcome rows

- **Outside the tool.** An application that a site lists but this tool did not make, for example one you made by hand, or before you used the tool. A company-site job the tool opened on its site (see `OPEN_COMPANY_SITE_JOBS`) is not one: Naukri lists it only because the tool pressed its button, so it stays on the Skipped page until you mark it applied there. It has an "Outside the tool" label, and no questions were recorded for it. Each site's sync lists such applications. Naukri and Wellfound give the date of each. Indeed's My jobs gives none the tool can read, so an Indeed one shows its applied date as "not known": it counts under All time and in Indeed's number on the Site switch, and the charts, the trends, and every other date range leave it out (so do the statuses it already had when a sync first listed it). Its applied date is empty in the exported file. Links that still say `kind=naukri_only` keep working.
- **Unknown outcome.** The tool clicked Apply but did not see the site confirm it, so the application may or may not have gone through. Check it on its own site: each line, and the Companies page, says which. It stays under Needs attention on the Overview until the site's sync lists it (its row then shows the site's status) or you set its stage. On the Pipeline board it waits in Applied with an "Outcome unknown" label.
- **Skipped and failed.** Jobs the tool did not apply to. Skipped jobs have their own page, Skipped, described above. In the Applications table both are hidden by default. Choose them under Kind in the filters, and a Reason column shows why. The figures, charts, Pipeline, and Companies count only real applications: those the tool made, unknown outcomes, and ones made outside the tool.

### Notes, tags, and follow-ups

In the Notes tab you can set the stage, a follow-up date, a star, tags, and a note. A tag is a short label. You can add up to 12, each up to 32 characters. A note can hold up to 4,000 characters, and it saves when you click away or press Ctrl+Enter. Everything else saves as soon as you change it, and a message says so. Stars also show in the table and on the Pipeline board. A follow-up that is due or overdue counts in the Follow-ups due figure on the Overview, and the Follow-up filter on Applications lists it. Your entries are kept in `data/annotations.jsonl`.

### Flagging a wrong answer

If the tool gave a wrong answer, open the application, go to the Questions and answers tab, and press Wrong beside it. Press it again to take the flag off. The next time `npm run apply` starts, the tool will not reuse that answer, so it answers that question again some other way. Flagging does not change an application you already sent, and it does not change the rules in your profile. If a rule gave the wrong answer, edit the rule. When every answer to a question is flagged, the question appears on the Answers page under Needs a rule, with a suggested rule to paste into `profile/profile.yaml`.

## When a site changes its pages

If runs start skipping every job or failing on the questionnaire, Naukri has probably changed its page layout. Run `npm run spike:naukri`: a browser window opens with the saved login. It shares that saved browser with the runs, so start it when no run or sync is going. Browse to the page in question and type `save <name>` to save its HTML to `data/fixtures-raw/` (or `save <name> <CSS selector>` for one part of it), `count <CSS selector>` to see how many elements match, `text <CSS selector>` for the text of the first, `url` for the current address, and `quit` to finish. Every reply of Naukri's job search while the window is open is saved there too, as `search-api-1.json` and on, with email addresses and phone numbers masked. Compare what you saved with the selectors in `src/portals/naukri/selectors.ts` and update them. Saved pages can contain personal details, so they stay in the gitignored `data/` folder.

On Indeed, every selector and text the tool looks for is in `src/portals/indeed/selectors.ts`, each marked as seen on Indeed's pages or as a guess still to be confirmed. When the form shows a step the tool cannot place, or does not move on, a copy of the step goes to `data/indeed/captures/`: an HTML file of the page and a JSON file of what the tool read from it, with email addresses and phone numbers masked. Compare them with the selectors and update those. When a sync reads nothing from Indeed's My jobs page, a copy of that page goes there too (`myjobs-<time>.html`). `npm run spike:indeed` saves copies of Indeed's pages for study, one step at a time, each in a folder of its own under `data/indeed/study/`: `-- login`, `-- search` (with a keyword and a place, or the first of your `INDEED_` ones), `-- job <key>`, `-- form <key>`, `-- record` (a copy at each step while you apply to one job by hand, until you press Enter), and `-- myjobs`. The `form` step walks a form only as far as it can without typing, and never submits.

On Wellfound, the selectors and texts are in `src/portals/wellfound/selectors.ts`. When a job's popup is one the tool cannot place, a box does not take its answer, the form is turned off, or Wellfound refuses or does not confirm an application, a copy of the popup goes to `data/wellfound/captures/`, named by the job and what went wrong, with scripts removed and email addresses and phone numbers masked.

On LinkedIn, the selectors are in `src/portals/linkedin/selectors.ts`. When a posts run reads no posts, or the Posts page shows posts with no text, author, or age, LinkedIn has probably changed its page. Run `npm run spike:linkedin -- search "hiring react developer"` (log in in the window when it asks): it saves a copy of the page to `data/linkedin/study/search-<time>/search.html`, with email addresses and phone numbers masked, and prints where the page landed, whether the messaging link of the top bar is showing, how many posts the page holds, for the first three posts the length of the name, headline, and text, the unit of the age, whether the author is a person or a company, and whether the text box is clipped to three lines, and how tall the results pane is and how many posts the page holds after two scrolls, with no text, name, or address. The copy still holds names and the posts as LinkedIn showed them, and never leaves your computer. Compare it with the selectors and update those. `-- login` saves a copy of your feed the same way. The study scrolls the results pane twice and presses nothing.

The sync does not read page layouts. It asks Naukri for the same information its own pages show, so it can stop working when Naukri changes how it answers. If a sync warns that it could not read a reply, set `LOG_LEVEL=debug` in `.env` and run `npm run sync` again. The log then shows the names and types of what each reply holds, never the values.

## Where things are

- `.env`: your settings. Copy it from `.env.example`. Gitignored.
- `profile/profile.yaml`: your details and default answers. Gitignored. The example file beside it is committed.
- `profile/resume.txt`: your resume for the AI, made from `profile/resume.template.txt`. Gitignored. The template is committed.
- `profile/resume-pdf/`: the one resume PDF the Emails page attaches to every email. Gitignored.
- `profile/email-template.txt`: your email for the addresses you add by hand on the Emails page, and for the found ones when the AI cannot write to them, made from `profile/email-template.example.txt` or written on the Emails page (`EMAIL_TEMPLATE_PATH`). Each Save on the page keeps the file it replaces beside it as `profile/email-template.txt.previous`. Both gitignored. The example is committed.
- `data/`: everything the tool writes. Gitignored.
  - `applications.jsonl`: one line for each job the tool handled.
  - `qa-log.jsonl`: each question, its answer, and where the answer came from.
  - `ai-state.json`: the state of each AI provider.
  - `ai-usage.jsonl`: one line for each AI call: when, the command and run, what it was for, a reference to the job or post, the provider and model, whether it answered, the time taken, and the token counts the provider reported.
  - `jd-contacts.jsonl`: the links and email addresses found in job descriptions, and those a posts run handed over from LinkedIn posts, for the Links and Emails pages.
  - `jd-texts.jsonl`: the whole text of each job description that held an email address, and, for a LinkedIn post, its text with its addresses and links replaced by numbered placeholders, for the emails written to it.
  - `job-matches.jsonl`: every score the AI made of your resume against a job (`AI_MATCH_JOBS`, `AI_MATCH_COMPANY_SITE_JOBS`), one line each, with a short hash of the resume text it came from, reused by later runs until your resume text changes. A job's newest line is its score; the file only grows.
  - `resume-state.json`: the hash of the resume text the last run read and when a run first read it, and the same for the text before it (see When your resume text changes).
  - `job-descriptions/`: the description of each job a run scored, one file per job in its site's folder, for the detail panel (`AI_MATCH_KEEP_DESCRIPTIONS`).
  - `email-outbox.jsonl`: each email the Emails page wrote, left out, sent, or failed to send, and each address you removed (`removed`), by address.
  - `email-outbox.lock`: there only while emails are being written or sent (or left by a process that ended, which the next job takes at once), by the Emails page or by a posts run with `LINKEDIN_POST_SEND_EMAILS=true`, so that two never write the outbox at once. A lock left by a process that ended, or not renewed for 20 minutes, is taken over by itself (see Sending from the run).
  - `email-added.jsonl`: the addresses you added by hand on the Emails page, with the company, role, and name typed with each, one line per change; the newest line of an address is how it stands, and Delete adds a line that takes it off.
  - `runs.jsonl`: two lines for each run, one when it starts and one when it ends, with the filters and limits it used, its counts, and why it stopped.
  - `run-state-naukri.json`, `run-state-indeed.json`, `run-state-wellfound.json`: written every 30 seconds while a run of that site is going, and removed when it ends. The dashboard uses them to show that a run is in progress, and a second run of the same site refuses to start while one is there.
  - `linkedin-posts.jsonl`: every LinkedIn post a posts run read, one line for each reading, newest last: the post's address (a LinkedIn search for its first words), search line, author, age, text (cut at 6,000 characters), addresses, links, the AI's verdict on it (each opening with its score, place, limit, and whether it fits), the addresses handed to the Emails page, and a short hash of the resume text it was scored against. It holds third parties' names and words and stays on this computer. A later run reads it to pass over the posts already judged. A post's newest line is its state, and the file only grows.
  - `linkedin-comments.jsonl`: every comment a posts run made or tried to make, one line each: the post's id, a hash of its text, the search line, the words written, the result (`commented`, `unverified`, `not_found`, `no_box`, or `failed`) and its reason, the run, and the time. A later run reads it so that it never comments twice on one post or one text, and counts the day's comments against `LINKEDIN_COMMENT_MAX_PER_DAY`: delete it and the tool forgets them. The file only grows.
  - `linkedin-post-runs.jsonl`: two lines for each posts run, one when it starts (its searches, date filter, dry run, whether it sends, and whether it comments) and one when it ends (its counts, why it stopped early, and the state of the LinkedIn login), for the Health page. A run that fails with an error, or is stopped at its start by a missing login or a check, still has an end line; only a run killed hard has none. A line written before short posts were counted reads as having none.
  - `run-state-linkedin-posts.json`: written every 30 seconds while a posts run is going, and removed when it ends, as the sites' are; a second posts run refuses to start while one is there.
  - `naukri-status.jsonl`: Naukri's own status for each application, from the sync. A line is added only when something changed.
  - `indeed-status.jsonl`: Indeed's status for each application, from `npm run sync:indeed`, the same way. `indeed-last-sync.json` says when that sync last finished.
  - `wellfound-status.jsonl`: Wellfound's status for each application, from `npm run sync:wellfound`, the same way. `wellfound-last-sync.json` says when that sync last finished.
  - `naukri-performance.jsonl`: one line for each sync, and one a day from the first `npm run refresh`, with how often your profile appeared in searches, the recruiter actions, the words recruiters searched for, and your match ratings.
  - `profile-refresh.jsonl`: one line for each site at each `npm run refresh`: what the refresh did and what the site showed (Naukri's last-updated time, search appearances, and which of its two profile page layouts it met; Indeed's Sourcing status; Wellfound's status and profile steps). Never your headline's text.
  - `refresh.log`: what each scheduled refresh printed.
  - `refresh-captures/`: a copy of Naukri's profile page, kept when a step of `npm run refresh` failed on it while the browser was on a web page and its window was still open, as `naukri-<date>-<time>.html`. Scripts are removed, and email addresses and phone numbers are masked; any ten digits in a row read as masked, dates and ids too. The copy holds your name and the rest of your profile as Naukri showed it, your headline included, and never leaves your computer. The newest 10 are kept.
  - `annotations.jsonl`: what you set on the dashboard: stages, notes, tags, follow-up dates, stars, answers you flagged as wrong, and skipped jobs you marked as applied by hand.
  - `company-site-opens.jsonl`: each company-site job a live run opened on its job site (`OPEN_COMPANY_SITE_JOBS`), and what came of it: `marked` (the site now lists it as applied), `opened` (the company's page opened, the site does not mark it), `already_applied`, `no_button`, or `failed`.
  - `screenshots/`: screenshots of failed jobs. Indeed's start with `indeed-`.
  - `drawer-captures/`: copies the tool saves for checking: Naukri application forms with a dropdown or date question, and pages where it did not see how an application ended.
  - `browser-profile/`: the saved Naukri login.
  - `fixtures-raw/`: captures from `npm run spike:naukri`.
  - `indeed/`: Indeed's own files: `browser-profile/`, its saved login; `captures/`, copies of form steps the tool could not place or get past, and of My jobs pages a sync could not read; and `study/`, the captures from `npm run spike:indeed`.
  - `linkedin/`: LinkedIn's own files: `browser-profile/`, its saved login, and `study/`, the masked copies of LinkedIn's pages from `npm run spike:linkedin`, in a folder for each step.
  - `wellfound/`: Wellfound's own files: `browser-profile/`, its saved login, and `captures/`, copies of job popups the tool could not place or get through (see When a site changes its pages).
- `src/`: the code.

Before you delete anything in `data/`: the runs read `applications.jsonl` for the jobs already applied to, the company limit, and the daily limit; `annotations.jsonl` for the jobs you marked applied by hand; `company-site-opens.jsonl` for the openings already pressed and the company-site jobs Naukri counted that day; the Emails page reads `email-outbox.jsonl` for the addresses already emailed; and `npm run posts` reads `linkedin-posts.jsonl` for the posts already judged. Delete one of those and the tool forgets them, so it can apply, press, or email again, or read and score the LinkedIn posts again, which spends AI requests. Deleting a `browser-profile/` folder logs you out of that site. The copies kept for checking (`screenshots/`, `refresh-captures/`, `drawer-captures/`, `fixtures-raw/`, the two `captures/` folders, `indeed/study/`, and `linkedin/study/`), `refresh.log`, and `job-descriptions/` are read by nothing a run needs, so you can delete them; a failed application's screenshot link, and the detail panel's Job description, then find nothing. A `run-state-<site>.json` left behind by a run that ended badly is passed over 90 seconds after it was last written.
