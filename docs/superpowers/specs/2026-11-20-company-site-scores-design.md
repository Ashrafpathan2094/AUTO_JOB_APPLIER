# Scores for company-site jobs, kept scores and descriptions, and the Emails page's remove, add, and template: design

Asked by the owner on 2026-11-20, in one message and a correction sent while it was being read. Revised the same day after the owner answered the five questions of section 7 and asked for three more things (items 6 to 8 of section 1). The calls in section 5 are the builder's; the owner can change any of them.

## 1. What the owner asked for

1. A flag that says whether company-site jobs (jobs that are not applied to on the job site itself) are skipped as today, or scanned: their description read, scored against the resume, and saved under Skipped with the score.
2. Scores saved on this computer and shown on the dashboard. Each run keeps the saved scores in memory, and a job that has a score is not sent to the AI again.
3. The tool keeps track of the resume text. When it changes, the scores in memory are cleared for matching, so jobs are scored again from the new text. The earlier scores stay on the dashboard, however many times the resume changes. A job scored more than once shows its latest score.
4. The score on every job on the dashboard, with filters by score.
5. On the Emails page, a way to remove addresses before Write emails writes to all of them.
6. On the Emails page, a button to add email addresses by hand.
7. A basic email template the owner writes, like the resume text. A hand-added address has no job description, so its email is made from the template.
8. The README brought up to date in depth, for the earlier work and for this.

Also found while removing the refresh schedule the owner asked to have removed: `npm run refresh` has failed on Naukri on 7 of its 11 runs since 2026-11-19, each with `locator.waitFor: Timeout 15000ms exceeded`. Section 3.10 covers it; the owner asked for it to be included.

## 2. What exists today

