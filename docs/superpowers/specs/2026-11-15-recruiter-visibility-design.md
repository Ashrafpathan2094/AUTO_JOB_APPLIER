# Bringing recruiters to the profile: design

Asked by the owner on 2026-11-15: "make a script that updates the profile of all the 3 websites so that recruiters are able to easily find us", to be run every morning, every half hour from 9:00 to 12:00, plus group C of `docs/feature-research-2026-11-15.md` (profile refresh with a before-and-after view, Naukri invites and recommended jobs as job sources, a keyword check, and a check of the visibility settings). The owner asked for it built without a design round; the calls below are the builder's, and the owner can change any.

## What each site's refresh does (facts seen live on 2026-11-15, read-only)

- **Naukri.** Recruiters can sort and filter their resume search by how recently a profile was updated, and Naukri's FAQ says recruiters are more likely to view recently updated profiles. The profile page (`/mnjuser/profile`) has a "Resume headline" widget (`#lazyResumeHead`) whose edit control (`span.edit[aria-label="Edit resume headline"]`) opens a drawer (`.resumeHeadlineEdit`) with `textarea#resumeHeadlineTxt` (`maxlength="250"`) and a Save button (`button[type="submit"]`). The page's own reply from `/cloudgateway-mynaukri/resman-aggregator-services/v1/users/self/dashboard` carries `dashBoard.mod_dt` (the profile's last change, India time, as `YYYY-MM-DD HH:MM:SS.0`), `totalSearchAppearancesCount`, and `profileViewCount`. The refresh adds a full stop to the end of the headline, or takes the one it added last time away, saves, and reads `mod_dt` again: the refresh counts only when `mod_dt` moved. A headline already at 250 characters with no full stop is saved as it is, and the record says whether `mod_dt` moved.
- **Indeed.** Indeed's matching for employers in India weighs "how recently job seekers have been on the site". The profile page (`profile.indeed.com`) shows a "Sourcing status" button whose label says "Employers can find you" when the resume is searchable. The refresh checks the login (a results page), opens the profile page, and reads that label. Nothing is changed on Indeed.
- **Wellfound.** Opening `wellfound.com/jobs` while logged in makes the page send `LastActiveUpdate`, whose reply carries `candidateLastActiveUpdate.lastActive`: Wellfound records the visit as activity. The same page shows the job-search status button ("Open to offers", "Ready to interview"; "Closed" hides the profile), and `ProfileCompletenessWidget` lists `pendingProfileCompletenessSteps`. The refresh opens the jobs page, waits for `LastActiveUpdate`, and reads the status and the pending steps. Nothing is changed on Wellfound.

Each run of `npm run refresh` covers the sites in `REFRESH_SITES` one after the other, never waiting for a key press: a site whose login has expired, or that shows a check, is recorded as needing the owner and left. A site whose run is going (its run-state file is fresh) or whose saved browser is open elsewhere is left for the next refresh. The first Naukri refresh of each India day also records a profile-performance snapshot (the sync's three search-impression and match-score calls), so the Visibility page has a daily figure without a full sync.

## Records and dashboard

- `data/profile-refresh.jsonl`: one line per site per refresh: when, the site, the result (`refreshed`, `visited`, `unchanged`, `login_needed`, `check_shown`, `busy`, `failed`), a one-line detail, and what the site showed (Naukri: `mod_dt` before and after, the search-appearance and profile-view counters, the headline change; Indeed: the sourcing status; Wellfound: last active, the status, and the number of pending profile steps). No personal values: the headline text is never stored.
- Health page: a Profile refresh block per site (last refresh, its result, and a warning when a visibility setting is off or a login is needed).
- Visibility page: the refreshes of the last days, the profile's last change, Naukri's daily search appearances before the first refresh and since, and a keyword check (the skills the descriptions read ask for most, and whether the profile has them).

## Scheduling

`npm run refresh:schedule` registers a Windows Task Scheduler task that runs `npm run refresh` every `REFRESH_SCHEDULE_EVERY_MINUTES` (30) from `REFRESH_SCHEDULE_FROM` (09:00) to `REFRESH_SCHEDULE_TO` (12:00) each day, only while the owner is logged on (the browser must be visible: Naukri refuses a hidden one), starting a missed run when the computer is next available, never two at once. Output goes to `data/refresh.log`. `npm run refresh:unschedule` removes it.

## Naukri invites and recommended jobs

`NAUKRI_SOURCES` (default `nvites,recommended,search`) sets where a Naukri run takes jobs from, in order: NVites (recruiter invites in the Naukri inbox, read from the inbox's own reply, `applyUrlData.jobId`), then the recommended-jobs page (its reply, `/jobapi/v2/search/recom-jobs`, has the same job fields as the search), then the keyword search. A job met twice is taken once. Every rule that applies to searched jobs (exclusions, the company limit, AI match, the daily limit) applies to these too. The recruiter's name, email, and the consultancy are never stored.

## Calls made

- A full stop at the end of the headline is the change: it is the smallest edit that moves `mod_dt`, and it is taken away on the next refresh, so the headline alternates between two versions that read the same.
- Indeed and Wellfound are visited, not edited: neither showed a field whose save is known to raise the profile in recruiters' searches, and both count visits as activity.
- The schedule runs every day, weekends included, and refreshes all three sites each time; `REFRESH_SITES` narrows it.
- The Naukri sources default to all three, invites first, since the owner asked for invited jobs first.
