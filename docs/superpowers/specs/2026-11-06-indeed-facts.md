# Indeed's pages: what the study found

Status: in progress. Date: 2026-11-06. Source: the captures of `npm run spike:indeed` under `data/indeed/study/` (login, search, and
five job pages so far), read for their structure only, plus a direct read of the job data on a public results page. Each fact is
marked **seen** (in a capture) or **not seen** (still to be studied, with the owner logged in). Nothing here is personal data.

Domain: `in.indeed.com`. Profile: `data/indeed/browser-profile/`. The study window was logged out throughout (the owner's login had
gone into the Naukri profile); the steps that need a login are listed at the end.

## 1. The logged-in marker

- **Seen (logged out):** the home page has a `Sign in` link in the header, the element `[data-gnav-element-name="SignIn"]`, and no
  account menu. The results page's embedded job model carries `loggedIn: false`.
- **Not seen (logged in):** the account menu's element. Hypothesis for phase 3: `loggedIn: true` in the results model, the
  `SignIn` gnav element gone, and an element with `data-gnav-element-name` of `AccountMenu` present. The results-model flag is
  the one to trust, as the Naukri session check trusts its search reply.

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

## 7. The application form (smartapply.indeed.com)

- **Not seen:** every step kind, the address path and heading of each, how a question's label, type, options, and required mark
  appear for radio, checkbox, select, text, textarea, number, and date inputs, the error marker after Continue, the review step,
  and the confirmation page. These need the `form` and `record` steps with the owner logged in.

## 8. My jobs

- **Not seen:** `https://myjobs.indeed.com/applied`, its status texts, and whether an abandoned form shows as a draft.

## 9. Go or no-go

Pending. A visible browser opened Indeed's home, results, and job pages without a check; the form could not be opened without the
login. The decision waits for the `form` step.

## 10. What is left to run

With the owner logged in to `data/indeed/browser-profile/` (`npm run browser:indeed` opens it as a normal Chrome):
`login` (saves the logged-in home page), `search` (page two), `form` for three Easily-apply jobs, `record` while the owner applies
to one job by hand, then `myjobs`.
