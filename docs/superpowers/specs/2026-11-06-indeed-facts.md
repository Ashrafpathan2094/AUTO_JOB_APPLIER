# Indeed's pages: what the study found

Status: search, the job page, and the form's resume, questions, and review steps seen; My jobs and the confirmation page still to
be seen. Date: 2026-11-06. Source: the captures of `npm run spike:indeed` under `data/indeed/study/`, read for their structure
only: a first round logged out (14:54 to 15:38), and a second round logged in (23:15 to 23:17), once the owner had logged in to
Indeed's own profile. Each fact is marked **seen** (in a capture) or **not seen**. Nothing here is personal data.

Domain: `in.indeed.com`. Profile: `data/indeed/browser-profile/` in the main data folder.

## 1. The logged-in marker

- **Seen (logged out):** the home page has a `Sign in` link in the header, the element `[data-gnav-element-name="SignIn"]`, and no
  account menu. The results page's embedded job model carries `loggedIn: false`.
- **Seen (logged in):** the results model carries `loggedIn: true`; the header has no `SignIn` element and has `AccountMenu`, with
  `Myjobs`, `Inbox`, and `Notifications` beside it. The session check trusts the results-model flag, and reads the header only
  when the page holds no model.

## 2. The check page

- **Not seen.** No check appeared on any of the eight page loads of the study (home, two results pages, five job pages). The
  detection stays as the study script has it: a title matching `/just a moment|verify|attention required|captcha/i`, or an address
  holding `challenge`. The run pauses for the owner on one and stops on a second.

## 3. Search: the result data

- **Seen.** A results page is `https://in.indeed.com/jobs?q=<keyword>&l=<place>&sort=date&fromage=<days>`. Indeed adds
  `radius=25` and, for later pages, `start=<n>`.
- **Seen.** The page embeds its job data at `window.mosaic.providerData['mosaic-provider-jobcards'].metaData.mosaicProviderJobCardsModel`.
  It is also in an inline `<script id="mosaic-data">` (about 240 KB). The model's fields of use: `results` (the jobs), `pageNumber`,
  `loggedIn`, `hasResume`, `indeedApplyOnlyFilterUsed`, `what`, `where`, `bot` (false), `passportLoginLink`, `myIndeedRegisterLink`.
- **Seen.** Each entry of `results` (15 on the first page; the title said 25 jobs for the search) carries, among 120 fields:
  - `jobkey` (string): the job key, the `jk` of the job's address.
  - `title`, `displayTitle`, `normTitle` (strings).
  - `company`, `truncatedCompany` (strings); `companyRating`, `companyReviewCount` (numbers).
  - `formattedLocation`, `jobLocationCity`, `jobLocationState` (strings); `remoteLocation` (boolean).
  - `salarySnippet` (object: `currency`, `salaryTextFormatted` boolean; a `text` when there is a salary, not in the first result).
  - `formattedRelativeTime` (string, the posting age as shown), `pubDate` and `createDate` (numbers).
  - `indeedApplyEnabled` (boolean): **the Easily-apply flag.** 10 of the 15 first-page jobs had it true. Also `indeedApplyable`,
    `redirectToThirdPartySite` (boolean) and `thirdPartyApplyUrl` (string) for company-site jobs, `isNoResumeJob`,
    `screenerQuestionsURL`, `indeedApplyResumeType`.
  - `appliedOrGreater` (boolean): already applied to, from the account.
  - `expired`, `sponsored`, `urgentlyHiring`, `newJob`, `saved`, `savedApplication` (booleans); `jobTypes` (array);
    `snippet` (string, HTML); `link`, `viewJobLink` (strings, relative addresses).
- **Seen.** The cards in the page: 16 elements carry `data-jk` (15 jobs and one more), also `.job_seen_beacon`, `.cardOutline`,
  `[data-testid="slider_item"]`; no `h2.jobTitle`. The Easily-apply mark on a card is a leaf `div.mosaic-provider-jobcards-*.ecydgvn1`
  (11 of them, one a `button`) with the text `Easily apply`; the class names are generated and the data flag above is the one to use.

## 4. Search: page size and the next page