- `AI_MATCH_JOBS` and `AI_MATCH_MIN_SCORE` score a job applied to on the site itself before its Apply click (spec 2026-11-15). Every score is a line of `data/job-matches.jsonl` with a 12-character hash of the resume text it was made from. A run reads the newest line per job at its start and reuses a score only when its hash is the run's own, so a changed resume text already means a new request for each job the run meets. A job whose reusable score is below the threshold is skipped before its page is opened.
- A company-site job is never scored (the owner's rule of 2026-11-15, which this design changes behind a setting). Naukri and Indeed leave such a job out at the search, without opening its page, and it is recorded once as skipped, reason `external_apply`. A job whose own page or popup says company site is skipped the same way. A live run then presses the site's own "Apply on company site" once per opening (`OPEN_COMPANY_SITE_JOBS`).
- The dashboard takes a job's score from its application record. It shows it in the detail panel and as a chip on Skipped rows skipped for a low score. The Applications table's Match column and filter are Naukri's own match, not the AI's.
- Nothing records when the resume text changed.
- A job's full description is kept only when it holds an email address (`data/jd-texts.jsonl`, for the Emails page). The records keep a 600-character excerpt.
- The Emails page lists the addresses found in job descriptions and writes an email by AI for every one that has none (`Write emails`). An email can be unticked only after it is written. No address can be added by hand, and there is no template.

## 3. Design

### 3.1 The setting

The owner's answer: a line in `.env`, not a switch on the dashboard.

- `AI_MATCH_COMPANY_SITE_JOBS` lists the sites whose runs score their company-site jobs: site names separated by commas (`naukri,indeed,wellfound`), or `none`. Left out or empty it is `none`, which is today's behaviour. An unknown name is refused when the settings are read, as `OPEN_COMPANY_SITE_JOBS` refuses one.
- A run reads it at its start. The Health page shows each site's state, and the Skipped page says in one line which sites' company-site jobs are scored, or which line of `.env` turns it on.
- Scoring company-site jobs needs an AI provider and nothing else: it does not need `AI_MATCH_JOBS=true`, which goes on deciding only what is applied to. With `AI_PROVIDERS=none`, one warning in the log says company-site jobs cannot be scored, so only an opening an earlier run scored at or above `AI_MATCH_MIN_SCORE` is opened on its company site: the presses still go by the score (3.4), and only a score an earlier run made from the same resume text can open an opening. The applications go on as today.

### 3.2 How a company-site job is scored

Nothing is pressed on any site to score a job.

- **A job its page already shows.** When a job's own page (Naukri, Indeed) or popup (Wellfound) says it is applied to on the company's site, the description is already read. With the site listed, the job is scored there and then, and its skipped record carries the score. This is the only way Wellfound's company-site jobs are met.
- **A job the search leaves out** (most of Naukri's, and Indeed's). The run opens the job's page on the job site, reads its description and details, and closes nothing and presses nothing. This is a new, read-only step of the Naukri and Indeed portals (`readCompanySiteJob`). The score, and the job as its page described it (skills, salary, experience), are written as a new skipped record with reason `external_apply`, so the Skipped row shows them.
- The score is made and stored exactly as today's scores: the same request, rubric, and file, the description's contact details replaced first.
- The description of a job scored this way feeds the Links and Emails pages, as every description a run reads does.

### 3.3 Which company-site jobs a run scores, and when

- **After the applications.** Jobs left out at the search are scored once the run's applications are done (the search ran out, or the run's cap or the day's limit ended it), before the company-site presses. Applications therefore get the time and the AI's free quota first. A run that ends on Ctrl+C, a stop, or an error scores none. A dry run scores as a live one does.
- **One score per opening.** A site lists one opening many times (one company listed "Custom Software Engineer" 78 times in two days). The run keeps one posting per opening (same site, title, and company), as the presses do, and an opening any of whose postings has a score from the current resume text is not scored again.
- **Not scored:** a job your exclusions leave out, an opening you marked applied by hand, and a job the tool applied to.
- **A limit per run.** `AI_MATCH_COMPANY_SITE_MAX_PER_RUN` (30 by default, `0` for no limit; the owner confirmed 30) bounds the requests one run spends on company-site jobs, newest postings first. The rest wait for a later run. A stored score costs nothing and does not count.
- **Pace and stops.** Each page read waits the site's usual pause between jobs. Three jobs in a row that cannot be read or scored, a check or a lost login that cannot be put right, or no AI provider answering end the scoring for that run, with one line saying why. A failure to score a company-site job never stops applications and never counts as a failed job.

### 3.4 The press of "Apply on company site"

With a site listed, a live run presses the site's "Apply on company site" only for an opening whose score from the current resume text is at or above `AI_MATCH_MIN_SCORE` (the owner confirmed this). An opening scored lower, or not scored yet, is not pressed, and one line counts both. On Naukri each press is an application in Naukri's list and one of the day's 50, so this keeps them for jobs that fit. With the site not listed, presses are as today.

### 3.5 Kept scores and the resume

- `data/job-matches.jsonl` stays the scores file. Every score is added as a line, with the hash of the resume text it came from. **The newest line of a job is its score**: nothing reads an older one. The file is only added to, never rewritten, because three sites' runs can write it at once.
- **Memory for matching.** At its start a run loads the newest score of every job. It reuses a score only when the score came from the resume text the run has now. After the resume text changes, no earlier score is reused: each job is scored again the next time a run meets it, and the new score becomes the job's latest. A changed `AI_MATCH_MIN_SCORE` needs no new request, as today.
- **The dashboard keeps the earlier scores.** It shows every job's latest score whichever resume text it came from, marked "from an earlier resume" when that is so, until a run scores the job again.
- **When the resume changed.** `data/resume-state.json` holds the hash of the resume text the last run read, when a run first read it, and the same for the text before it. A run that finds another hash writes the new one and says so in the log, with how many stored scores came from earlier texts. The Health page shows when the resume text last changed, how many scores come from this text and how many from earlier ones, and a line when the text has changed since the last run.
- What is hashed is what the AI reads about the owner: `profile/resume.txt` without its instruction lines and contact details, or the profile when there is no filled resume text. Changing a contact detail or an instruction line changes nothing.

### 3.6 Kept descriptions

The owner's answer: yes, keep each scored job's full description.

- When a job is scored, its description is kept as text, as the site gave it, in `data/job-descriptions/<site>/<job id>.json`, with the job's title, company, link, and the time. One file per job; a job scored again has its file written again. It covers every scored job: the ones applied to on the site, the ones skipped for a low score, and the company-site ones.
- A text is cut at 20,000 characters, as the Emails page's kept texts are.
- The detail panel shows it under **Job description**, read from the file when the section is opened.
- `AI_MATCH_KEEP_DESCRIPTIONS=false` turns the keeping off. It is on by default.
- The text stays on this computer. What goes to the AI is the same text with its contact details replaced, as today. A description that cannot be kept (a full disk, say) is a warning and never loses the score or stops the run.

### 3.7 The dashboard

- **The score's source.** Each job's score comes from the scores file (its newest line), no longer from the application record, so it is always the latest. A row that stands for several postings (Skipped) shows the newest score among them.
- **Applications:** an AI score column (sortable, and in the Columns menu), a filter, and two columns in the exported file (the score, and whether it came from the current or an earlier resume).
- **Skipped:** a Score column (sortable), the same filter, and the line of 3.1 saying which sites' company-site jobs are scored.
- **The filter's choices:** any score; at or above your score (`AI_MATCH_MIN_SCORE`); below your score; 85 or more; 70 or more; not scored.
- **Pipeline:** each card shows the score.
- **Detail panel:** the AI match section shows the latest score, when it was made, and whether it came from an earlier resume; the Job description section shows the kept text.
- **Health:** an AI match block: whether applying is gated, the threshold, each site's company-site setting, the per-run limit, whether descriptions are kept, and the resume facts of 3.5.
- A score shows as a number out of 100, toned by whether it reaches the threshold, with the AI's one-line reason in its tooltip.

### 3.8 Emails: removing addresses before writing

- Each address in the Emails page's list gets **Remove**. A removed address gets no email written and none sent. **Put back** undoes it. A button removes every address the current search shows, after a confirmation.
- The list shows the addresses still in play by default, and has a Removed view with its count. The panel's counts say how many addresses wait for an email and how many are removed.
- An address whose email is already written can be removed too: its email is then never sent, and Put back makes it a draft again. An address already emailed (or whose send may have gone out) cannot be removed, and says so.
- Removing and putting back are refused while emails are being written or sent, as unticking is: press Stop first.
- Stored in `data/email-outbox.jsonl` as a new state, `removed`. Putting back an address that never had an email adds a line that clears it, so the next Write emails writes it.
- The addresses stay on this computer, as today.

### 3.9 Emails: adding addresses by hand

- The Emails page gets **Add email**. It opens a small form: a box for one or more addresses (one per line, or separated by commas, semicolons, or spaces), and three optional lines: the company, the role, and the person's name. A name goes with one address only.
- An added address is listed with the others, marked **Added by hand**, with the company and role typed. It has no job and no description. It shows whatever site the dashboard's site switch is on, since it belongs to none.
- Refused, each with its reason: anything that is not one plain email address; the owner's own address; an address no one reads for applications (no-reply, support, and the like, as the found ones are left out); an address already listed from a job description; an address already emailed.
- Adding a hand-added address again changes its company, role, and name while no email is written for it. Once one is written, the page says to delete the address and add it again.
- **Delete** (hand-added addresses only) takes the address off the list for good, with an email written and not sent. An address whose email went out, or may have, is kept so it is never emailed twice.
- Remove and Put back (3.8) work on hand-added addresses as on the others.
- Kept in `data/email-added.jsonl`, one line per change, the newest line of an address being its state. Like the found addresses, they stay on this computer, are never sent to an AI, and the log only counts them.
- At most 100 addresses a request; the page sends a longer paste in parts.

### 3.10 Emails: the owner's template

- `profile/email-template.txt` is the email the owner writes once, like `profile/resume.txt`. The repository ships `profile/email-template.example.txt` to copy. `EMAIL_TEMPLATE_PATH` names another place.
- **Its form.** Lines starting with `#` are notes and are left out. The first line left is `Subject: ...`; the rest is the body. The tool adds its own sign-off, the owner's name, phone, and address, and the resume PDF, as for every email, so the template ends before the sign-off (one written there is cut, as an AI's is).
- **Three placeholders:** `{name}`, `{company}`, `{role}`, filled from what was typed when the address was added. `{company|your company}` gives the words to use when that detail was not typed. A placeholder with no value and no such words leaves that address's email unwritten, and the page says which detail is missing: nothing with a blank in it is written or sent.
- **Write emails** uses the template for every hand-added address, with no AI request, and the AI for every address found in a job description, as today. Template emails are written first, and they are written even when no AI provider is set or answering.
- The template is read each time Write emails is pressed. The panel says whether it is ready, and what is wrong when it is not: no file, no `Subject:` line, an empty subject or body, a subject over 150 characters or a body over 5,000, a placeholder it does not know, a stray brace, or a part still in [square brackets]. The shipped example holds such parts where the owner's own words go, so an example copied and not rewritten is never sent.
- A written template email shows in the panel like any other: it can be read, ticked out, tested with Send me a test, removed, and sent. Changing the template later does not change emails already written; delete the address and add it again for a new one.
- A template email is the owner's own words, so it is not held to the checks an AI's email gets: the 90 to 230 words, the ban on links, addresses, and phone numbers, and the rule that no two emails are alike.

