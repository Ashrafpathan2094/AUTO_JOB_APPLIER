# Opening company-site jobs on their own site, and one Skipped row per opening

Date: 2026-11-08. Owner's request: on Naukri, Indeed, and Wellfound, a job that applies on the company's own website is
recorded for the Skipped page, as now, and the tool should also press the site's own link to the company site, so that the
site shows the job as applied on the next search and the Skipped page has no duplicates.

## 1. What the sites do (seen live on 2026-11-08, one job each)

- **Naukri.** A company-site job's page has `#company-site-button` ("Apply on company site", a `button`, no href). Pressing it:
  opens the company's careers page in a new tab (`careers3-powerschool.icims.com`); takes the job page itself to Naukri's apply
  confirmation page (`/myapply/showAcp`); follows the company (`POST /cloudgateway-mynaukri/jobseeker-follow-services/v0/
  companygroups/<id>/followers/self`); and from then on the job page reads Applied and the job is in Naukri's list of
  applications (the sync went from 155 to 156). So Naukri counts it as an application, and it most likely counts toward
  Naukri's 50 applications a day.
- **Indeed.** The control is `a[data-testid="viewjob-apply"]` ("Apply on company site", `target="_blank"`, href
  `in.indeed.com/applystart?...`). Pressing it opens the company's page in a new tab (`quantiphi.wd1.myworkdayjobs.com`) and
  Indeed logs `/m/rpc/log/apply-start`; but the job page still offers "Apply on company site" after a reload, no "Did you
  apply?" prompt shows, and My jobs does not list the job. So on Indeed the press does not make the job applied. Indeed bills
  some employers per started application, which a press like this may count as.
- **Wellfound.** A company-site job's record (`JobListing:<id>`, read by `readJobRecord`) has `offsiteListingUrl`; the run skips
  it as `external_apply` in its popup. The jobs list's own data (`JobListingSearchResult`) has no such field (`autoPosted` and
  `atsSource` exist; all 79 listings of the owner's saved search had `autoPosted=false`, `atsSource=null`), and no company-site
  job has been met live, so how its popup links to the company site is not seen yet.
- **Duplicates.** The Skipped page shows one row per job id. Of 250 live company-site records, 130 fall in 10 groups of the
  same site, title, and company under different ids: Naukri reposting one opening per city and experience band (Accenture's
  "Custom Software Engineer": 78 ids in 2 days). The same id is never recorded twice already. Clicking one posting marks only
  that id. Company-cap skips repeat per id too, which the page already folds into one row per id ("skipped N times").
- **Volume.** New company-site openings (distinct site, title, company) on Naukri per day of runs: 33, 45, 7, 27.

## 2. What gets built

### 2.1 Setting

`OPEN_COMPANY_SITE_JOBS`: the sites whose company-site jobs the tool opens on the site, comma-separated. Left out: `naukri,wellfound`.
`none` turns it off for every site. Indeed is not in the default (the press does not mark the job applied there, and may
bill the employer); the owner can add it. Unknown site names are a configuration error, like other settings.

### 2.2 Recording (shared, already in the branch)

- `src/core/job-group.ts`: `jobGroupKey(portal, title, company)`, the key of one opening's postings.
- `src/storage/company-site-store.ts`: `data/company-site-opens.jsonl`, one line per open: `applicationId` (`<site>:<jobId>`),
  `portal`, `jobId`, `groupKey`, `result` (`marked`, `opened`, `already_applied`, `no_button`, `failed`), optional `detail`,
  `runId`, `at`. `CompanySiteStore.readAll()` and `append()`.

### 2.3 Portals

A new optional `Portal` method, `openCompanySite(job: JobRef, run: ApplyRunContext): Promise<{ result: CompanySiteResult;
detail?: string }>`, which goes to the job, presses only the site's own company-site control, closes the company's tab as soon
as it has loaded (never typing or pressing anything in it), and says what came of it. It never applies to anything.

- Naukri: the job page (only an https naukri.com link, as `apply` checks); `already_applied` when the page says so;
  `#company-site-button` pressed when the page is a company-site job; `marked` when the page went to `/myapply/` or reads
  Applied after a reload, else `opened`; `no_button` when the page has no such button (or now applies on Naukri itself). A
  lost session or a captcha is handled as `apply` handles it (once), else `failed`.
- Indeed: the job page; a check page or a login page ends in `failed` (the caller stops opening jobs then); the company-site
  control (`SELECTORS.companySiteApply`, or `applyNow` labelled or linked off Indeed) pressed; `opened`, or `marked` if the
  page reads Applied after a reload.
- Wellfound: the job's popup (as `apply` opens it); `already_applied` when its record says applied or held; `no_button` when the
  record has no `offsiteListingUrl`, or the popup has no visible link whose address is that URL or on its host; that link
  pressed otherwise; `marked` when the record reads applied after the popup is opened again, else `opened`. Not seen on a
  real job yet.

### 2.4 Runner

- During the run, every company-site job is kept as a candidate: those the search leaves out (`takeLeftOut`, whether recorded
  now or before), and those whose outcome is `skipped` with `external_apply`.
- Opens happen after the run's last job, so applications come first. Not in a dry run (one line says how many it would have
  opened), not after Ctrl+C, a stop request, or an error, and only for the sites in `OPEN_COMPANY_SITE_JOBS` whose portal has
  `openCompanySite`.
- One open per `groupKey`: a group is done once any of its postings has an open whose result is `marked`, `opened`, or
  `already_applied` (from the store, read at the start, or from this run). `failed` and `no_button` leave the group to a
  later run. Jobs applied to (or left with an unknown outcome), and groups any posting of which the owner marked applied by
  hand, are not opened.
- Each open waits the site's step delay first (its `MIN_DELAY_MS` to `MAX_DELAY_MS`, as between applications), and the opens
  stop once the day's count reaches the site's daily limit (`marked` opens count toward it, in the run and in the count each
  run starts from), or when Ctrl+C or a stop request comes. A check, a lost session that cannot be put right, or a fatal error
  stops the opens, and the run ends as before.
- Each open is appended to the store and logged on one line; one line at the end counts them by result.

### 2.5 Dashboard

- The data loaded for the dashboard includes the opens.
- A job whose newest record is a `skipped` `external_apply` and whose job the tool opened (any open of that application id)
  stays a skipped row even when the site lists it: the site lists it only because the tool pressed its button. A company-site
  job the owner applied to on the site by hand is still shown as before (`site_only`).
- The Skipped page shows one row per opening: rows of the same `jobGroupKey` and reason are one row, standing for its newest
  posting, with how many postings it has, their places, and every posting's row id. It is applied when the owner marked any
  posting applied (so a later repost of an opening the owner applied to is not pending again). "Mark applied" and "Undo" mark
  or clear every posting of the row. The tab counts, the reason counts, and the Overview's count of pending skipped jobs count
  rows, not postings. A row shows that the tool opened its company site, and what came of it.

### 2.6 Documentation

README: the setting (All settings, Applying on Indeed and on Wellfound, During a run), what Naukri does on a press (an
application in its list, counted toward its 50 a day, and a follow of the company), that Indeed's press does not mark the job
applied, the Skipped page's one row per opening, and `data/company-site-opens.jsonl` under Where things are. `.env.example`: the
setting, with its default and `none`.

## 3. Not built

- No press on any control of the company's own site; no application there. The owner still applies there by hand from the
  Skipped page and marks it applied.
- No way around Naukri's company follow: it is Naukri's own handling of the button.
- No cross-site grouping (the owner's 2026-11-01 decision: no cross-site duplicate skip).
