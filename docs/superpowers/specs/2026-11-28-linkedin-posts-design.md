# LinkedIn posts: search, scan, score, and email: design

Asked by the owner on 2026-11-28. The owner handed over the how ("use your own intelligence and optimise this wherever needed") and asked for the plan and then the build, so the calls in section 6 are the builder's, made as the owner would have made them from what they said; the owner can change any. Section 9 lists what only the owner can answer, to be asked once at the end.

## 1. What the owner asked for, in their words

Search LinkedIn posts with some search terms and filters, newest first; scan each post; get the emails or links from it. Many posts are job openings: scan those with the AI to learn whether a post is a job posting and, if so, how well it matches the resume. If it matches to a certain score and the post gives an email, email it, with the resume, "according to the job", and move on. Even when a post gives no email or link, save the post's link with the AI score. A new tab on the dashboard lists the posts with their scores, their emails and links, and which ones were emailed.

## 2. Why, and what success looks like

The tool applies on three job sites and emails the addresses found in their job descriptions. Many openings never reach a job site: recruiters and founders post them on LinkedIn with "send your resume to ...". The owner wants those too, with the same resume and the same one-email-per-address care, and a place to see what was found. Success: after a morning run, the Posts tab lists the day's hiring posts that fit the resume, the ones with an address have an email written (or sent, when the owner turns that on), and the owner can open the rest and act by hand.

## 3. What exists today, and what this change touches