### 3.11 Naukri's refresh timing out

Since 2026-11-19 about half the Naukri refreshes failed on a 15-second wait, without saying which step. The cause, found from the copy a failed run kept: Naukri now serves two layouts of the profile page, and the refresh knew only the old one. The part: every wait names its step in the failure; a failed step keeps a copy of the page (in the data folder, contact details masked, the newest 10 kept); the refresh finds out which layout it was served and works on both, with the same checks before anything is typed or saved; and its line and record say which layout it met. It was checked with live refreshes on the new layout. The old layout stopped being served during the checks, so its path was last run live before the two flows were joined, and is checked on a made-up page since.

### 3.12 The README, in depth

The README is checked against the code, part by part: every command in `package.json`, every setting, every dashboard page, every data file, and every stop a run can come to that the owner has to act on. What is missing, thin, or out of date is written in, for the earlier work as well as this. Every statement in it is checked against the code it describes.

## 4. Settings and files

| Name | What it is |
| --- | --- |
| `AI_MATCH_COMPANY_SITE_JOBS` | The sites whose company-site jobs are scored: site names, or `none`. `none` by default. |
| `AI_MATCH_COMPANY_SITE_MAX_PER_RUN` | The most requests one run spends scoring company-site jobs. 30 by default; `0` for no limit. |
| `AI_MATCH_KEEP_DESCRIPTIONS` | Whether each scored job's description is kept. `true` by default. |
| `EMAIL_TEMPLATE_PATH` | The owner's email template. `./profile/email-template.txt` by default. |
| `data/resume-state.json` | The hash of the resume text the last run read, when it was first read, and the same for the text before it. |
| `data/job-matches.jsonl` | Unchanged in form: every score, newest line per job wins. |
| `data/job-descriptions/<site>/<job id>.json` | Each scored job's description, one file per job. |
| `data/email-outbox.jsonl` | Gains the `removed` state and the line that clears an address. |
| `data/email-added.jsonl` | The addresses added by hand, one line per change. |
| `profile/email-template.txt` | The owner's email for hand-added addresses. Not in the repository; `profile/email-template.example.txt` is. |

