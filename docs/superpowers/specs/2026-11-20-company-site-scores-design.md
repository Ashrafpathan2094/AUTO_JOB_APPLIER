# Scores for company-site jobs, kept scores, and removing addresses before writing: design

Asked by the owner on 2026-11-20, in one message and a correction sent while it was being read. Nothing here is built yet. The calls in section 5 are the builder's; the owner can change any of them, and section 7 lists what only the owner can answer.

## 1. What the owner asked for

1. A flag "on the portal" that says whether company-site jobs (jobs that are not applied to on the job site itself) are skipped as today, or scanned: their description read, scored against the resume, and saved under Skipped with the score.
2. Scores saved on this computer and shown on the dashboard. Each run keeps the saved scores in memory, and a job that has a score is not sent to the AI again.
3. The tool keeps track of the resume text. When it changes, the scores in memory are cleared for matching, so jobs are scored again from the new text. The earlier scores stay on the dashboard, however many times the resume changes. A job scored more than once shows its latest score.
4. The score on every job on the dashboard, with filters by score.
5. On the Emails page, a way to remove addresses before Write emails writes to all of them.

Also found while removing the refresh schedule the owner asked to have removed: `npm run refresh` has failed on Naukri on 7 of its 11 runs since 2026-11-19, each with `locator.waitFor: Timeout 15000ms exceeded`. Section 3.8 covers it as an optional part.

## 2. What exists today