- **Seen.** 15 results on page one; the next-page link is `a[data-testid="pagination-page-next"]` with `start=10`, so pages overlap
  by five and `pageNumber` counts them.
- **Seen.** Opening page two while logged out redirected to `Sign In | Indeed Accounts`: paging needs the login. Page one is public.
- **Seen (logged in).** Page two (`start=10`) opens, with `loggedIn: true` and 15 results (on the owner's first search, 14 of them
  Easily-apply). Page one held 7 Easily-apply jobs and 8 company-site jobs on the same search.

## 5. The Easily-apply filter

- **Not seen.** The address code of the filter was not tried. The per-job flag exists (section 3), so `INDEED_LIST_COMPANY_SITE_JOBS=true`
  can search without the filter and tell the two apart, as the spec wanted; the filter's code is needed only for `false`.

## 6. The job page

- **Seen.** `https://in.indeed.com/viewjob?jk=<jobkey>`; the title is `<job title> - <place> - Indeed.com`; no `h1` was read.
- **Seen, Easily-apply job (three of three):** the apply control is `a[data-testid="viewjob-indeed-apply"]` with the text
  `Apply now`, a link to a `smartapply.indeed.com` address (the application form lives there).
- **Seen, company-site job (two of two):** the control is `button[data-testid="viewjob-apply"]` with the text `Apply on company site`
  and no link in the page.
- **Not seen:** the applied marker on a job page (none of the five was applied to); the data flag `appliedOrGreater` on the search
  result stands in. No apply control at all (an expired job) was not seen either.
- **Seen 2026-11-07, the description:** an `h4[data-testid="vj-job-description-heading"]` ("Job description"), then an empty
  `div[data-testid="vj-rcv-flag-sentinel-jobDescriptionTitleSeen"]`, then a `div` holding the description (864 characters of text
  on the job read), all inside `div[data-testid="viewjob-job-content"]`. There is no `#jobDescriptionText`, and the same names
  are no longer ids. The tool reads what follows the heading, for the links and email addresses it holds.

## 7. The application form (smartapply.indeed.com)

