# Wellfound: what its pages showed (2026-11-06 and 2026-11-07)

Read with the tool's own launcher (installed Chrome, visible, the saved profile `data/wellfound/browser-profile` in the main data
folder, logged in by the owner). Read only: nothing was typed, and nothing that reads Send or Submit was pressed. Stripped copies
of the pages are in `data/wellfound/study/` (recon-* and phase0-*). No check (Cloudflare Turnstile or other) appeared on any page.

## 1. The jobs feed

- `https://wellfound.com/jobs` ("Startup Jobs | Wellfound"): the home page goes there when logged in. It follows the owner's
  saved Wellfound preferences (role, place, skills, experience) and shows the "Open to offers" switch.
- Next.js with Apollo: the page's data is in `__NEXT_DATA__.props.pageProps.apolloState.data` and in
  `window.__APOLLO_CLIENT__.cache.extract()`, one entry per object, keyed `<Type>:<id>`.
- Page one held 15 `JobListingSearchResult` entries (fields: `id`, `autoPosted`, `atsSource`, `jobType`, `liveStartAt`,
  `lastRespondedAt`, `locationNames`, `acceptedRemoteLocationNames`, `primaryRoleTitle`, `remote`, `remoteConfig`, `slug`,
  `title`, `reposted`, `currentUserApplied`, `isBookmarked`, `compensation`, `equity`), 14 `StartupSearchResult` entries (`id`,
  `startupId`, `name`, `slug`, `logoUrl`, `highConcept`, `companySize`, `locationTaggings`, `highlightedJobListings`, and news
  fields), 5 `ScreeningQuestion` entries, a `SavedSearch`, and the signed-in `User` and `Candidate` (personal data: never read).
- Job links have the form `/jobs/<id>-<slug>` (17 on page one).

## 2. Search addresses

- `/jobs?q=software` is the same preference feed: Wellfound has no keyword search address.
- Role pages exist and are server-rendered with job links: `/role/software-engineer` (43 job links),
  `/role/l/software-engineer/india` (36, "Software Engineer Jobs in India"), `/role/r/software-engineer` (31, remote).
- Read 2026-11-07 (copies in `data/wellfound/study/roles-*`): a role page's `__NEXT_DATA__` Apollo data holds the page's jobs as
  `JobListingSearchResult` entries (37 on page one of software-engineer in India) with `id`, `slug`, `title`, `description`
  (the full text, plain, no markup: 1,400 to 7,300 characters; 6 of 37 held a link in their text, 2 an address), `jobType`,
  `liveStartAt`, `locationNames`, `primaryRoleTitle`, `remote`, `remoteConfig`, `acceptedRemoteLocationNames`,
  `compensation`, `yearsExperienceMin`, `yearsExperienceMax`, `atsSource`, `autoPosted`, `isBookmarked`; no
  `currentUserApplied` there. The companies are `StartupResult` entries (`id`, `name`, `slug`, `companySize`, `highConcept`,
  `logoUrl`, `badges`, `highlightedJobListings`: references to the jobs). 20 companies a page.
- Pages: `?page=N` (links to pages 2 to 20 on that role; page 2 held 31 jobs).
- Slugs: role pages for `full-stack-developer` (25 jobs), `full-stack-engineer` (37), `frontend-engineer` (30),
  `backend-engineer` (39), `react-developer` (32), `node-js-developer` (10), and `javascript-developer` (31) exist;
  `frontend-developer` is a 404 ("404: Page not found"). Places `india`, `mumbai`, `bangalore` (titled Bengaluru), and `pune`
  exist; `/role/l/<role>/remote` redirects to `/role/<role>`, all places; the remote page is `/role/r/<role>`.

## 3. A job page

- `/jobs/<id>-<slug>`, title "<job title> at <company>". Headings: the job title (h1), "Meet your team", "About <company>",
  "Similar jobs", "Jobs at <company>".
