# LinkedIn jobs and Easy Apply: what the pages hold

Read on 2026-12-06 from the owner's own logged-in pages with `npm run spike:linkedin-jobs` (search, job, form). The form
study pressed Easy Apply and Next on one job, never Submit, and discarded the form: nothing was sent. The saved copies are
under `data/linkedin/study/jobs-*` (gitignored; the copies mask a 10-digit job id as a phone number, so ids are read from the
study's printed lines, not from the copies).

LinkedIn serves this account its new jobs build: every class name is generated (`juqkea juq90 ...`) and changes, there is no
`data-job-id`, no `a[href*="/jobs/view/"]` in the results, no `#job-details`, no `.jobs-easy-apply-modal`. Things are found by
`componentkey`, `data-testid`, `aria-label`, `role`, tag, and position. Older builds, as open-source tools describe them
(`li[data-occludable-job-id]`, `button.jobs-apply-button`, `.jobs-easy-apply-modal`, `div[data-test-form-element]`), were not
served and are not built for; when a run meets a page it cannot read it must fail plainly, not guess.

## 1. Search

- `https://www.linkedin.com/jobs/search/?...` redirects to `https://www.linkedin.com/jobs/search-results/?...`. Open the
  second form directly.
- The address keeps only these: `keywords`, `geoId`, `f_TPR=r<seconds>` (date posted), `f_AL=true` (Easy Apply: the page
  shows a pressed "Filter by Easy Apply" and every card reads "Easy Apply"), `start` (0, 25, 50). LinkedIn adds
  `currentJobId` itself.
- The address DROPS these, and the results show they were not applied: `location=<text>`, `sortBy`, `f_WT`, `f_E`. A typed
  place is ignored (the search then runs with no place: "react developer" gave 25 results for the whole account default).
  Workplace type, experience level, and sort exist only as buttons on the page ("Filter by Workplace type", ...), which the
  tool does not press.
- `geoId` works: 105214831 gave "Location Bengaluru (40 km)", 106164952 "Location Mumbai (40 km)", 102713980 "Location
  India" (the page's own `aria-label="Location ..."` button says which place is in force).
- 25 cards a page, all in the document at once (no scrolling needed to load them). A line `<n> results` is in the page text.
  Paging by `start=25` works. Pager: `ul[data-testid="pagination-controls-list"]` with
  `button[data-testid="pagination-indicator-<n>"][aria-label="Page <n+1>"]` (the current one `aria-current="true"`), and
  `button[data-testid="pagination-controls-next-button-visible"]`. A `start` past the end gives a page with no cards.
- The search is a "semantic" one: it returns loosely related titles too (a product manager for "full stack developer"), so
  the title filters and the match gate matter.
- A card: `div[role="button"][componentkey="job-card-component-ref-<jobId>"]` (an inner `div` repeats the same
  `componentkey`; take the `role="button"` one). Its `p` elements in order:
  1. title: `<p><span>Title (Verified job)</span><span aria-hidden="true">Title</span></p>`: the `aria-hidden` span is the
     clean title; the first span may add " (Verified job)". Some cards have one span only.
  2. company
  3. place, with the work mode in brackets: `Mumbai (On-site)`, `Bengaluru (Remote)`, `Bengaluru`
  4. then, in any number: a salary line (`2.5M INR/yr - 3M INR/yr`), `Actively reviewing applicants`,
     `Posted 2 days ago` (same two-span shape), `·`, `Be an early applicant`, `Easy Apply`.
  The card also holds `button[aria-label="Dismiss <title> job"]` (never pressed). What a card of a job already applied to
  shows was not seen; expect a line such as `Applied` among the later lines.
- Results pane: `div[data-testid="lazy-column"][componentkey="SearchResultsMainContent"]`.

## 2. Job page

- `https://www.linkedin.com/jobs/view/<id>/` stays at that address. `document.title` is `<Title> | <Company> | LinkedIn`.
  There is no `h1`.
- Top card, in order: `a[aria-label="Company, <name>."]` (to `/company/...`), then a `p` with the title, then a `p` whose
  spans read `<place>` · `<age>` · `<Over 100 applicants>`, then links whose text is the work mode and the job type
  (`On-site`, `Full-time`).
- Apply control: `button[aria-label="Easy Apply to this job"]` (text `Easy Apply`). Beside it `button[aria-label="Save the
  job"]`. The control of a job applied to on the company's site is reported elsewhere as `aria-label="Apply on company
  website"` (not seen here, since the search asks for Easy Apply only). What an already-applied job shows was not seen.
- Description: an `h2` reading `About the job`, followed by `span[data-testid="expandable-text-box"]` holding the whole
  description as HTML (2,274 characters on the job studied). A second `expandable-text-box` on the page belongs to "About the
  company". Sections carry `componentkey="JobDetails_AboutTheCompany_<id>"` and the like.
- Pressing Easy Apply keeps the page and adds `?companyName=...&trackingId=...` to the address; the form opens in the same
  document (no new tab, no frame, no shadow root: `shadowHosts: 0`, `iframes: 0` inside the dialog). The page holds unrelated
  frames (`/preload/`, a reCAPTCHA enterprise anchor that showed no box).

## 3. The form

- The dialog: `dialog[data-testid="dialog"][open]`, `aria-labelledby="dialog-header"`, holding
  `header#dialog-header > h2` (`Apply to <Company>`), `div[data-testid="dialog-content"]`, and inside it
  `div[data-sdui-screen="com.linkedin.sdui.flagshipnav.jobs.easyapply.EasyApply"]`. Tell the form's dialog from any other by
  that `data-sdui-screen`.
- Progress: `[role="progressbar"]` with `aria-valuenow` 20, 40, 60, 80 and a `p[componentkey="sduiA11y_screenStart"]`
  reading `4/5 pages`. The job studied had 5 pages: contact, resume, top choice, questions, review.
- Footer: `footer` with `button`s whose text is `Back`, `Next`, `Review`; the last button advances.
- The review page (page 5 of 5, heading `Review your application`), read by the build's first dry run on 2026-12-06 (run
  20261206-162042, nothing sent): it repeats each section under an `h4` with a `button[aria-label="Edit <section>"]`, shows
  the top-choice box again (`input[type="checkbox"][aria-label="Mark job as a top choice"]`), then
  `input[type="checkbox"][aria-label="Follow <Company> to stay up to date with their page"]`, ticked by default, with an
  empty `label[for]` and the same words in a `p` beside it; the footer holds one `button` reading `Submit application`.
  LinkedIn's word after a real Submit is NOT yet seen: only a live run shows it.