## 5. Calls made (the owner can change any)

1. The flag is the `.env` line `AI_MATCH_COMPANY_SITE_JOBS` (the owner's answer). The dashboard shows it and does not change it.
2. Company-site scoring is separate from `AI_MATCH_JOBS`: it can be on while applying is not gated, and the other way round.
3. Jobs left out at the search are scored after the run's applications, not as they are met, so applications come first.
4. One score per opening and resume text, not per posting.
5. 30 company-site scores a run by default, newest postings first (confirmed).
6. With a site listed, "Apply on company site" is pressed only at or above `AI_MATCH_MIN_SCORE` (confirmed).
7. The scores file is only added to; "the latest score" is its newest line per job. Nothing is deleted when the resume changes.
8. A score from an earlier resume stays visible, marked as such, until the job is scored again.
9. Descriptions are kept one file per job, not in one growing file, so the dashboard reads one when asked and the files of three sites never mix. A setting turns the keeping off.
10. Removed addresses are kept (in a Removed view) so they can be put back, not deleted. A hand-added address can also be deleted for good.
11. A hand-added address is refused when it is the owner's own, a no-reply or support kind of address, already listed, or already emailed.
12. The template is a file the owner writes, as the resume text is. The dashboard reads it and does not edit it.
13. A placeholder left without a value and without fallback words stops that one email from being written, rather than sending a sentence with a hole in it.
14. Template emails are written without the AI, and before the AI's, so a hand-added address never waits for a provider.

## 6. Not built

- Scoring the company-site jobs already on the Skipped page from earlier runs: only jobs a run meets are scored. Many of the old ones are closed.
- Applying on the company's own site. The owner still applies there by hand from the Skipped page.
- Per-site thresholds, and rescoring a job whose description changed.
- Changing `.env` from the dashboard.
- A separate filter for scores from an earlier resume.
- Editing the template on the dashboard, and more than one template.
- The template for addresses found in job descriptions (when the AI cannot write, say): those are written by the AI only.
- Writing an email again from a changed template without deleting the address.
- Reading addresses from a file.

## 7. The owner's answers (2026-11-20)

1. The flag: a line in `.env`. The dashboard switch of the first draft is dropped.
2. "Apply on company site" only at or above the score: yes.
3. 30 company-site scores per run: yes.
4. Keep each scored job's full description: yes (3.6).
5. Include the Naukri refresh fix: yes (3.11).

Left for the owner after the build: whether the template should also be editable on the Emails page; whether a no-reply or support kind of address typed by hand should be accepted; and whether the template should stand in for the AI when no provider answers.

## 8. As built (2026-11-21)

Everything above was built and merged into `main` on 2026-11-21, each part after its own reviews: the Naukri refresh fix (3.11), the Emails page's remove, add, and template (3.8 to 3.10), and company-site scores (3.1 to 3.7). Where the build differs from the sections above, the build is described here, and the README says the same to the owner.

**Company-site scores (3.1 to 3.7)**

- With a site listed in `AI_MATCH_COMPANY_SITE_JOBS`, "Apply on company site" is pressed only for an opening scored at or above `AI_MATCH_MIN_SCORE` from the current resume text, whether or not an AI provider is set. With no provider nothing is scored in the run, so only an opening an earlier run scored at or above the threshold is opened, and a warning says so. When the openings' scores cannot be read, nothing is pressed.
- The limit of `AI_MATCH_COMPANY_SITE_MAX_PER_RUN` counts jobs sent to the AI (a job whose first reply cannot be used is asked about once more), across the jobs scored on an open page and the ones scored after the applications. These requests come from the same daily free quota as the applications' own scores and the answers.
- One score per opening holds for the jobs the search left out, which are scored after the applications. A company-site job whose page or popup the run already had open is scored per posting.
- On Naukri the scored record carries what the job's page said (skills, salary, experience). Indeed's page gives the description only.
- A company-site job that cannot be scored never stops or fails the run: the scorer cannot throw, an error in the scoring step is one warning, and the run goes on to the opens. A Ctrl+C during the scores is recorded as `company-site scores interrupted`.
- The links and email addresses of every description the scoring step reads are kept, scored or not.
- A run with only company-site scoring on records no stored score on the jobs it applies to. A scored company-site job keeps the reason `external_apply`: a later run does not skip it beforehand as a low match.
- A failure to record the resume's state is a warning and never stops a run.
- Kept descriptions: the file is `data/job-descriptions/<site>/j-<job id>.json` (a job id that is not plain lower-case letters, digits, hyphens, and underscores is named by a hash instead). The detail panel shows the text with addresses and phone numbers masked, as every text the dashboard sends; the file itself is unchanged.
- The dashboard: the column and filter are labelled "AI score" on both Applications and Skipped, apart from Naukri's own "Match". The detail panel's older excerpt section is headed "Description (first lines)". A job with no score of its own shows the score and the kept description of another posting of the same Skipped row, marked "Scored on another posting of this opening." The Skipped page's "skipped N times" counts runs. The Skipped line about which sites are scored, and the Health card, show `.env` as it was read when the dashboard started.
- Not run live: the press by score itself. It is checked on a made-up portal and by dry runs, which print how many openings would and would not be opened.

**The Emails page (3.8 to 3.10)**

- Removing: Gmail-refused addresses are refused with `Gmail refused this address for good`. Put back restores a ticked-out email as ticked out. The line that clears an address carries the `removed` state too, so code from before this work never sends or writes to it.
- The list shows the addresses found in the dashboard's date range, site, and search, while Write emails writes to every address in play: the page says "Showing n of m addresses in play" with a Show all button whenever some are hidden, and Remove all's confirmation names the search, site, and dates it covers.
- Adding: an address the owner added before can be given new details by adding it again, also after a run found it in a job description, while no email is written for it. Deleting a hand-added address that a job description also holds leaves it on the list, removed (a Gmail-refused one stays refused); Put back hands it to the AI. A hand-added address Gmail refused can be deleted and added again.
- The template: a filled-in email whose subject or body would be empty or too long is not written, and its address reads "Needs a detail", as one with a missing detail does. A template not saved as UTF-8 is refused. A placeholder with empty fallback words writes nothing in its place. Each written email has "Send me this one", which sends a test copy to the owner's own address only.
- The Links page and its exported file are unchanged; only the Emails export gained a `source` column.
- Not run live: no email was written or sent by any check.

**The Naukri refresh (3.11)**

- The refresh types nothing unless the box holds exactly the headline the page shows, refuses when the box changes before it types, and reads the saved headline back off the reloaded page. A login, a check, or a closed window met while it looks for the headline is reported as itself.
- The new layout was run live many times. The old layout stopped being served during the checks, so its path was last run live before the two flows were joined, and is checked on a made-up page since.

## 9. The owner's answers of 2026-11-21

Asked the three questions left in section 7, the owner answered yes to each: the template is also editable on the Emails page; an address the owner types in is accepted even when it is a no-reply or support kind of address; and when no AI provider answers, the template writes the emails for addresses found in job descriptions too. The owner also asked to have `.env` updated: `AI_MATCH_COMPANY_SITE_JOBS=naukri,indeed,wellfound`, `AI_MATCH_COMPANY_SITE_MAX_PER_RUN=30`, and `AI_MATCH_KEEP_DESCRIPTIONS=true` were added by key, the file before them kept in `data/backups/`.

### 9.1 The template on the Emails page

- The panel gets a **Template** part: the template's text in a box the owner can edit, **Save**, and **Cancel** (back to what is saved). When no template file exists yet, **Start from the example** puts the example's text in the box; nothing is saved until Save.
- Save writes the text to the file `EMAIL_TEMPLATE_PATH` names, the same file the owner can still edit by hand. The file it replaces is kept beside it as `<file>.previous`. The page then says whether the template can be used and, when it cannot, its problem in the words Write emails gives. A template that cannot be used yet is still saved, since the owner may be part way through; Write emails does not use it until it can.
- At most 10,000 characters. Only that one file is ever written: the request carries text, never a path.
- Saving is allowed while emails are being written or sent, and changes no email already written: Write emails reads the template once, when it is pressed.

### 9.2 Addresses typed in by hand

- An address the owner adds by hand is no longer refused for being a no-reply or support kind of address; it gets its email from the template like any other address added by hand.
- Such an address found in a job description is still never written to on its own, as before. The owner can now add it by hand: adding it is no longer refused as already listed, since the page would never write to it otherwise.
- The other refusals stand: not one plain address, the owner's own, already emailed, refused by Gmail for good, and already listed for a found address the page writes to.

### 9.3 The template for addresses found in job descriptions, when no AI provider answers

- Write emails asks the AI for the addresses found in job descriptions, as before. When the AI cannot be used at all (no provider set, or its settings not set up), or no provider answers, the found addresses it has not written are written from the template instead, with the job's company and title as `{company}` and `{role}`. `{name}` has no value for them: its fallback words are used, or that address waits as needing a detail.
- An email the AI wrote that failed its checks twice is not this case: that address waits for a later press, as before.
- These emails are marked "From your template", as the hand-added ones are. The closing message says how many the template wrote for addresses found in job descriptions, and why. When the template cannot be used either, those addresses wait, as before, and the message says both.

### 9.4 Not built

A preview of a filled-in template, more than one template, and a setting to turn 9.3 off.

### 9.5 As built (2026-11-24)

Built and merged on 2026-11-24 after its reviews. Where the build differs from 9.1 to 9.3:

- **The template on the page.** `GET` and `POST /api/emails/template`. The page sends, with the text, the text the box opened with, and the server refuses (409) to replace a file that changed since (edited by hand, or saved from another tab), the page then offering **Load it again** and **Save anyway**. `.previous` is written only when the text differs, and only after the new text is written. Save is held while the box equals what is saved. The route's body limit is 128 KB (two texts of 10,000 characters); a longer text, or one holding a NUL, is refused. With no file yet the page says to press Edit template, then Start from the example.
- **Addresses typed in.** A no-reply or support kind of address is accepted when added by hand. Such an address found in a job description is still never written to on its own, and can be added by hand (it is not refused as already listed). Deleting a hand-added address of that kind that a job description also holds clears it: it stays listed as the found address it was, one the page never writes to, and can be added again; the delete's answer does not count it among the kept. Email rows carry `writesAsFound` (found, and one the page writes to as found) for the page's delete confirmation.
- **The template when the AI cannot be used.** The writer's error carries a cause. `settings` (the settings do not load at all, a problem in any `.env` line): the found addresses wait as before, and the closing message gives the problem. `ai` (the settings load but the AI cannot be used: `AI_PROVIDERS` none, a provider's key or model missing, the resume text and the profile both unreadable), or no provider answering part way through: the template writes the found addresses the AI has not written, with the job's company and title and no name. The closing message says `since the AI cannot be used (...)` or `since no AI provider answered (...)`, and that those emails stay as written. The way back: **Forget this email**, on an unsent email the template wrote for a found address (`POST /api/emails/forget`), clears its entry so the next press of Write emails hands the address to the AI; it is refused for an AI-written email, for a hand-added address's email, and for anything already emailed or refused by Gmail.
- Not run live: no email was written or sent, and no template saved, on the owner's data by any check of this part.