- **Three job sites** (`src/portals/*`), each a `Portal` driven in the tool's own Chrome over a saved login (`launchNaukri`, the one launcher every site uses; `data/<site>/browser-profile`, or `data/browser-profile` for Naukri). `PortalId` is `'naukri' | 'indeed' | 'wellfound'`, the sites the tool applies on; the dashboard's site switch, the daily caps, the run files, and the syncs are built around them. LinkedIn is not a site the tool applies on, and must not become one here: posts are a source of addresses and links, not of applications.
- **The AI match** (`src/matching/job-matcher.ts`): one request scores a job's description against the resume text (score, summary, met, gaps) with the candidate text from `candidateFor(profile, resume)`; the description's contact details are replaced first (`redactContacts`). Scores are kept in `data/job-matches.jsonl` with the resume text's hash and reused until the text changes.
- **Links and addresses** found in a description go to `data/jd-contacts.jsonl` (`JdContactLine`: kind, value, site, jobId, title, company, applicationId `<site>:<jobId>`, at) and the full text to `data/jd-texts.jsonl` when it held an address; the Links and Emails pages list them.
- **The Emails page** writes one email per address (the AI from the kept text, or the owner's template), sends from the owner's Gmail with the resume PDF, and keeps one email per address ever (`data/email-outbox.jsonl`). It is the only thing that sends.
- **The dashboard** is a plain-JS set of pages under `src/dashboard/public/js/pages`, registered in `router.js`, each over a route of `src/dashboard/routes.ts`; data comes from `src/dashboard/aggregate.ts` and the stores.
- **Spikes**: `scripts/naukri-spike.ts` and `indeed-spike.ts` studied each site's pages before its portal was built (saved copies under the data folder, structure only).

The change touches: a new source module under `src/portals/linkedin/` (the session, the search page, the post reader, selectors), a new scanner under `src/matching/` (the post prompt and its parser), a new command (`posts`), new settings, a new store (`data/linkedin-posts.jsonl` and `data/linkedin-post-runs.jsonl`), the contacts' `site` widened to take `linkedin`, the Emails page's "Found in" for a post, a new dashboard page (Posts) with its routes, the Health page, `check-login` and `browser` for LinkedIn, the README, and `.env.example`.

## 4. Goals, non-goals, anti-goals

Goals: find the newest hiring posts for the owner's search terms; tell job posts from the rest with the AI and score the job posts against the resume; keep every post's link, addresses, links, verdict, and score on a Posts tab; email the addresses of the posts that fit, through the same emailing as today; spend as little of the free AI quota and of LinkedIn's patience as the result allows.

Non-goals: applying on LinkedIn (Easy Apply or otherwise); reading LinkedIn's Jobs pages (this is about posts); liking, commenting, connecting, or messaging anyone; reading a post's comments (addresses in comments are others' replies, not the poster's ask); scanning the owner's own feed; running on a schedule by itself (the owner schedules, or runs it, as with everything else).

Anti-goals (a failure even if it works): an email to an address the owner did not mean, or a second email to anyone; a post's text or an address reaching an AI service or a log line unredacted; LinkedIn restricting the owner's account because the tool behaved like a bot; a run of the job sites stopped or slowed by this.

## 5. Approaches considered

- **A. Drive the owner's logged-in LinkedIn in the tool's browser and read the posts search page** (`linkedin.com/search/results/content/?keywords=...&sortBy="date_posted"&datePosted="past-24h"`), scrolling to load more, expanding each post's "...more", and reading its text, author, time, and link from the page. The same way the three sites are driven; no key, no new dependency; what the owner would see is what the tool reads. Fragile to LinkedIn changing its page (every site is; the selectors live in one file and a spike confirms them first). **Chosen.**
- **B. LinkedIn's own internal API from the logged-in session** (the "Voyager" calls the page makes). Structured answers and fewer page loads, but undocumented, bound to a session token, changed without notice, and calling it directly is the clearest bot signal a session can give. Dropped.
- **C. A web search engine for `site:linkedin.com/posts hiring ...`.** No LinkedIn login and no risk to the account, but search engines index posts late and partly, cut the text, give no date filter worth the name, and refuse automated queries. Dropped; it also misses the point of "the latest posts".

## 6. Design

### 6.1 The run

`npm run posts` (`tsx src/cli.ts posts`; LinkedIn is its only source, so no `--portal`). One run:

1. Opens the tool's Chrome over `data/linkedin/browser-profile` (the same launcher and settings as every site). With no saved login it stops and says to run `npm run check-login:linkedin` (which opens LinkedIn for the owner to log in once, as for the other sites). A page asking for a verification, a code, or a check, or a redirect to the login page, stops the run with one line saying what LinkedIn showed; nothing is retried in that run.
2. For each search line in `LINKEDIN_POST_SEARCHES` (a list separated by semicolons, for example `hiring react developer; hiring node.js developer; frontend developer openings`), in order: opens the posts search with the line as the keywords, sorted by date, with the date filter `LINKEDIN_POST_DATE` (`past-24h` by default; `past-week`, `past-month`), scrolls to load posts, and reads each post in turn, newest first, up to `LINKEDIN_POST_MAX_PER_SEARCH` (20) posts per line and `LINKEDIN_POST_MAX_PER_RUN` (40) per run. Between posts and between scrolls it waits a random `LINKEDIN_MIN_DELAY_MS` to `LINKEDIN_MAX_DELAY_MS` (4,000 to 9,000). It presses nothing but each post's own "...more" to reveal its full text.
3. For each post it reads: the post's id (the activity id in its `data-urn`), its link (`https://www.linkedin.com/feed/update/urn:li:activity:<id>/`), the author's name and headline (from the post's header) and profile link, the age LinkedIn shows ("3h", "1d"), and the full text. A post seen before (same id, or the same text under another id, as a repost is) with a score from the current resume text is not read again and costs nothing. Fewer than `LINKEDIN_POST_MIN_WORDS` (15) words: kept, not scanned (not a job post).
4. Locally, before anything leaves the machine, it takes the post's email addresses and links out of the text (`extractContacts`, the same as for a job description; LinkedIn's own `lnkd.in` short links and `linkedin.com` links are kept as links, since they often lead to the application form), numbers them in the order found, and makes the copy the AI gets: each address replaced by `[email 1]`, `[email 2]`, and so on, each link by `[link 1]`, `[link 2]`, phone numbers by `[phone]`. The AI can then say which address an opening uses without ever seeing one.
5. The AI scan: one request per post, with the candidate text and that copy, asking in one reply: is this a job posting (a role someone is hiring for, not an "I got a job", "open to work", or advice post); and for each opening the post lists (one, usually; a recruiter's digest may list several, each with its own address) the role, the company (only when the post names it), the location and work mode (`remote`, `hybrid`, `onsite`, `unknown`) when stated, any eligibility limit the post states (a citizenship, a work permit, a country the applicant must be in, a notice period), which placeholder address and link that opening says to apply through (`[email 2]`, `[link 1]`), how it asks to apply (`email`, `link`, `comment`, `message`, `unknown`), and the match score 0 to 100 against the resume with a one-line summary and up to five met and five gap points, the same rubric as the job sites' scores. The reply is JSON; an unusable reply is asked for once more from the same provider; a second failure leaves the post `unscored` with the reason. No provider answering ends the scanning for the run (the posts already read are kept with their addresses and links, unscored), and the run says so.
6. The post is written to `data/linkedin-posts.jsonl` (6.4). An opening **fits** when its score is at or above `LINKEDIN_POST_MIN_SCORE` (`AI_MATCH_MIN_SCORE` by default, 60), its location fits (6.1a), and it states no eligibility limit. For each fitting opening that names an address, that one address (the first it names) becomes an address the Emails page writes to (6.3), with that opening's role and company; an opening's other addresses, an opening that fits but names only a link, an opening below the score or elsewhere, and a post that is not a job post are saved on the Posts tab only. A post is counted as fitting when any of its openings fits.

### 6.1a Where the job is

The job sites limit the search by place (`NAUKRI_LOCATIONS`, `INDEED_LOCATIONS`, Wellfound's remote places); LinkedIn's post search has no place filter, so a hiring post for an onsite role in another country, or one open only to a country's citizens, scores as well as any. Such a post must not be emailed. `LINKEDIN_POST_LOCATIONS` (a comma list; by default the places of `NAUKRI_LOCATIONS`; `any` turns the rule off) says where the owner can work. An opening's location fits when the post states no location, or says remote (with no country limit against the owner), or names a place in the list (matched as the job sites match places, by word); an onsite or hybrid role somewhere else does not fit, and the Posts tab says "elsewhere". An opening with a stated eligibility limit never fits; the tab shows the limit.
7. The run ends with one line per search (`"hiring react developer": 20 posts, 12 new, 7 job posts, 3 fit, 2 with an address`) and one for the run; a start and a finish line go to `data/linkedin-post-runs.jsonl` for the dashboard. `Ctrl+C` finishes the post in hand and stops.

Pace and restraint, because LinkedIn restricts accounts it takes for bots: the browser is the tool's stealth build as for every site; the run reads, scrolls, and expands, and nothing else; the pauses above; at most the posts above; one search page per line; no more than one run at a time (a run-in-progress file, as the sites have); and the README says plainly that LinkedIn may restrict an account driven by a program, so the owner runs this a few times a day at most, and never alongside browsing LinkedIn by hand in the tool's window.

### 6.2 The AI's answer, and the quota

- The scan reuses the matcher's candidate text, provider chain, rubric words, cooldown waits, and the one-retry rule (`job-matcher.ts`), with its own prompt and parser (`src/matching/post-scanner.ts`). Each post costs one request (two when the first reply is unusable), from the same daily free quota as the sites' scores and answers; `LINKEDIN_POST_MAX_PER_RUN` bounds it, and a stored verdict costs nothing.
- Not sent to the AI, ever: the author's name and headline (not needed for the verdict), addresses and phone numbers (replaced by numbered placeholders), links (replaced by numbered placeholders), the post's id and link. The same holds when an email is later written from the post (6.3).
- A reused verdict: a post read again under the current resume text, or a repost (same text) of a scored post. After the resume text changes, a post met again is scored again, and the Posts tab marks older scores "from an earlier resume", as the Skipped page does.

### 6.3 Emailing

- A fitting opening's address is recorded the way a job description's address is: a `jd-contacts.jsonl` line with `site: 'linkedin'`, `jobId: <post id>`, `applicationId: linkedin:<post id>`, `title: <the role the AI gave, or "the role in your post">`, `company: <the company the AI gave, or empty>`, and, in `jd-texts.jsonl`, the post's text with its links replaced by `[link]` (the Links page gets the links themselves from their own lines). The author's name is never the company and never reaches the email writer, the template's `{company}`, or the log: an email about "the role at Priya S." must be impossible. The Emails page then lists the address like any found one: Write emails has the AI write to it from the post's text (the same prompt, "Job: <role> at <company>" with the company left out when none was named, the post as the description), or the owner's template when the AI cannot be used (`{company}` then takes its fallback words); Send all sends it with the resume PDF; one email per address ever; Remove, Put back, Forget as for any found address. A no-reply or support kind of address is left out as for any found address.
- Every link found in such a post goes to the Links page the same way, and every address the post holds beyond the one queued per opening is listed on the Posts tab (and can be added by hand on the Emails page).
- `DRY_RUN=true` (the same line the sites use) makes `npm run posts` read and score as a live run does and write the Posts store, but queue no address and send nothing: the way to see what a search finds before anything is emailed.
- `LINKEDIN_POST_SEND_EMAILS` (false by default): when true, the run, once its scan is done, writes and sends the emails for the addresses it just queued itself, through the same `EmailOutreach` (the same writer, template, Gmail settings, daily cap `EMAIL_MAX_PER_DAY`, pauses, and one-email-per-address rule), so the owner's "email them and move on" holds without a dashboard press. Because the dashboard's Emails page may be writing or sending at the same moment, both take a lock file (`data/email-outbox.lock`, held while writing or sending, stale after 20 minutes): the one that finds it held waits up to a minute and then gives up with one line, and nothing is sent twice. The run never sends to an address it did not queue in that run. With the setting false (the default), the addresses wait on the Emails page for the owner's Write emails and Send all, which is the safer start for a new source; the README says the one line that turns sending on.

### 6.4 Kept data

`data/linkedin-posts.jsonl`: one line per read of a post, the newest line per post id being its state:

| field | what |
| --- | --- |
| `id` | the activity id |
| `url` | the post's link |
| `search` | the search line that found it |
| `author` | `{ name, headline?, url? }` as the post shows |
| `age` | LinkedIn's own words ("3h") and, when it can be worked out, the posting time |
| `text` | the full text, at most 6,000 characters (the Posts tab shows it; the AI gets the redacted copy) |
| `textHash` | for reposts |
| `emails`, `links` | what was found, as found and in the order numbered (`links` with the shown words) |
| `verdict` | `{ job: boolean, openings: [{ role?, company?, location?, workMode?, limit?, applyHow, emailRef?, linkRef?, score, summary, met, gaps, fits: boolean, why?: 'score' \| 'elsewhere' \| 'limit' \| 'no address' }], provider, model }`, or `{ unscored: <reason> }`; `emailRef` and `linkRef` are the numbers of 6.1 step 4 |
| `queued` | the addresses the run handed to the Emails page (none in a dry run) |
| `resumeHash` | the resume text the score came from |
| `runId`, `at` | |

`data/linkedin-post-runs.jsonl`: a start and a finish line per run (the searches, the counts of 6.1 step 7, the stop reason). `data/linkedin/browser-profile`: the saved login. `run-state-linkedin-posts.json`: the run in progress. The post's text and addresses stay on this computer; the Posts tab shows the text with addresses and phone numbers masked, as every text the dashboard sends.

### 6.5 The Posts tab

A new page, **Posts**, in the dashboard's side bar after Emails, over `GET /api/posts` (page, pageSize, sort, filters, `format=csv`) and `GET /api/posts/:id` (the detail).

```
Posts                                          [search posts]   7d 30d 90d All

LinkedIn posts found by npm run posts (LINKEDIN_POST_SEARCHES), newest first. Job posts are scored
against your resume; the ones that fit and give an address are on the Emails page. 83 posts, 31 job posts.

Job posts | All | Fit (score ≥ 60) | With an address | Emailed | Not a job       [AI score ▾]

Posted   Author                 Post                                  Search              Job?        AI score  Emails   Links
2h ago   Priya S. · Talent...   We are hiring a Senior React dev...   hiring react dev    Job post    82        1 Ready  1
5h ago   Acme Labs              Open role: Node.js backend engin...   hiring node.js      Job post    74        1 Sent   0
9h ago   Rohan M.               Thrilled to share I joined...         hiring react dev    Not a job   –         0        0
1d ago   Dev Hiring             Looking for frontend devs, DM me...   frontend openings   Job post    55        0        0
```

- Columns: Posted (LinkedIn's age, with the time when known), Author (name, headline in the tooltip), Post (the first words; opens the detail), Search, Job? (chip: Job post / Not a job / Unscored, with the AI's reason; a post with several openings says so), Where (the best opening's location and work mode; "elsewhere" or the limit when that is why it does not fit), AI score (the best opening's, the score chip of the other pages: toned by the threshold, dashed when from an earlier resume), Emails (the count, and the state of its emailing from the outbox: Waiting, Ready, Sent, Removed), Links (count), Open (the post, in a new tab).
- The view buttons: Job posts (the default), All, Fit, With an address, Emailed, Not a job; the AI score filter of the other pages; the search box over the text, the author, the role, and the company; the dashboard's date range (by when the post was read); sorts by Posted and AI score.
- The detail panel: the post's text (masked), the author with a link, each opening (role, company, location and work mode, any limit, how to apply, the score, the summary, met and gaps, and whether it fits and why not), the addresses with their emailing state and a Copy button (the one queued marked), the links, Open post, and when it was read and from which search.
- The exported file: one row per post with the verdict, the score, the addresses, and the links.
- Health: a **LinkedIn posts** card: the last run (when, posts read, job posts, fit, addresses queued, emails sent by the run), the login's state as the last run saw it, the searches, and the sending setting.
- The Emails and Links pages: a post's row shows a LinkedIn chip and "post by <author>" that opens the post, in place of a job's title.

### 6.6 Settings and commands

| Setting | Default | What |
| --- | --- | --- |
| `LINKEDIN_POST_SEARCHES` | (none) | The search lines, separated by semicolons. `npm run posts` needs at least one. |
| `LINKEDIN_POST_DATE` | `past-24h` | LinkedIn's date filter: `past-24h`, `past-week`, `past-month`. |
| `LINKEDIN_POST_MAX_PER_SEARCH` | `20` | Posts read per search line. |
| `LINKEDIN_POST_MAX_PER_RUN` | `40` | Posts read per run (and so the most AI requests a run spends on posts, two per post at worst). |
| `LINKEDIN_POST_MIN_WORDS` | `15` | Shorter posts are kept but not scanned. |
| `LINKEDIN_POST_MIN_SCORE` | `AI_MATCH_MIN_SCORE` | An opening at or above it, in a place that fits, with no eligibility limit and with an address, goes to the Emails page. |
| `LINKEDIN_POST_LOCATIONS` | the places of `NAUKRI_LOCATIONS` | Where you can work (comma list): remote, a stated place in the list, or no stated place fits; `any` turns the rule off. |
| `LINKEDIN_POST_SEND_EMAILS` | `false` | `true`: the run writes and sends the emails it queued, through the Emails page's own emailing. |
| `LINKEDIN_MIN_DELAY_MS`, `LINKEDIN_MAX_DELAY_MS` | `4000`, `9000` | The pause between posts and between scrolls. |

Commands: `npm run posts`; `npm run check-login:linkedin`; `npm run browser:linkedin` (the plain window over the saved profile, as for the sites); `npm run spike:linkedin` (6.7).

### 6.7 The spike, before the scanner is trusted

LinkedIn's page is known from experience, not from this project's own study: the posts search at `/search/results/content/`, posts in `div.feed-shared-update-v2[data-urn]`, the text in the update's `.update-components-text`, the "...more" control `.feed-shared-inline-show-more-text__see-more-less-toggle`, the author in `.update-components-actor__title` and `__description`, the age in `.update-components-actor__sub-description`, and more posts loading on scroll. `scripts/linkedin-spike.ts` (`npm run spike:linkedin -- search "<words>"`) opens the saved profile, runs one search, scrolls twice, saves a masked copy of the page under `data/linkedin/study/`, and prints the structure it found: how many posts, which of the selectors above matched, the first post's field lengths, never the text. The selectors live in `src/portals/linkedin/selectors.ts` alone, so a changed page is a one-file fix, as for the sites. The owner's login is needed before the spike and the first live run can be made (section 9).

### 6.8 What a run must never do

Apply, like, comment, connect, follow, or message; open a post's comments; read anything outside the search page and the posts on it; send to an address it did not queue in that run; send twice to anyone; send the author's name, the post's addresses, or its links to the AI; print an address, a name, or a post's text in the log (counts only); run while another `posts` run is going.

## 7. Calls made (the owner can change any)

1. Posts are a source, not a site: `PortalId` and the site switch stay as they are; the contacts' `site` takes `linkedin` so the Emails and Links pages list what posts hold.
2. One AI request answers both "is it a job post" and the score, to halve the quota spent.
3. Sending is off by default (`LINKEDIN_POST_SEND_EMAILS=false`): the first runs let the owner see the posts, the scores, and the written emails before anything goes out; one line turns it on.
4. A post that fits but asks to apply by a link, a comment, or a message is saved with that fact; nothing is pressed or written on LinkedIn.
5. The run reads at most 40 posts a run and 20 a search, with 4 to 9 seconds between actions, and stops at the first check or login page.
6. `past-24h` is the default date filter, since the owner asked for the latest posts and runs this daily.
7. A repost (the same text) reuses the score and does not cost a request; its addresses are the same addresses, so one email.
8. The Posts tab shows the post's text with addresses and phone numbers masked, like every text the dashboard sends; the addresses themselves are listed in their own column and on the Emails page.
9. No "hide" or "not interested" action on the Posts tab in this first build (section 8).
10. A post is scored per opening, with numbered placeholders standing for its addresses and links in what the AI reads, so a recruiter's digest of several openings emails the right address for each fitting opening, and one address per opening. (From the builder check.)
11. An opening in a place the owner cannot work, or with a stated eligibility limit, is never emailed, whatever its score; `LINKEDIN_POST_LOCATIONS` says where the owner can work, with the Naukri places as the default. (From the builder check.)
12. The author's name is never the company and never reaches the AI or the log; the post's links are replaced in the text the email is written from. (From the builder check.)
13. `DRY_RUN=true` scans and scores but queues and sends nothing.

## 8. Not built

Hiding or marking posts on the tab; reading comments; a second source (X, Reddit, Telegram); applying on LinkedIn; scheduling; a per-search threshold; following a post's link to a form.

## 9. Questions for the owner (asked once, at the end)

1. The tool needs a saved LinkedIn login: `npm run check-login:linkedin` opens LinkedIn in the tool's window for you to log in once. Until then the spike and the live run cannot be made; everything else is built and checked on made-up pages.
2. Which search lines to start with: the plan puts three in `.env` from your resume's keywords (`hiring <main stack>`), which you can change.
3. Sending is off by default; say when to turn `LINKEDIN_POST_SEND_EMAILS` on.

## 10. As built (2026-11-28)

Built on `feat/linkedin-posts`, reviewed task by task and as a whole, and checked against LinkedIn itself over the owner's saved login. Where the build differs from sections 6 and 7, this section says how and why.

1. **LinkedIn's real page differs from the one this design assumed.** LinkedIn serves a new page build with generated class names, in at least two variants, one with `data-view-name` attributes and one without. The reader finds a post as a `[role="listitem"]` holding one `[data-testid="expandable-text-box"]`, the author as the first link to a person's or company's page before the text, the age as a short token such as `5h •`, and the logged-in state by the messaging link. The text box is clamped by its style but holds the whole post, so **a run presses nothing on LinkedIn**: it does not press "... more", and it scrolls only the results pane (`main#workspace`), which loads more posts as it scrolls.
2. **LinkedIn gives no post id or post link on the page.** A post is known by a content id: `c` and the first 16 hex characters of the SHA-256 of its author's page path and its text. An edited post reads as a new one. A post's link (Find on the Posts, Emails, and Links pages) is a LinkedIn posts search for its first eight plain words, which finds it.
3. **An opening fits on its score, its place, and no limit (6.1 step 6).** The address only decides whether it is handed to the Emails page, so the run's "fit" and "with an address" counts differ, and a strong match that asks for a link, a comment, or a message shows as fitting.
4. **A limit is one the candidate does not meet.** The AI reads the candidate's profile and states a limit only for citizenship, a work permit or visa, a country or region of residence, or a remote opening open only to people elsewhere. A notice period, a joining date, experience, and skills are never a limit, so "immediate joiners" or "Remote (India)" posts are not dropped for an owner in India.
5. **Short posts.** A post under `LINKEDIN_POST_MIN_WORDS` with no email address is kept unscored with the reason, and counted as short; a post holding an email address is scanned whatever its length.
6. **At the start, a missing login or a check stops the run** with one line naming `npm run check-login:linkedin` and exit 1, with no prompt; the same as in the middle of a run.
7. **Privacy additions.** For a person author, the author's name is masked in the AI's copy and in the text kept for the email writer, and an AI company equal to the author's name is dropped; a company page's name stays its company. Addresses written as `hr [at] acme [dot] com` are read as addresses. The email writer leaves out " at <company>" when the post names none.
8. **Dry runs do not use up posts:** the next live run reads them again, reuses their verdicts without asking the AI, and queues their addresses.
9. **The outbox lock** (`data/email-outbox.lock`) is renewed every minute while held, taken at once from a process that is gone, and the run's Write step reads each address again before its draft, so a removal made on the Emails page meanwhile is kept.
10. **Checked live on 2026-11-28:** the spike over the owner's login (6 posts on load, 12 and 18 after two scrolls, names, headlines, ages, whole texts), a capped dry run (5 posts read and scored, 3 job posts, 1 fitting, no address, nothing queued), and the Posts page and Health on the owner's data. **Not run live:** a run without `DRY_RUN` (the owner's first one, after choosing search lines) and sending from the run.
