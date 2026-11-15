# Feature research, 2026-11-15

What the tool does, what the records said on 2026-11-15, every feature worth adding with the evidence for it, the order to build them in, and what to avoid. The appendix keeps the detailed research notes and their sources, for reference when a feature is built.

Sources: the repository (README, the nine design specs under `docs/superpowers/specs/`, the code), counts from the `data/` folder (counts only: no titles, companies, emails, or links), and web research done on 2026-11-15. Free tiers, limits, and site details change often: check them again before building on them.

Chosen for building on 2026-11-15: group A (quick wins) and group C (bring recruiters to you), with a command that refreshes the profile on all three sites.

## Contents

1. [What the tool does today](#1-what-the-tool-does-today)
2. [What the records said](#2-what-the-records-said-2026-11-15)
3. [Every feature worth adding](#3-every-feature-worth-adding)
4. [The order to build them in](#4-the-order-to-build-them-in)
5. [What to avoid](#5-what-to-avoid)
6. [Open questions](#6-open-questions)
7. [Appendix: research notes](#appendix-research-notes)

## 1. What the tool does today

- **Applies on three sites**, each with its own command and settings, all three able to run at once:
  - **Naukri:** answers the screening-question chat.
  - **Indeed:** fills "Easily apply" forms; the owner ticks its "I'm not a robot" box.
  - **Wellfound:** applies in the job's popup, with a note the AI writes.
- **Answers questions** from the owner's rules, then saved answers, then a chain of free AI services (Groq, then Gemini, then OpenRouter, moving on when one hits its limit), then a guess.
- **AI match** (built; off on 2026-11-15) scores each job description against the resume and skips weak fits.
- **Safety limits:** dry runs; caps per run, per day, and per company, including Naukri's 50 a day; an application whose outcome was unclear is never retried; the browser hides that a program drives it; logins are saved between runs.
- **Syncs** each site's application statuses and Naukri's profile-visibility figures.
- **Dashboard:** 11 pages, with notes, tags, follow-up dates, and CSV export.
- **Emails** the addresses found in job descriptions from Gmail, with an AI-written email and the resume PDF.
- **Company-site jobs:** presses the site's "Apply on company site" so Naukri marks the job, and lists the job on the Skipped page.

## 2. What the records said (2026-11-15)

| | Naukri | Indeed | Wellfound |
|---|---|---|---|
| Live applications by the tool | 146 | 12 | 29 |
| Applications the site lists | 156 | 39 | 33 |
| Recruiter responses | 8 (5%): 1 shortlisted, 1 contacted | 1 viewed, 2 not selected | 2 accepted, 3 rejected |

- **8 Naukri responses is too few to prove anything.** Two hints:
  - Jobs applied to within a day of posting got a response 2 times out of 8, against 4 out of 134 for older ones.
  - None of the 19 jobs where Naukri said the experience did not match got a response.
  - The number of applicants, and Naukri's own match rating, made no visible difference.
- **Old postings:** 54 of the 142 Naukri applications that Naukri's list matches went to postings more than a week old. Every application went out between 11 a.m. and 11 p.m., from runs started by hand on 6 different days.
- **132 openings apply only on the company's own site** (115 on Naukri, 17 on Indeed): the biggest pool the tool cannot reach. 134 more jobs were skipped by the per-company cap.
- **Answers:** 405 answers to 233 differently worded questions.

  | Answered by | Share |
  |---|---|
  | AI | 45% |
  | Saved answers | 23% |
  | The owner's rules | 13% |
  | Wellfound notes | 12% |
  | Plain guesses | 7% (28 answers) |

- **Manual tracking is almost unused** (2 stars, 2 stage changes), so automatic tracking helps more than more manual fields.
- **AI match** had scored 14 jobs, all in dry runs; 6 of them scored under 50.
- **Naukri visibility** at the newest sync: 237 search appearances in 7 days, 2,800 in 90 days, 55 recruiter actions in 90 days.
- **Defects found:**
  - The built-in `github` AI provider no longer works: GitHub Models was retired on 2026-07-30 ([GitHub changelog](https://github.blog/changelog/2026-07-30-github-models-is-now-retired/), checked).
  - Indeed lists an "Employer reached out" status ([Indeed help](https://in.indeed.com/help/job-seekers/articles/4412589551757-my-jobs-managing-applied-jobs?hl=en&co=IN)) that no stage rule in `src/dashboard/aggregate.ts` recognises, so such an application would stay at Applied. Not yet seen in the records.
  - 5 Wellfound jobs failed on the Phone box (3) or the note box (2).

## 3. Every feature worth adding

**Size:** S = a few files; M = a new module plus dashboard parts; L = a new site or a new subsystem.

**Evidence labels:** *study* = independent research; *vendor* = a company's own data, often correlation only. Most outside data comes from US companies; figures specific to India are scarce.

### A. Quick wins

1. **Turn on AI match** (a setting). Do a dry run first (`DRY_RUN=true AI_MATCH_JOBS=true` and a small cap), then choose the threshold. It keeps the 50 daily slots for jobs that fit, and also catches jobs whose required experience does not match.
2. **Only fresh Naukri postings** (a setting): `NAUKRI_JOB_AGE_DAYS` at 1 to 3. On Wellfound, applications sent on a job's first day got a match 8.56% of the time, against 4.64% for a month-old job ([vendor](https://wellfound.com/blog/how-small-application-changes-create-20-better-results-wellfounds-data-deep)).
3. **Clean up the AI providers** (S): remove the dead `github` address (`src/config/env.ts`); Cerebras, Mistral, and Hugging Face are reported to need a card or bought credits now; add two free providers that need no card, Cloudflare Workers AI (roughly 650 short calls a day) and NVIDIA NIM (needs a phone check); update the README's provider table to match.
4. **Count "Employer reached out" as contacted** (S), in the stage rules in `src/dashboard/aggregate.ts`.
5. **Fix Wellfound's Phone box and note box** (S): the cause of the 5 failed jobs.
6. **Check whether Groq caches the prompts** (S). The prompts already start with the part that never changes (`src/ai/prompt.ts`), and Groq says cached tokens do not count toward its limits ([docs](https://console.groq.com/docs/prompt-caching)). Logging `cached_tokens` from each reply shows whether the free plan gets it.

### B. Spend the daily slots on better jobs

7. **Freshness-first queue** (M). Read the whole search, then apply to the newest and best-scoring jobs first. Record each application's posting age, applicant count, weekday, and hour. The runner today applies in the order the search returns jobs (`src/runner/run.ts`), so the site's own ranking decides which jobs get the daily slots. Field experiments show applicants crowd onto new postings ([study](https://john-joseph-horton.com/papers/competition-avoidance-vs-herding-in-job-search-evidence-from-large-scale-field-experiments-on-an-online-job-board/)).
8. **Ghost-job and repost score** (M). Lower the priority of jobs that are reposted often, are old, or are at companies that never answered. About a fifth of postings may never lead to a hire ([study](https://arxiv.org/abs/2410.21771)).
9. **Scam flags** (S to M): fees; contact only by WhatsApp or Telegram; a big brand's name on a free-mail address; pay per task; an outsized salary; "clone and run this repo" assignments (fake developer interviews used to spread malware: [Microsoft, 2026](https://microsoft.com/en-us/security/blog/2026/03/11/contagious-interview-malware-delivered-through-fake-developer-job-interviews)). Never auto-apply to or email a flagged job. In an Indeed India survey, 93% of job seekers had met suspicious offers ([vendor](https://cxotoday.com/research/indeed-report-job-scams-erode-trust-as-50-of-indian-job-seekers-struggle-to-spot-real-recruiters/)).
10. **Guard against hidden instructions in job descriptions** (S). The AI reads every description for scores, notes, and emails; flag hidden text, or text that gives the AI orders, before it reaches the AI.
11. **Free pre-filter before the AI score** (S to M). Check skill overlap locally first, so only plausible jobs use up the free AI quota.

### C. Bring recruiters to you

12. **Daily Naukri profile refresh** (S to M). Re-save the profile or re-upload the resume each day, and show search appearances before and after on the Visibility page. Naukri's own FAQ says recruiters are more likely to view recently updated profiles ([official](https://www.naukri.com/faq/job-seeker-getting-around-naukri)). Three public scripts already do this.
13. **Naukri invites, recruiter messages, and recommended jobs as job sources** (M). Apply to invited jobs first: a recruiter has already looked.
14. **Keyword check** (S). Compare the keywords recruiters searched for (already on the Visibility page) and the skills in every job description read against the profile. Suggest only skills that are true.
15. **Visibility-settings check** (S). The Health page warns when any of these is off: Indeed's "Employers can find you" or "Ready to work"; Wellfound's "Ready to interview"; Wellfound's Featured status, which lasts 4 weeks and has to be renewed.

### D. Follow through after applying

16. **Gmail reply tracker** (M). Read the inbox over IMAP with the existing app password. Rules sort first; the AI sees only the sender, subject, and preview, with contact details removed. It suggests stage changes and alerts on interview and assessment emails. In a study of 11.6M messages on a freelance site, reply speed predicted hiring ([study](https://business.vanderbilt.edu/news/2026/07/23/go-ahead-and-reply-to-that-email-right-now-it-may-get-you-hired/)).
17. **Notifications** (S to M), through a free Telegram bot or Windows pop-ups: a run summary; a login that expired; Indeed's box waiting; status changes; recruiter emails.
18. **One follow-up per outreach email** (S, after item 16): 5 to 7 working days later, in the same thread, cancelled by any reply. The evidence for follow-ups is weak, so only one.
19. **Keep the full description of every job applied to** (S). Today only 600 characters are kept unless the description held an email address; postings disappear when they close.
20. **Interview prep pack** (S to M), made when a job reaches Shortlisted: the job's skills mapped to topics; where the resume falls short; practice questions; stories from the resume in situation, task, action, result form. Interviews come a median of about 6 days after applying ([vendor](https://huntr.co/research/job-search-trends-q1-2025)).

### E. Reach more jobs

21. **Name the system behind each company-site job** (S): Greenhouse, Lever, Ashby, Workday, and so on, read from the link and counted on the Skipped page. This shows which adapters are worth building.
22. **Fill Greenhouse, Lever, and Ashby forms** (L). None needs a candidate account. Their submission APIs need the employer's own key ([Greenhouse docs](https://docs.greenhouse.io/job-board.html)), so the browser form is the only way. Dry run with review first; hand over when the site emails a code. Employer career sites converted at 6.42% against 3.82% on job boards ([vendor](https://huntr.co/research/job-search-trends-q2-2026)). Each site plugs in through `src/portals/portal.ts` plus one line in `src/portals/sites.ts`, so this can be one more "site" whose search is the Skipped list.
23. **Instahyre** (M to L): an Indian tech job site; applying from a list already matched to the profile, close to how the Wellfound adapter works.
24. **LinkedIn Easy Apply** (L): the biggest pool, with a form like Indeed's. LinkedIn says its limits are aimed at automation, and users commonly report restricted accounts. Off by default with a low cap.
25. **Workday** (L): the system Indian candidates visit most (Similarweb estimate). It needs an account per employer: fill the form and stop before Submit.
26. **Remote job boards as job sources** (S to M, after item 22): RemoteOK, We Work Remotely, and Himalayas have free feeds, and their jobs link out to the systems in item 22.
27. **Later:** Foundit, Hirist, YC's Work at a Startup.

### F. Better applications

28. **A tailored resume PDF for each job** (M), for emails and company-site forms (Naukri, Indeed, and Wellfound send the profile's resume). Reorder the summary and skills, invent nothing, check every line against `resume.txt`. Tailored resumes reached interviews 1.6 to 1.9 times as often ([vendor](https://huntr.co/research/job-search-trends-q2-2026), correlation); writing help raised hires by 8% in a field experiment ([study](https://arxiv.org/abs/2301.08083)).
29. **Reuse answers for reworded questions** (M). A saved answer is reused only for the exact wording today (`src/core/question-key.ts`); matching rewordings means fewer AI calls and the same answers on every site.
30. **Short resume summary for questions** (S): about 300 tokens of facts made once, sent with each screening question instead of the whole resume; the match score still reads the full resume. Eases Groq's 8,000 tokens a minute.
31. **Review queue for chosen jobs** (M), for example scores of 85 or more, or Wellfound notes: the run prepares, the owner approves on the dashboard, the next run sends. Not Naukri, whose questions come live in a chat. Wrong answers and invented content are the most common complaints about auto-apply tools.
32. **A screenshot of every submission** (S), not only of failures.
33. **Record which resume version each application used** (S). Telling a 3% response rate from 6% takes about 750 applications per version, so comparing versions is long-term.

### G. Run it hands-off

34. **Scheduler** (S to M): Windows Task Scheduler jobs that run only while logged in (the browser must be visible), waking the PC if needed; an early run for fresh postings and one in the afternoon; each checks the logins first.
35. **Dashboard controls** (M): Run and Stop for each site; retry a failed job after a rule is added (future work in the first spec). A "Save as rule" button on Answers would reverse the dashboard design's rule that the dashboard never edits the profile.
36. **`npm run doctor`** (M): check each site's pages before a run and alert when one has changed.
37. **A local AI as the last provider** (S): Ollama with a 3 to 4 billion parameter model never hits a rate limit and keeps email text on the PC.
38. **Data backup** (S): a dated copy of the records, without the saved browser logins.

### H. Decide better

39. **Results page** (M): response rates with confidence ranges by site, AI score band, posting age, applicant count, hour applied, keyword, and resume version; applications silent for 38 days marked as such. Naukri's sync already stores the applicant count, the early-applicant flag, and the match flags for each application.
40. **Referral helper** (M): import LinkedIn's own connections export, match it to companies in the queue and on Skipped, suggest asking for a referral before applying to a high-scoring job; the AI drafts, the owner sends. Contacts stay on the PC and never go to the AI. In Ashby's data, referred candidates got offers 7.3% of the time against 0.2% ([vendor](https://www.ashbyhq.com/talent-trends-report/reports/referrals)).
41. **Company card and market view** (M): Wellfound's stage, size, and funding; layoffs in the last 12 months (layoffs.fyi, free with credit); salary ranges from descriptions that state one; the skills asked for most. AmbitionBox and Glassdoor have no public data access, so link out.
42. **If others will use the tool:** fill `resume.txt` and `profile.yaml` from a PDF resume (future work in the first spec), and a setup wizard.

## 4. The order to build them in

1. The quick wins (items 1 to 6).
2. Scheduler and notifications (items 34 and 17): catching fresh postings needs runs nobody starts by hand, and Indeed's box needs someone to know it is waiting.
3. Freshness-first queue, scam flags, and the hidden-instruction guard (items 7, 9, 10).
4. Naukri upkeep (items 12 to 14).
5. Gmail reply tracker, then the one follow-up (items 16 and 18).
6. Full job descriptions and the prep pack (items 19 and 20).
7. Company-site jobs: name the systems, then Greenhouse, Lever, and Ashby, with tailored PDFs (items 21, 22, 28).
8. The results page once enough responses exist; then Instahyre, LinkedIn, or Workday.

## 5. What to avoid

- **Invented content and wrong default answers:** the top complaints in reviews (one tool was criticised for answering "Yes" by default). The plain guess (a random option, or "Yes" in a text box) had answered 28 questions by 2026-11-15; rules for the questions under Needs a rule on the Answers page cut it.
- **Live AI help during interviews:** in a Greenhouse survey, 65% of hiring managers said they had caught candidates using AI deceptively ([vendor](https://www.greenhouse.com/newsroom/an-ai-trust-crisis-70-of-hiring-managers-trust-ai-to-make-faster-and-better-hiring-decisions-only-8-of-job-seekers-call-it-fair)).
- **Sites not worth adding:** Glassdoor (Indeed's jobs and login); Apna, TimesJobs, Hirect; iimjobs (mostly management roles); Turing, Uplers, Arc (vetting networks, not applications); Internshala and Unstop (freshers only).
- **Paid services:** Pushover; none of the WhatsApp options is reliably free.

## 6. Open questions

1. LinkedIn: worth the risk to the account, or left out?
2. May the dashboard edit the rules and settings? The dashboard design said no.

---

## Appendix: research notes

The notes below are the detailed findings behind section 3, kept with their sources. "Read 11-15" means a page had no date and was read on 2026-11-15. "3p" means a third-party page, not the vendor's own.

### A1. Other auto-apply tools and job-search copilots

**Status of some products (2026-11-15):** Massive's homepage now describes sourcing experts for AI labs; whether its job product still runs is unconfirmed ([usemassive.com](https://usemassive.com), [review, Sep 2026](https://scoutify.com/blog/massive-review/)). Wonsulting dropped bulk auto-apply in August 2025 ([post](https://www.wonsulting.com/blog/why-we-deprecated-our-job-auto-apply-tool-and-what-works-better)). Sonara is reported to have stopped as an independent product ([LoopCV](https://blog.loopcv.pro/what-happened-to-sonara/)). BulkApply's domains did not resolve.

**Features by category:**

- **Discovery:** scanning company career pages and ATS feeds at scale (JobCopilot, [site](https://jobcopilot.com); AIHawk, [repo](https://github.com/feder-cr/Jobs_Applier_AI_Agent); career-ops, [repo](https://github.com/career-ops-hq/career-ops); JobNavigator, [repo](https://github.com/vesaias/JobNavigator)). Indian boards: Morrow covers Instahyre, Hirist, Cutshort ([repo](https://github.com/GuptaSoujanya/Morrow)); a 280-star Playwright repo covers Wellfound and Instahyre ([repo](https://github.com/Anshul439/job-auto-apply)). Naukri announced its own career agent "Neo" and AI mock interviews in July 2026 ([YourStory](https://yourstory.com/2026/07/naukri-launches-ai-recruitment-platform-india)).
- **Matching:** scores with matched and missing skills (Jobscan, [site](https://www.jobscan.co)); hard rules before any AI is spent (AutoApply, [repo](https://github.com/Liam-Frost/AutoApply); ai-job-search, [repo](https://github.com/ai-job-search-dev/ai-job-search)); company and title blocklists (LoopCV, [site](https://www.loopcv.pro); NopeRi, [repo](https://github.com/Traverser25/NopeRi)); ghost-job and still-open checks (career-ops, JobNavigator); detecting the ATS of a posting (Jobscan).
- **Resume and cover letter:** per-job tailoring in almost every product (Huntr, Simplify, AIApply, JobCopilot, Jobscan); a fact-check guard against invented skills (career-ops, ai-job-search, JobAppAgent [repo](https://github.com/vaibhavarora14/job-application-agent)); several resume profiles and A/B tests (LazyApply, [site](https://lazyapply.com); LoopCV).
- **Applying:** filling company career-site forms (Simplify names Greenhouse, Workday, Lever, Ashby, iCIMS, Jobvite, Taleo: [llms.txt](https://simplify.jobs/llms.txt); Huntr; Careerflow). Review-before-submit (Jobscan, [page](https://jobscan.co/auto-apply); JobAppAgent; GodsScion `stop_before_submit`, [repo](https://github.com/GodsScion/Auto_job_applier_linkedIn)). Answers that learn from edits (JobCopilot); unanswered questions written to a file (EasyApplyJobsBot, [repo](https://github.com/wodsuz/EasyApplyJobsBot)). Proof of submission (Scale.jobs screenshots, [site](https://scale.jobs); AIHawk page text plus screenshot).
- **Tracking:** inbox reading to update statuses (JobNavigator, AutoApply, career-ops); results by resume and by source (LoopCV); contacts, goals, salary from the description, reminders (Teal, [Chrome store](https://chromewebstore.google.com/detail/teal-free-job-search-cont/opafjjlpbiaicbbgifbejoochmmeikep)).
- **Outreach:** referral and hiring-manager emails (LazyApply, JobCopilot, LoopCV, Jobright, Wonsulting, Careerflow, Simplify).
- **Interview:** mock interviews and prep from the job description (AIApply, JobCopilot, LoopCV, Careerflow, Wonsulting, Jobscan, career-ops); debriefs (Final Round AI, [site](https://www.finalroundai.com)).
- **Operations:** scheduled runs (Myjobb at 6 a.m. IST; autopilot-jobhunt nightly, [repo](https://github.com/tarunlnmiit/autopilot-jobhunt)); Telegram alerts with replies such as "apply to #N" (NopeRi, JobNavigator, autopilot-jobhunt); Naukri profile refresh ([navchandar/Naukri](https://github.com/navchandar/Naukri), [naukri-resume-action](https://github.com/Prateek-Wayne/naukri-resume-action), [HireMeMaybe](https://github.com/Barkat444/HireMeMaybe), which re-uploads the resume and rotates the headline; NaukriAutomation toggles a trailing "." on the headline, [repo](https://github.com/deepanshu1420/NaukriAutomation)); tests that fail when Naukri changes its API (NopeRi).

**Unusual ideas:** career-ops checks whether a posting is legitimate, re-checks it is live, and classifies employer replies. ai-job-search treats every posting as untrusted and flags hidden text or instruction-like lines (prompt injection). NopeRi applies on Naukri without a browser and answers from a cache, then common patterns, then one batched AI call, then a guess. Morrow reports success only with page evidence and puts questions it cannot answer in an "Action inbox". AutoApply shows the source and confidence of every answer and auto-submits only on proven sites. One Naukri repo stops completely at the first warning from the site.

**Pain points users report:** invented schooling or skills (JobCopilot and Massive reviews, [Trustpilot](https://www.trustpilot.com/review/jobcopilot.com)); "Yes" as a wrong default and failed name fields (LazyApply, [Trustpilot](https://www.trustpilot.com/review/lazyapply.com)); settings ignored, wrong countries, closed jobs (JobCopilot reviews, Sep to Nov 2026); applying to one job over 100 times, or weeks late (Massive reviews); volume without results ("zero job interview" after three months; Wonsulting: "quantity without quality just means you get rejected faster"); employer backlash against automated applications ([HN](https://news.ycombinator.com/item?id=42559048), 2024); account restrictions (LinkedIn tells restricted users to disable automation, [help](https://www.linkedin.com/help/linkedin/answer/90586); a Naukri bot's README warns of restrictions, [repo](https://github.com/lordzohar/Naukri-autoapply-bot)); cloud IP addresses blocked by Naukri (NopeRi).

### A2. Job sites and company career-site systems

**Job sites** (Similarweb estimates for October 2026; "#n" is the rank among job sites in India):

| Site | Apply on site | How applying works | Login | Notes | Verdict |
|---|---|---|---|---|---|
| LinkedIn | Partly | Easy Apply form; saved answers ([help](https://www.linkedin.com/help/linkedin/answer/a512353)) | Password, Google, Apple | Daily and speed limits aimed at automation; users report about 50 a day ([LoopCV](https://loopcv.pro/guides/linkedin-easy-apply-limit)); about 160M Indian members ([YourStory](https://yourstory.com/2025/09/india-linkedin-biggest-market-country-manager-networking-platform)) | Biggest pool; account-restriction risk |
| Foundit | Yes | Apply in app or site | OTP by phone or email | #13 | Medium; poorly documented |
| Instahyre | Yes | Matched list: View, then Apply ([help](https://help.instahyre.com/en/article/explore-matching-opportunities-1s98q42/)); cannot withdraw | ? | #23; unofficial JSON feed, rate-limited ([Apify](https://apify.com/neverempty/instahyre-jobs)) | Add |
| Hirist.tech | Yes | Apply | Email | #94; owned by Naukri's parent Info Edge since 2019; paid "Early Applicant" add-on | Later |
| Cutshort | Yes | Express interest; screening chat ([FAQ](https://cutshort.io/faq)) | ? | #57; tech only | Low |
| iimjobs | Yes | Apply | Email | #73; management roles | Skip |
| Shine | Yes | ? | ? | #17 | Later |
| TimesJobs | ? | ? | ? | #377 | Skip |
| Apna | Yes | Apply or "Call HR" | Phone OTP | #16; mostly blue- and grey-collar | Skip |
| Internshala | Yes | Written answers when asked | Google or email | #8; freshers and interns | Freshers only |
| Glassdoor India | Partly | Easy Apply or external | Indeed account ([Reworked](https://www.reworked.co/employee-experience/glassdoor-folds-into-indeed/)) | Indeed's jobs appear there | Skip |
| Unstop | Yes | One-click in hiring drives | ? | Students and freshers | Freshers only |
| Hirect | App | Chat with founders | ? | Cut 40% of staff in 2022 | Skip |
| Uplers, Turing, Arc.dev | No | Vetted networks: tests, then matched | — | — | Skip |
| YC Work at a Startup | Yes | One profile; apply to listings; founders reach out | ? | 26% of traffic from India | Maybe |
| RemoteOK, We Work Remotely, Himalayas | No | Link out to employers | — | Free JSON or RSS ([RemoteOK](https://remoteok.com/api), [WWR](https://weworkremotely.com/remote-job-rss-feed), [Himalayas](https://himalayas.app/api)) | Job feeds only |

**Company career-site systems:** every major system keeps its apply API behind the employer's own key, so automating "Apply on company site" means filling each system's hosted form in the visible browser. Their job-listing APIs are public and useful for descriptions and questions.

| System | Public jobs API | Apply via API without employer key | Account needed | URL pattern | Notes |
|---|---|---|---|---|---|
| Greenhouse | `boards-api.greenhouse.io/v1/boards/{token}/jobs`, `?questions=true` gives the form's questions ([docs](https://docs.greenhouse.io/job-board.html)) | No | No | `boards.greenhouse.io/{token}/jobs/{id}`, `job-boards.greenhouse.io`, `?gh_jid=` on company sites | Invisible reCAPTCHA; sometimes an emailed code ([help](https://support.greenhouse.io/hc/en-us/articles/115005448066)) |
| Lever | `api.lever.co/v0/postings/{site}` ([repo](https://github.com/lever/postings-api)) | No (employer key) | No | `jobs.lever.co/{site}/{id}` | The API omits custom questions |
| Ashby | `api.ashbyhq.com/posting-api/job-board/{name}` ([docs](https://developers.ashbyhq.com/docs/public-job-posting-api)) | No | No | `jobs.ashbyhq.com/{org}/{id}` | Spam filter can reject real candidates at strict settings ([docs](https://docs.ashbyhq.com/job-board-application-spam-protection)) |
| Workday | Undocumented listing endpoint used by the site itself | No | Yes, per employer | `{tenant}.wd{N}.myworkdayjobs.com/{site}` | Same wizard everywhere: account, information, experience, questions, disclosures, review |
| SmartRecruiters | `api.smartrecruiters.com/v1/companies/{id}/postings` | No | No | `jobs.smartrecruiters.com/{Company}/{id}` | DataDome bot protection on application flows (Feb 2026) |
| Zoho Recruit | None public | No | Optional | `*.zohorecruit.com` / `.in` | |
| Darwinbox | None found | No | Likely | `*.darwinbox.in` | Web firewall with bot blocking |
| Keka | Unofficial JSON per board | No | ? | `{board}.keka.com/careers/jobdetails/{id}` | |
| iCIMS | HTML list only | No | Yes | `*.icims.com/jobs/{id}` | Long multi-step forms |
| SAP SuccessFactors | Employer only | No | Usually | Employer's domain, `/job/{title}/{id}/` | |
| Oracle Taleo | None | No | Usually | `*.taleo.net` | Older system |
| Oracle Recruiting Cloud | None | No | No (emailed code) | `*.oraclecloud.com/hcmUI/CandidateExperience/...` | |
| Workable | Per-company widget | No | No | `*.workable.com` | |

Which systems Indian employers use: no survey exists. Rough measures: Indian candidate traffic (Similarweb) puts Workday first (about 12.5M visits), then Darwinbox, Greenhouse, SmartRecruiters, iCIMS, Ashby, SuccessFactors, Lever, Zoho Recruit, Taleo. The best measure is a count of the hosts in the tool's own Skipped company-site rows.

**Naukri extras:**

- Profile refresh: Naukri's FAQ says "recruiters are more likely to view recently updated profiles" ([FAQ](https://www.naukri.com/faq/job-seeker-getting-around-naukri)); its blog says recruiters seek profiles "active on Naukri recently" ([blog](https://www.naukri.com/blog/the-hidden-demand-for-candidates-on-naukri/)); recruiters can filter their resume search by freshness and last-active date ([recruiter FAQ, 2016](https://recruiterfaq.naukri.com/2016/12/29/what-is-resume-freshness), [Resdex](https://www.naukri.com/blog/resdex-enterprise-search-smarter-reach-faster-and-operate-efficiently-2/)). Naukri publishes no figures on how much it helps.
- Recommended jobs: "best-matched jobs based on your profile and your activity" (FAQ); the 50-a-day cap still applies ([FAQ](https://www.naukri.com/faq/job-seeker-search-how-many-jobs-can-i-apply-to-in-a-day-/-month)).
- Recruiter messages and invites (NVites): jobs and chats sent privately; invites arrive by email, app notification, and the Naukri inbox ([recruiter zone](https://recruiterzone.naukri.com/coming-soon-nvite-an-optimized-and-efficient-way-to-reach-candidates-on-naukri/)).
- Paid only: FastForward (Resume Display, Priority Applicant), RecruiterConnection, Naukri360 Pro with the "Neo" auto-apply agent.

**Indeed extras:** "Ready to work" works only when the resume is searchable ([India page](https://in.indeed.com/career-advice/finding-a-job/ready-to-work)); searchability is the "Employers can find you" setting. Indeed's employer matching in India uses keywords, search activity, and "how recently job seekers have been on the site" ([Smart Sourcing](https://in.indeed.com/insights/recruit-smarter-not-harder-with-the-ai-efficiency-of-indeed-smart-sourcing)), then employers invite candidates to apply. My jobs statuses include "Application viewed", "Not selected by employer", and "Employer reached out".

**Wellfound extras:** company pages show size, stage, total raised, valuation, rounds, and badges such as "YC Funded". Profile status "Ready to interview" and "Open to offers" show the profile to recruiters; "Closed" hides it ([help](https://help.wellfound.com/article/1029-how-do-i-adjust-my-profile-status)). Featured status lasts 4 weeks and is renewed from a notice on the jobs page; featured candidates get more messages and should reply within a week ([help](https://help.wellfound.com/article/788-what-happens-when-i-start-being-featured), [renewal](https://help.wellfound.com/article/1017-how-do-i-reactivate-my-featured-status)). Applications expire after two weeks of inactivity ([help](https://help.wellfound.com/article/769-how-do-i-apply-to-a-job)).

### A3. Response-rate evidence

| Topic | Finding | Evidence |
|---|---|---|
| Timing | Early helps a little: Wellfound matches 8.56% on day one, 7.65% at three days, 4.64% at a month. Competition arrives early. | [Wellfound](https://wellfound.com/blog/how-small-application-changes-create-20-better-results-wellfounds-data-deep) (vendor); [field experiments](https://john-joseph-horton.com/papers/competition-avoidance-vs-herding-in-job-search-evidence-from-large-scale-field-experiments-on-an-online-job-board/) (study) |
| Tailoring | 1.6 to 1.9 times the interview rate; writing help +8% hires; the "75% rejected by ATS" claim has no source | [Huntr](https://huntr.co/research/job-search-trends-q2-2026) (vendor); [experiment](https://arxiv.org/abs/2301.08083) (study); [Enhancv](https://enhancv.com/blog/does-ats-reject-resumes/) (vendor) |
| Notes and letters | Specific notes help where a field exists (Wellfound 5.39% to 6.55%); AI letters have weakened the signal | [Wellfound](https://wellfound.com/blog/how-small-application-changes-create-20-better-results-wellfounds-data-deep) (vendor); [preprint](https://arxiv.org/html/2509.25054v2) (study) |
| Follow-ups | No study for job applications; one follow-up within two weeks, by email | Survey (old); sales data |
| Referrals | Offers 7.3% vs 0.2%; hires 11 times as often | [Ashby](https://www.ashbyhq.com/talent-trends-report/reports/referrals), [Gem](https://app.gem.com/blog/key-takeaways-from-the-2026-recruiting-benchmarks-report) (vendor) |
| Volume vs quality | 0.5% of board and careers-page applications end in offers; applicants per opening in India more than doubled since 2022 | [Gem](https://app.gem.com/blog/key-takeaways-from-the-2026-recruiting-benchmarks-report); [People Matters](https://www.peoplematters.in/news/recruiting-and-onboarding/applicants-per-job-double-in-india-intensifying-job-search-pressure-linkedin-47949) (vendor) |
| Ghost jobs | 18 to 22% of postings may never hire | [Greenhouse via Fox](https://www.fox5ny.com/news/ghost-jobs-greenhouse-analysis) (vendor); [preprint](https://arxiv.org/abs/2410.21771) (study) |
| Scams in India | Fees, offers without interviews, chat-app tasks, free-mail brand recruiters, outsized salaries, OTP requests, malware take-homes; report at cybercrime.gov.in or 1930 | [ThePrint](https://theprint.in/india/over-100-job-fraud-websites-promising-quick-money-for-work-from-home-blocked-for-laundering-money/1874090); [Naukri Security Centre](https://company.naukri.com/landing-page/fakejobtrend/new/index.html); [Indeed India survey](https://cxotoday.com/research/indeed-report-job-scams-erode-trust-as-50-of-indian-job-seekers-struggle-to-spot-real-recruiters/); [Microsoft](https://microsoft.com/en-us/security/blog/2026/03/11/contagious-interview-malware-delivered-through-fake-developer-job-interviews) |
| Company and salary data | AmbitionBox (Info Edge) and Glassdoor: no public API; Levels.fyi data is paid; layoffs.fyi free with credit; only 18.3% of Indian software postings show a salary | [Levels.fyi](https://www.levels.fyi/offerings/data/); [layoffs.fyi](https://layoffs.fyi/); [Indeed Hiring Lab](https://cxotoday.com/press-release/indias-job-market-cools-but-tech-roles-continue-to-hire-indeed-hiring-lab/) |
| Interview prep | Interviews come a median of 6 days after applying (90th percentile 38) | [Huntr](https://huntr.co/research/job-search-trends-q1-2025) (vendor) |
| Reply tracking | Tools filter by rules, label with a model, match to an application, suggest a status | [Simplify](https://help.simplify.jobs/articles/0236686-email-integration); [Fiverr study](https://business.vanderbilt.edu/news/2026/07/23/go-ahead-and-reply-to-that-email-right-now-it-may-get-you-hired/) |
| Analytics | Career sites 6.42% vs boards 3.82%; Wellfound 5.20% vs Indeed 3.27%; hybrid 6.07% vs remote-only 3.53%; resume summaries with numbers 7.24% vs 4.13% | [Huntr](https://huntr.co/research/job-search-trends-q2-2026) (vendor) |

### A4. Free AI and automation building blocks

**Free LLM services (2026-11-15; card needed = not free):**

| Service | Card | Limits | Base URL |
|---|---|---|---|
| Groq | No | Per model: 30 requests a minute, 1,000 a day, 8K tokens a minute, 200K a day ([docs](https://console.groq.com/docs/rate-limits)); automatic prompt caching for gpt-oss models, cached tokens not counted toward limits ([docs](https://console.groq.com/docs/prompt-caching)) | `https://api.groq.com/openai/v1` |
| Gemini | No | Shown only inside AI Studio; 3p: 3.5 Flash-Lite about 15 a minute, 500 a day | `https://generativelanguage.googleapis.com/v1beta/openai` |
| OpenRouter `:free` | No | 20 a minute, 50 a day without bought credits ([docs](https://openrouter.ai/docs/api-reference/limits)) | `https://openrouter.ai/api/v1` |
| Cloudflare Workers AI | No | 10,000 neurons a day, reset 00:00 UTC (roughly 650 short calls) ([pricing](https://developers.cloudflare.com/workers-ai/platform/pricing/)) | `https://api.cloudflare.com/client/v4/accounts/<ACCOUNT_ID>/ai/v1` ([docs](https://developers.cloudflare.com/workers-ai/configuration/open-ai-compatibility/)) |
| NVIDIA NIM | No (phone check) | About 40 a minute (3p) | `https://integrate.api.nvidia.com/v1` |
| Cohere trial | No | 1,000 calls a month ([docs](https://docs.cohere.com/docs/rate-limits)) | `https://api.cohere.ai/compatibility/v1` |

Reported as no longer free: Cerebras (credit only after a payment method, [docs](https://inference-docs.cerebras.ai/support/rate-limits)), Mistral (API needs billing, [docs](https://docs.mistral.ai/admin/billing-usage/usage-limits)), Hugging Face (no monthly credits for free users, [docs](https://huggingface.co/docs/inference-providers/pricing)), SambaNova, Chutes, Ollama Cloud. GitHub Models retired on 2026-07-30.

**Local models:** Ollama serves an OpenAI-compatible API at `http://localhost:11434/v1`, chat and embeddings ([docs](https://docs.ollama.com/api/openai-compatibility)); granite4.2:3b (2.2 GB) and qwen3.5:4b (3.3 to 4 GB) suit an 8 GB laptop; LM Studio warns structured output is unreliable under 7B ([docs](https://lmstudio.ai/docs/developer/openai-compat/structured-output)).

**Matching without chat calls:** Gemini embeddings (free), Cloudflare `@cf/baai/bge-m3`, Jina (free tokens), transformers.js and Ollama embeddings (local), Orama and MiniSearch for keyword ranking (local). A cheap pipeline: keyword overlap first, then embedding similarity, then the AI score for the top band only.

**AI browser agents for unknown forms:** Stagehand (TypeScript; can take an existing Playwright page; works with Groq, Gemini, Ollama), Midscene.js (TypeScript; needs a vision model), Playwright MCP (a tool server), browser-use and Skyvern (Python). Fixed adapters for Greenhouse and Lever, with AI only for unknown fields, are the safer path.

**Resume files:** Playwright's `page.pdf()` (headless only, so a separate headless launch); JSON Resume schema 1.7.1 with `resumed`; pdfmake and pdf-lib; pdf-parse to read a PDF resume.

**Notifications:** Telegram Bot API (free, about 1 message a second per chat, files up to 50 MB, [FAQ](https://core.telegram.org/bots/faq)); ntfy.sh (free, 250 messages a day, [docs](https://docs.ntfy.sh/publish/)); Discord webhooks; node-notifier for Windows pop-ups; Gmail to self (shares the 500 a day). WhatsApp: nothing reliably free. Pushover: paid.

**Scheduling on Windows:** `Register-ScheduledTask` with `-LogonType Interactive` (runs only when the user is logged on, so the browser is visible), `-StartWhenAvailable` (runs a missed start later), `-WakeToRun`, and a set `-ExecutionTimeLimit` ([docs](https://learn.microsoft.com/en-us/powershell/module/scheduledtasks/new-scheduledtasksettingsset)). Laptops with Modern Standby may ignore wake timers; check with `powercfg /waketimers`.

**Reading Gmail:** IMAP is always on in Gmail ([help](https://support.google.com/mail/answer/7126229)); the existing app password works at `imap.gmail.com:993`; Gmail's IMAP accepts Gmail search syntax (`X-GM-RAW`) ([docs](https://developers.google.com/workspace/gmail/imap/imap-extensions)); imapflow and mailparser (MIT). The Gmail API needs OAuth, and tokens of unverified apps expire after 7 days.