- `__NEXT_DATA__` holds one full `JobListing` for the job (35 fields): `id`, `title`, `slug`, `description` (plain text, 835
  characters on the job read), `descriptionHtml`, `descriptionType`, `jobType` (`full_time`; role pages write `full-time`),
  `yearsExperienceMin`, `visaSponsorship`, `locationNames`, `startupLocationNames`, `acceptedRemoteLocationNames` (seen:
  `["India"]`), `remote`, `remoteConfig`, `liveStartAt` (Unix seconds), `skills`, `allowRelocation`, `relocationAssistance`,
  `autoPosted`, `lastRespondedAt`, `currentUserQualificationReport`, `recruitingContact`, `compensation`, `equity`, `startup`,
  `coworkers`, `similarJobs`. The `description` is markdown (`descriptionType: "markdown"`); `descriptionHtml` holds the same
  with its links as `href`s (2 on the job read). No `aiAssessmentRequired` (that shows only on the applications page), and no
  `currentUserApplied`: the job's own data does not say whether the owner applied. The shorter `JobListing` entries (22 fields)
  are similar jobs, and they carry `currentUserApplied` and `currentUserHeldApplication`.
- The rendered description is a `div` whose class starts `styles_description` (814 characters, 2 links on the job read: links
  in the text are made clickable by the page).
- Two apply buttons, both `button[data-test="Button"]`: "Apply" and "Apply now". Neither leaves the site on the job read.

## 4. The apply panel

- "Apply" opens a dialog (`[role="dialog"]`) headed by the company and the job title.
- One `textarea` per question the startup set. Seen: name `customQuestionAnswers[319802][answer]`, label "What interests you
  about working for this company?", not required, no `maxlength`, no counter shown. No other input, no file input.
- Buttons: "Cancel" and "Send application" (`button[data-test="JobApplicationModal--SubmitButton"]`), enabled with the box empty.
- Escape closed the dialog.

## 5. The applications page

- `https://wellfound.com/jobs/applications` ("Job Applications | Wellfound"): `JobApplication` entries (`id`, `modelId`,
  `userInterestedAt`, `createdAt`, `startup`, `jobListing`, `archived`, `status`) with their `JobListing` (`id`, `title`,
  `aiAssessmentRequired`, `currentUserCompletedRequiredAiAssessment`). Status words seen: "Applied", "Archived". Five applications.

## 6. The panel as the tool met it, and what follows Send (2026-11-07)

- The panel is a `div[data-test="JobApplication-Modal"]` inside a `role="dialog" aria-modal="true"` container (a ReactModal);
  the page holds other `role="dialog"` elements, a hidden help widget's ("Help Scout Beacon") among them. Its headings: an h6
  "Apply to", the company as an h3 link, the job's title as an h4, an h6 "Your Application". The panel shows at once and draws
  its content a moment later. The question box sits inside its `label`, whose `for` names no element (`form-input--undefined`).
- The left navigation (`nav[data-test="CandidateLeftNav"]`) has an "Applied" link (`a[data-test="ItemApplied"]`) to the
  applications page; the job's own Apply buttons are inside `div[data-test="JobDetail"]`. A job page opened by its id alone
  (`/jobs/<id>`, no slug) showed no job.
- Send application, on the first live application (run 20261107-122837, 12:29 IST): the panel closed and the job's buttons
  became a disabled "Save" and an "Undo" button with the time left beside it, "4:30" when read (`button[data-test="JobApplicationUndoButton"]`, counting down from five minutes),
  with no other message on the page. Wellfound holds the application for those five minutes before it sends it (the job data's
  `currentUserHeldApplication`); the applications page did not list it during that window. The tool reads the Undo button as
  sent and never presses it.
- Five dry runs read one optional "What interests you about working for this company?" box per panel; no choice question, no
  file, and no check showed.

## 7. Not seen yet

A job whose apply leaves Wellfound; a panel with more than one question, a choice question, or a file; a required question; an
applied job's own page; a limit on applications; a check of any kind; where Wellfound asks for its AI assessment.