- **Seen (logged out).** Apply now led to `/auth`, "Ready to take the next step?": Indeed's sign-in.
- **Seen (logged in, three jobs).** Apply now opens the form in the same tab, at `https://smartapply.indeed.com/beta/indeedapply/form/...`.
  Every step's first `h1` is the job's title (`#ia-JobHeader-title`), so the address says which step it is. Every step carries a
  hidden `textarea[name="g-recaptcha-response"]`, reCAPTCHA's token, which the tool never reads or touches.
  - `resume-selection-module/resume-selection`: the profile's resume as a radio, `input[name="resume-selection"]`, already
    checked; an upload input for another file; Continue is `button[data-testid="continue-button"]`, with hidden twins
    `hp-continue-button-0` to `2`.
  - `questions-module/questions/1`: an `h1` with `data-testid="questions-heading"`, "Answer these questions from the employer".
    Each "how many years" question is an `input type="text"` named `q_<hash>`, with the id `number-input-<React id>`, `min="0"`,
    `max="99"`, `required`, `aria-invalid="false"`, and `aria-describedby` naming a `number-question-helper-text` and a
    `number-question-error-text`; its label ends in an asterisk in its own element. Continue carries a hashed test id, so it is
    found by its name. There is also Go back.
  - `review-module`: Submit is `button[data-testid="submit-application-button"]` (`name="submit-application"`), disabled for a
    moment after the step loads; an optional "Get email updates" checkbox; "Save and close" (Indeed keeps unfinished forms).
  - Seen 2026-11-07, on the first live run (a draft that opened on review): Submit showed 5 to 20 seconds after the step and
    stayed disabled for over two minutes, with `pointer-events: none`, under a visible reCAPTCHA Enterprise "I'm not a robot"
    box (an `anchor` frame with `size=normal`, 304 by 78, just above Submit). Every step also loads reCAPTCHA Enterprise in its
    invisible form (`enterprise.js?render=<key>`, an `anchor` frame with `size=invisible`, its badge hidden by Indeed's CSS); the
    box is reCAPTCHA's fallback when that invisible check scores a session low. The owner's own Chrome showed no box. The tool
    never ticks the box. Since the owner's decision of 2026-11-07 (evening), the run waits `INDEED_CAPTCHA_WAIT_SECONDS` (300)
    for the owner to tick it in the window, then presses Submit once Indeed enables it; a Submit the owner presses counts only
    once Indeed's confirmation shows; unticked in time, the job is left unsent and the next box in the run stops it. Before that, the job was left unsent at once, and a second box in a
    run stopped the run. With the 3 to 8 second pause before each press, the one live run that reached review twice got the
    box both times, and the Indeed profile already had a Google account signed in.
  - Two of the three jobs opened straight on `review-module`: no employer questions, and the contact details and resume already
    on file.
  - Seen in the tool's own dry runs: Apply now first opens `/beta/indeedapply/applybyapplyablejobid`, a loading page with no
    field and no button, which goes on to the first step by itself within a few seconds; read 1.5 seconds after the click it
    looked like an unknown step (the first dry run failed both its jobs on it). After the answers, Indeed can show
    `questions-module/intervention`, "It looks like you don't meet these employer requirements", with Go back, Return to job
    search, and Apply anyway (a hashed test id): the owner's rule is to always apply anyway.
  - Seen in a seven-question form: yes-or-no questions are `fieldset role="radiogroup" aria-required="true"` with a `legend`
    and radio cards; a date question is an `input type="text"` with the id `date-question-input-<React id>`, the placeholder
    `DD/MM/YYYY`, and `aria-describedby` naming a `date-question-helper-text` and a `date-question-error-text`; an answer in
    words is refused, a date in that format is taken. One employer wrote its required mark into its own question text,
    "... *required", with no `required` attribute; Indeed refused the field left empty.
  - Indeed keeps an unfinished application as a draft: a job whose form a dry run had filled opened on the review step the next
    time, with the earlier answers in place.
- **Not seen:** the contact, experience, documents, and phone-verification steps; checkbox and select questions; the markup
  of an error after a refused answer (the field was seen marked, not the message); the confirmation page after Submit.

## 8. My jobs

- **Seen (2026-11-06, the first `npm run sync:indeed`):** `https://myjobs.indeed.com/applied` listed the owner's 27 applications
  (made by hand before the tool), every one read with a 16-character job key from a link carrying `jk=`, a title, and a company;
  their statuses were Indeed's own words: Applied (24), Not selected by employer (2), Application viewed (1). The reader's
  structure (each job's card the largest block around its link holding no other job's link) holds. The page's markup itself
  was not saved, since nothing failed to read.

## 9. Go or no-go

**Go.** A visible, logged-in, tool-driven browser opened Indeed's home, two results pages, job pages, and the form up to the review
step, with no check on any page load.

## 10. What is left to run

Dry runs on five or more jobs (`npm run apply:indeed`, dry by default), whose captures under `data/indeed/captures/` show any step
the tool cannot place; the first live run at `INDEED_MAX_APPLICATIONS_PER_RUN=1`, which shows the confirmation page; and the first
`npm run sync:indeed`, which shows My jobs.

## 11. Guesses still to confirm, and what confirms each

| In `src/portals/indeed/selectors.ts` | Confirmed by |
| --- | --- |
| `appliedMarker` (the test id `viewjob-applied` on a job page; narrowed 2026-11-07 from any test id containing "applied", which could match a header count or a filter and mark a job applied after a reload) | a job page after an application, in a live run's reload check |
| `formAlert` and `aria-invalid` after a refused answer | a dry run that meets a question Indeed refuses (a capture tagged `stuck` or a retry in the log) |
| `STEP_RULES` for contact, experience, documents, phone, confirmation | a dry run's log line `indeed: step N, <kind> at <path>`, or an `unknown` capture |
| `TEXT.submitted`, `TEXT.confirmationPath` | the first live run (`applied`, or a capture tagged `end`) |
| `TEXT.refusal` | a refused Submit (an `apply_refused` record) |
| `TEXT.checkTitle`, `TEXT.checkPath` | a check page, should one ever appear |
| The My jobs status words beyond the three seen (Interviewing, Offer received, Hired) | a later sync that meets them |