- Close: `button[data-dialog-dismiss][aria-label="Dismiss"]` at the dialog's top. It opens a second
  `dialog[data-testid="dialog"]` whose `h2` reads `Save this application?`, with `button`s `Discard` and `Save` (and its own
  Dismiss). Discard closes both: no dialog is left.
- A question's label is a `p` before its control, ending in `*` when required (`Are you from Thane?*`); the control repeats
  the question as its `aria-label` without the star. Each question sits in a
  `div[componentkey^="easyApplyFieldFocus_"]` (the same key for every question of a page; the text input's wrapper is one
  level further in).
- Page 1 "Contact info": native `select`s with `label[for]` (`Email address*`, `Phone country code*`) and
  `input[type="tel"]` (`Mobile phone number*`), all `required` and all already holding the account's values. A `select`'s
  first option is empty.
- Page 2 "Resume": `p` `Resume*`, a `fieldset[role="radiogroup"]` with one `input[type="radio"][aria-label="<file name>"]`
  per resume on the account, the first `checked`; beside each a `div[role="button"]` card and a link to the file; a
  `button` `Upload resume`. The account has two resumes; the newest is preselected.
- Page 3: `h3` `Mark this job as a top choice (Optional)` with `input[type="checkbox"][aria-label="Mark job as a top
  choice"]`, unticked. It is left unticked.
- Page 4 "Additional Questions":
  - text: `input[type="text"][required][aria-label="<question>"][aria-describedby="<id>-info"]`; under it
    `div[data-testid="text-input-helper-text"]#<id>-info` holding a character counter (`0/20`, `0 of 20 characters`) and,
    after a refused Review, a `p` reading `Invalid input`. A "how many years" question is a text input: the counter's
    limit and the wording are the only signs it wants a number.
  - yes/no and other single choices: `fieldset[role="radiogroup"][aria-describedby="error-message-<id>"]` holding, per
    option, `input[type="radio"][name="radio-group-<id>"][aria-label="<question>"]`, an EMPTY `label[for]`, and the
    option's text in a sibling `p` (`Yes`, `No`). The radio input itself is not visible (`offsetWidth` 0): press its
    `label[for]`, or the option's row. Other tools report that pressing a radio or a checkbox re-mounts its input under a new
    id, so re-read the page after each press rather than keeping ids.
  - after a refused Review, a `p` reading `This field is required` follows the `fieldset`.
- Pressing Next or Review on a page with an empty required field does not advance: the progress stays, the same fields
  remain, and the error paragraphs above appear. There is no `role="alert"` and no `aria-invalid`.
- Not seen yet, expected from other tools' reports: a `select` question (first option empty or "Select an option"), a
  `textarea`, checkbox groups, and a typeahead (typed character by character, then the matching suggestion pressed; the field
  names its list through `aria-owns` or `aria-controls`).

## 4. Limits (from LinkedIn's help page and reports, not seen)

LinkedIn's help says a set number of Easy Apply applications can be sent each day, resetting at the end of the day (UTC),
and that sending rapidly brings a temporary pause; it gives no number. Reports quote the message as "You've reached today's
Easy Apply limit" and put a first pause near 30 to 50 a day. A run treats any text on the job page or in the form that
matches `/easy apply limit|limit (?:of|on) (?:daily )?(?:easy apply )?applications|exceeded the daily application limit/i`
as that message.