- `AI_MATCH_JOBS` and `AI_MATCH_MIN_SCORE` score a job applied to on the site itself before its Apply click (spec 2026-11-15). Every score is a line of `data/job-matches.jsonl` with a 12-character hash of the resume text it was made from. A run reads the newest line per job at its start and reuses a score only when its hash is the run's own, so a changed resume text already means a new request for each job the run meets. A job whose reusable score is below the threshold is skipped before its page is opened.
- A company-site job is never scored (the owner's rule of 2026-11-15, which this design changes behind a switch). Naukri and Indeed leave such a job out at the search, without opening its page, and it is recorded once as skipped, reason `external_apply`. A job whose own page or popup says company site is skipped the same way. A live run then presses the site's own "Apply on company site" once per opening (`OPEN_COMPANY_SITE_JOBS`).
- The dashboard takes a job's score from its application record. It shows it in the detail panel and as a chip on Skipped rows skipped for a low score. The Applications table's Match column and filter are Naukri's own match, not the AI's.
- Nothing records when the resume text changed.
- The Emails page writes an email for every listed address that has none (`Write emails`). An email can be unticked only after it is written.

## 3. Design

### 3.1 The switch

"On the portal" is read as the dashboard (the owner's same message says "on the portal we need to show the jobs score"). The Skipped page gets a small panel, **Company-site jobs**, with one switch per site: Naukri, Indeed, Wellfound. Off (the start for every site) is today's behaviour. On means runs of that site score its company-site jobs.

- The switches are kept in `data/settings.json` (`scoreCompanySiteJobs: { naukri: true, ... }`), written when a switch is pressed. A run reads the file once, at its start, so a press counts from the next run. The Health page shows each site's state.
- A line in `.env`, `AI_MATCH_COMPANY_SITE_JOBS` (site names, or `none`), is optional. When the line is there it decides, and the dashboard shows the switches locked, with a note that `.env` sets them. Left out, as it is by default, the switches decide. This serves a setup without the dashboard, and lets a check turn scoring on for one command without touching the owner's switches.
- Scoring company-site jobs needs an AI provider and nothing else: it does not need `AI_MATCH_JOBS=true`, which goes on deciding only what is applied to. With `AI_PROVIDERS=none`, one line in the log says company-site jobs cannot be scored, and the run goes on as today.

### 3.2 How a company-site job is scored

Nothing is pressed on any site to score a job.

- **A job its page already shows.** When a job's own page (Naukri, Indeed) or popup (Wellfound) says it is applied to on the company's site, the description is already read. With the switch on, the job is scored there and then, and its skipped record carries the score. This is the only way Wellfound's company-site jobs are met.
- **A job the search leaves out** (most of Naukri's, and Indeed's). The run opens the job's page on the job site, reads its description and details, and closes nothing and presses nothing. This is a new, read-only step of the Naukri and Indeed portals (`readCompanySiteJob`). The score, and the job as its page described it (skills, salary, experience), are written as a new skipped record with reason `external_apply`, so the Skipped row shows them.
- The score is made and stored exactly as today's scores: the same request, rubric, and file, the description's contact details replaced first.
- The description of a job scored this way feeds the Links and Emails pages, as every description a run reads does.

### 3.3 Which company-site jobs a run scores, and when

- **After the applications.** Jobs left out at the search are scored once the run's applications are done (the search ran out, or the run's cap or the day's limit ended it), before the company-site presses. Applications therefore get the time and the AI's free quota first. A run that ends on Ctrl+C, a stop, or an error scores none. A dry run scores as a live one does.
- **One score per opening.** A site lists one opening many times (one company listed "Custom Software Engineer" 78 times in two days). The run keeps one posting per opening (same site, title, and company), as the presses do, and an opening any of whose postings has a score from the current resume text is not scored again.
- **Not scored:** a job your exclusions leave out, an opening you marked applied by hand, and a job the tool applied to.
- **A limit per run.** `AI_MATCH_COMPANY_SITE_MAX_PER_RUN` (30 by default, `0` for no limit) bounds the requests one run spends on company-site jobs, newest postings first. The rest wait for a later run. A stored score costs nothing and does not count.
- **Pace and stops.** Each page read waits the site's usual pause between jobs. Three jobs in a row that cannot be read or scored, a check or a lost login that cannot be put right, or no AI provider answering end the scoring for that run, with one line saying why. A failure to score a company-site job never stops applications and never counts as a failed job.

### 3.4 The press of "Apply on company site"

With a site's switch on, a live run presses the site's "Apply on company site" only for an opening whose score from the current resume text is at or above `AI_MATCH_MIN_SCORE`. An opening scored lower, or not scored yet, is not pressed, and one line counts both. On Naukri each press is an application in Naukri's list and one of the day's 50, so this keeps them for jobs that fit. With the switch off, presses are as today.

### 3.5 Kept scores and the resume

- `data/job-matches.jsonl` stays the scores file. Every score is added as a line, with the hash of the resume text it came from. **The newest line of a job is its score**: nothing reads an older one. The file is only added to, never rewritten, because three sites' runs can write it at once.
- **Memory for matching.** At its start a run loads the newest score of every job. It reuses a score only when the score came from the resume text the run has now. After the resume text changes, no earlier score is reused: each job is scored again the next time a run meets it, and the new score becomes the job's latest. A changed `AI_MATCH_MIN_SCORE` needs no new request, as today.
- **The dashboard keeps the earlier scores.** It shows every job's latest score whichever resume text it came from, marked "from an earlier resume" when that is so, until a run scores the job again.
- **When the resume changed.** `data/resume-state.json` holds the hash of the resume text the last run read, when a run first read it, and the same for the text before it. A run that finds another hash writes the new one and says so in the log, with how many stored scores came from earlier texts. The Health page shows when the resume text last changed, how many scores come from this text and how many from earlier ones, and a line when the text has changed since the last run.
- What is hashed is what the AI reads about the owner: `profile/resume.txt` without its instruction lines and contact details, or the profile when there is no filled resume text. Changing a contact detail or an instruction line changes nothing.

### 3.6 The dashboard

- **The score's source.** Each job's score comes from the scores file (its newest line), no longer from the application record, so it is always the latest. A row that stands for several postings (Skipped) shows the newest score among them.
- **Applications:** an AI score column (sortable, and in the Columns menu), a filter, and two columns in the exported file (the score, and whether it came from the current or an earlier resume).
- **Skipped:** the switch panel of 3.1, a Score column (sortable), and the same filter.
- **The filter's choices:** any score; at or above your score (`AI_MATCH_MIN_SCORE`); below your score; 85 or more; 70 or more; not scored.
- **Pipeline:** each card shows the score.
- **Detail panel:** the AI match section shows the latest score, when it was made, and whether it came from an earlier resume.
- **Health:** an AI match block: whether applying is gated, the threshold, each site's company-site switch, the per-run limit, and the resume facts of 3.5.
- A score shows as a number out of 100, toned by whether it reaches the threshold, with the AI's one-line reason in its tooltip.

### 3.7 Emails: removing addresses before writing

- Each address in the Emails page's list gets **Remove**. A removed address gets no email written and none sent. **Put back** undoes it. A button removes every address the current search shows, after a confirmation.
- The list shows the addresses still in play by default, and has a Removed view with its count. The panel's counts say how many addresses wait for an email and how many are removed.
- An address whose email is already written can be removed too: its email is then never sent, and Put back makes it a draft again. An address already emailed (or whose send may have gone out) cannot be removed, and says so.
- Removing and putting back are refused while emails are being written or sent, as unticking is: press Stop first.
- Stored in `data/email-outbox.jsonl` as a new state, `removed`. Putting back an address that never had an email adds a line that clears it, so the next Write emails writes it.
- The addresses stay on this computer, as today.

### 3.8 Naukri's refresh timing out (optional part)

Since 2026-11-19 most Naukri refreshes fail on a 15-second wait, without saying which step. The part: name the step in the failure, keep a copy of the page when it happens (in the data folder, contact details masked), bring the headline widget into view before waiting for it (it loads lazily), allow it 30 seconds, and check with two live refreshes. If the copy shows another cause, fix that instead.

## 4. Settings and files

| Name | What it is |
| --- | --- |
| `data/settings.json` | What the dashboard's switches say: which sites' company-site jobs are scored. |
| `AI_MATCH_COMPANY_SITE_JOBS` | Optional line in `.env`: site names, or `none`. When set it decides, and the dashboard's switches are locked. Left out by default. |
| `AI_MATCH_COMPANY_SITE_MAX_PER_RUN` | The most requests one run spends scoring company-site jobs. 30 by default; `0` for no limit. |
| `data/resume-state.json` | The hash of the resume text the last run read, when it was first read, and the same for the text before it. |
| `data/job-matches.jsonl` | Unchanged in form: every score, newest line per job wins. |
| `data/email-outbox.jsonl` | Gains the `removed` state and the line that clears an address. |

## 5. Calls made (the owner can change any)

1. "A flag on the portal" is a switch per site on the dashboard's Skipped page, kept in `data/settings.json`, with an optional `.env` line that overrides it.
2. Company-site scoring is separate from `AI_MATCH_JOBS`: it can be on while applying is not gated, and the other way round.
3. Jobs left out at the search are scored after the run's applications, not as they are met, so applications come first.
4. One score per opening and resume text, not per posting.
5. 30 company-site scores a run by default, newest postings first.
6. With a site's switch on, "Apply on company site" is pressed only at or above `AI_MATCH_MIN_SCORE`.
7. The scores file is only added to; "the latest score" is its newest line per job. Nothing is deleted when the resume changes.
8. A score from an earlier resume stays visible, marked as such, until the job is scored again.
9. Removed addresses are kept (in a Removed view) so they can be put back, not deleted.
10. The Naukri refresh fix is in the plan as its own optional part.

## 6. Not built

- Scoring the company-site jobs already on the Skipped page from earlier runs: only jobs a run meets are scored. Many of the old ones are closed.
- Keeping each scored job's full description text. The score, its reason, and what the resume meets and misses are kept, as today.
- Applying on the company's own site. The owner still applies there by hand from the Skipped page.
- Per-site thresholds, and rescoring a job whose description changed.
- Changing `.env` from the dashboard. The switch has its own file.
- A separate filter for scores from an earlier resume.

## 7. Questions for the owner

1. Is the switch on the dashboard what "a flag on the portal" meant, or did you mean only a line in `.env`? The design has both; say if one should go.
2. With the switch on, should "Apply on company site" be pressed only for jobs at or above your score (call 6)? It saves Naukri's daily applications for jobs that fit, but low-scoring company-site jobs then keep showing in Naukri's searches.
3. Is 30 company-site scores per run a good start, or do you want no limit?
4. Do you also want each scored job's full description kept on this computer?
5. Should the plan include the Naukri refresh fix (3.8)?
