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
  `aiAssessmentRequired`, `currentUserCompletedRequiredAiAssessment`). Five applications.
- Read again 2026-11-08 (13 applications): "Applied" and "Archived" are the page's two tabs, not statuses. The `status`
  values are `PENDING`, `ACCEPTED`, and `REJECTED`; the page shows "Pending" and "Accepted" beside an application. Every
  `archived` was false (the Applied tab). `createdAt` and `userInterestedAt` are seconds since 1970, and `createdAt` was 4
  to 5 minutes after the tool's own Send on each of its 8 applications: the end of the five-minute hold of section 6, when
  the application went out. Wellfound's help article (help.wellfound.com/article/763-status-applications) names four
  statuses: Accepted ("The company has accepted the application and wants to continue with the screening process"), Not
  Accepted ("The company has decided not to include you in the screening process"), Pending ("The company has not made a
  decision"; an application no one acts on expires after two weeks), and Status Updates Offsite (the company manages
  applicants in its own system).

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
applied job's own page; a limit on applications; a check of any kind; where Wellfound asks for its AI assessment; what follows
the popup's Apply (section 8).

## 8. The jobs list and its Learn more popup (2026-11-07, evening)

From the owner's own copies of the two pages (saved logged in; read for their structure only) and two read-only visits with the
tool's launcher, in which only Learn more and Escape were pressed.

- wellfound.com/jobs opens on the account's saved search, as the owner set it on the page (a role, a place, skills, years; kept
  by Wellfound with the account, so the tool's own profile sees the same list). Over the list an h4 gives the count ("126
  results"); tabs Browse all, Saved, and Hidden; the saved search shows as a tab (`SavedSearchTab-SavedSearch<id>--active`).
- The list is `div[data-test="JobSearchResults"]`, one `div[data-test="StartupResult"]` card per startup, its h2 the company. Each
  job is a row: its `/jobs/<id>-<slug>` link (text: the title) and, in the link's parent, `button[data-test="LearnMoreButton"]`
  ("Learn more"). The first load held 14 cards and 16 Learn more buttons; Save, Hide, and Report buttons sit in the cards too.
- Scrolling to the foot loads more: 14, 28, 42, 56 cards after three scrolls, each within 3.5 seconds; the Apollo data grows with
  them (57 jobs after the three scrolls). No "load more" button.
- The data is in `window.__APOLLO_CLIENT__.cache.extract()`: `JobListingSearchResult` (as in section 1, `currentUserApplied`
  included; no description and no years) and `StartupSearchResult` (the company, with `highlightedJobListings`), plus
  `PromotedResult`, `FeaturedStartups`, `Badge`, and `SavedSearch`.
- Learn more opens a popup without leaving the page: a `div[role="dialog"]` holding `div[data-test="DiscoverModal"]` and in it
  `div[data-test="JobListingSlideIn"]`, with a close button `[data-test="closeButton"]` beside the slide-in. The address becomes
  `/jobs?job_listing_slug=<id>-<slug>`; loading that address opens the same popup over the list's first 14 cards. Escape closes
  the popup, the address goes back to `/jobs`, and the list stays as it was (56 cards).
- In the slide-in: the job's title as its h1 (not a link); "About the job" (h2) with the description in the next element; the
  company's part ("About the company", "Recent Jobs", "Founders"); and a form with the startup's question in a textarea inside
  its label (`for="form-input--undefined"`, as in the panel), named `customQuestionAnswers[<n>][answer]`, with no maxlength and
  not required in its markup, and the form's submit button `button[type="submit"][data-test="JobDescriptionSlideIn--SubmitButton"]`
  reading "Apply". The popup has three more buttons reading "Apply" (`type="button"`, `data-test="Button"`: one at its top, one
  fixed at its foot, one more in the page); what they do was not tried.
- The popup brings the job's own record into the Apollo data, `JobListing:<id>`, with `description`, `descriptionHtml`,
  `yearsExperienceMin` and `Max`, `currentUserApplied`, `currentUserHeldApplication`, `offsiteListingUrl`, `aiAssessmentRequired`,
  `candidateNoteRequired`, `questions`, `applicationQuestionSets`, `skills`, and the company and place fields. Only the opened
  job's record has `descriptionHtml`.
- A job the list still showed can be closed: its record says `live: false`, and its popup shows only the title, the company's
  part, and Share and Save, with no "About the job" and no form (seen on the first dry run over the list, 25 seconds waited).
- The first dry run over the list (cap 3) read 14 jobs from the first load and left out 9 (4 older than the job age, 5 of other
  job types); the popups took about 2.7 seconds to show.
- The list's "Sort by" (seen 2026-11-08): a `span` reading "Sort by:" beside a `button` showing the order now
  ("Recommended" on every load), which opens a list of three `li > button`, each the order's name and a line about it:
  Recommended ("See jobs best suited to your..."), Most recent ("See most recent jobs first"), Last Active ("See jobs who
  engaged most rec..."). Picking Most recent changes the list (its first jobs differ) but not the address (`/jobs`, no query),
  and Wellfound does not keep it: loading /jobs again shows Recommended. The saved search (`SavedSearch`: `id`, `name`,
  `isAlertActive`, `filterConfiguration`) holds no sort.
- Not seen yet: what follows the form's Apply (the tool reads the record's `currentUserHeldApplication`, an Undo button, or a
  status message as sent, from what the job page showed in section 6).
