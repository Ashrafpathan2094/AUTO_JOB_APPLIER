# Applying only to jobs whose description fits the resume (AI match): design

Date: 2026-11-15. Owner's request: before applying, use the AI to match the job description (JD) with the resume; apply only
when the match score reaches a threshold, otherwise skip the job and go on to the next. Two lines in `.env`: a flag, off by
default, and the score threshold, whose value is left to the design. For all three sites: Naukri, Indeed, Wellfound.

## 1. Intent

Every run today applies to every job its search finds that the title and company filters, the caps, and the page allow. The
title filters catch the obvious misses, but a "React developer" search still brings in Angular shops, roles asking eight
years, and postings whose must-haves the resume does not meet. With the flag on, each job's description is scored against
the owner's resume text before the Apply click, and only a job that scores at or above the threshold is applied to. The
rest are recorded as skipped with their score and the AI's one-line reason, so the owner can see what was passed over and
apply by hand from the Skipped page if they disagree.

Success: with the flag on, a run applies only to jobs the AI scores at or above the threshold; every scored job shows its
score on the dashboard; a dry run scores jobs without applying, so the owner can see their scores and choose the
threshold before going live; no job is ever applied to without a score when the flag is on.

## 2. Settings

Two shared lines, read for every site (the owner's request: one feature for all three sites; per-site thresholds are not
built, see section 10).

| Line | Default | Meaning |
| --- | --- | --- |
| `AI_MATCH_JOBS` | `false` | `true` scores each job's description against the resume before applying and skips a job below the threshold. |
| `AI_MATCH_MIN_SCORE` | `60` | A whole number from 0 to 100. A job scoring below it is skipped as `low_match`. |

- In `Config`: `ai.matchJobs: boolean`, `ai.matchMinScore: number`.
- `AI_MATCH_JOBS=true` with `AI_PROVIDERS=none` is a configuration error for a command that uses the AI tier (the apply
  command): "AI_MATCH_JOBS=true needs an AI provider in AI_PROVIDERS". The dashboard and check-login, which do not read
  the AI tier, are not held to it.
- The default threshold is 60 (my call, see section 11): on the rubric in section 3, 60 keeps every job where the resume
  fits the role and most of its must-haves, and drops jobs in another field, another role, or missing a hard requirement.
  70 is the stricter setting for an owner who wants only jobs whose must-haves are all met.

## 3. Scoring

One request to the AI provider chain the runs already use (free tiers, in order, with their cooldowns), per job, built like
the note and email requests (`src/answering/note-writer.ts`, `src/email/email-writer.ts`):

- **What the AI reads:** the owner's candidate text as the AI always reads it (the filled resume text with contact details
  removed, or the profile YAML without email and phone, `candidateFor` in `src/ai/prompt.ts`); the job's title and
  company; what the site gave about the job that bears on fit: the experience asked (`experienceText` or `experience`),
  the key skills (Naukri's `skills`), the role, industry, and functional area (Naukri), the minimum years (Wellfound's
  `yearsExperienceMin`); and the description as plain text (`descriptionText` in `src/core/jd-contacts.ts`), contact
  details replaced (`redactContacts`), cut to 6,000 characters. Salary, location, and work mode are left out: the search
  settings handle those, and they are not fit. The owner's contact details never go to the AI, as now.
- **The system prompt** tells the model it judges how well the candidate's resume fits one job description, for deciding
  whether to apply; to use only the resume and the description; to judge role, core skills, years of experience, domain,
  and required qualifications, and to ignore location, salary, notice period, and the company's own preferences; never to
  invent anything about the candidate; and to score on an anchored rubric:
  - 85 to 100: the resume meets every must-have (role, core skills, years) and most of the nice-to-haves.
  - 70 to 84: the must-haves are met with small gaps.
  - 50 to 69: the right role and several core skills, but one must-have is missing: the years asked, a core skill, or a
    required qualification.
  - 30 to 49: the same field but a different role or stack.
  - 0 to 29: a different field.
  A stated minimum of years the candidate does not reach is a missing must-have, not a small gap.
- **The reply:** one JSON object and nothing else: `{"score": <whole number 0 to 100>, "met": [<up to 5 short
  requirements the resume meets>], "gaps": [<up to 5 short requirements it does not>], "summary": "<one sentence>"}`.
  Parsed as the answers are (`extractJson`): the score must be a finite number from 0 to 100 (rounded to a whole number);
  `summary` is required, cut to 300 characters; `met` and `gaps` are optional lists of strings, each kept to 5 items of
  at most 120 characters; anything else in the object is ignored. Every text kept passes through `redactContacts` and is
  squashed to one line.
- **An invalid reply** is asked for once more from the same provider with the problem named, as the answers and notes do.
  A second invalid reply, or the correction failing, leaves the job unscored (section 5).
- **No provider available** (`AllProvidersExhausted`, every provider disabled or cooling down): the matcher looks at the
  chain's snapshot for the soonest `cooldownUntil` among providers that are not disabled. If it is within 90 seconds, the
  matcher logs that it is waiting for it, waits (cut short by Ctrl+C), and tries once more. If there is none within 90
  seconds, or the retry fails the same way, the job is unscored and the run stops (section 5), as a Wellfound run stops
  when no provider can write its notes.
- Temperature and token budget are the chain's defaults (`AI_MAX_TOKENS`, a reasoning model's thinking included); the
  matcher passes no overrides.
- **Cost:** one request per job that reaches the apply step with no stored score (section 4). Jobs the exclusions, the
  company limit, the already-applied set, or the company-site filter leave out cost nothing, and neither does a job whose
  page says it cannot be applied to. A request is about 2,500 to 4,000 tokens with the owner's resume text. Rate limits
  pass down the chain as they do for answers. The requests share the free quota with the answers and the notes, and a
  `low_match` skip does not count toward the run's cap, so a run scores every job its search reaches until the cap is met
  by jobs that pass: on Naukri up to `NAUKRI_MAX_PAGES` pages of 20 per keyword, less the jobs the pre-checks leave out.
  No separate ceiling on requests is built (my call, section 10): the page limits and the caps bound it, and the run's
  closing line counts the `low_match` skips, so the owner sees what a run spent. A capped check run keeps `*_MAX_PAGES=1`
  so its requests stay few.

## 4. Stored scores

`data/job-matches.jsonl` (`src/storage/job-match-store.ts`), one line per scored job, appended when the score is made:
`applicationId` (`<site>:<jobId>`), `portal`, `jobId`, `score`, `summary`, `met`, `gaps`, `provider`, `model`,
`resumeHash`, `runId`, `at`. `JobMatchStore.readAll()` and `append()`, and `latestById()` (the newest line per
application id), as the other stores.

- `resumeHash` is the first 12 hex characters of the SHA-256 of the candidate text the AI read. A stored score whose hash
  differs from the run's is stale (the resume changed) and is not reused: the job is scored again.
- A run reads the store once at its start. A job with a fresh stored score is never scored again: the score is compared
  with the run's threshold (so changing `AI_MATCH_MIN_SCORE` takes effect without rescoring) and used as if just made.
- A known low score is used before the page is opened: the runner skips the job as `low_match` beside its other
  pre-checks (exclusions, the company limit), with no page load and no pause after it, as an excluded job. A known score at
  or above the threshold lets the apply go on without a request; the portal's gate (section 5) gets the stored verdict.
- Scores are kept per job id. Reposts of one opening under other ids are scored again (section 10).

## 5. Where the gate runs, and what comes of it

The portals get an optional `matchJob` callback in `PortalDeps` and their apply options, as Wellfound's `writeNote` is
passed today. Given the job (with what its page said) and its description, it answers with a verdict: `apply` (with the
match), `skip` (with the match: the score is below the threshold), or `unscored` (with why). With the flag off, no
callback is passed and nothing changes. Only a job that is applied to on the site itself is scored (the owner's rule,
2026-11-15): a job that sends the applicant to the company's own site is skipped as `external_apply` before the gate,
unscored, since the run would skip it whatever its score. On Naukri and Indeed the search leaves such jobs out before
their page, and the page check (`detectJobPageState` giving `external_apply`) catches the rest; on Wellfound the record's
`offsiteListingUrl` does. Each site calls the gate at the one point after its free checks, that one included, and before
anything is clicked or filled:

- **Naukri** (`src/portals/naukri/apply.ts`, `applyOnPage`): after the page's details reply is read (`read.description`)
  and `detectJobPageState` says `can_apply`, before the dry-run check and the Apply click. The job passed is the enriched
  one (`detailed`).
- **Indeed** (`src/portals/indeed/apply.ts`, `applyOnPage`): after `readDescriptionHtml` and `detectJobPageState` says
  `can_apply`, before the pace and the Apply now click, so a skipped job opens no form.
  On Indeed a job whose form sends the applicant to the company's site only after Apply now is scored first, since the
  page did not say so, and ends as `external_apply` with its score on the record.
- **Wellfound** (`src/portals/wellfound/apply.ts`, `applyInPopup`): after the record is read and the checks for applied,
  closed, company-site, too senior, AI assessment, the check's box, and the missing form, before any field is filled, so
  a skipped job costs no note and no answer. The description is the record's text (or its markup as plain text), as the
  notes get it. The popup is closed as on any skip.

The outcomes:

- `apply`: the application goes on as today; every outcome it ends in carries the match (`ApplyOutcome.match`).
- `skip`: `{ status: 'skipped', reason: 'low_match:<score>', match }`, nothing clicked or filled. A later run meets the job
  again and skips it from the store without opening it.
- `unscored`: `{ status: 'skipped', reason: 'match_unscored: <why>' }`, nothing clicked or filled; a later run tries it
  again (it has no stored score). The reasons: `no description was read` (the site gave none, so nothing can be judged;
  applying blind is not what the flag asks for); `no usable score from <provider>` (two invalid replies); `no AI provider
  could score it` (section 3), on which the run also stops with "no AI provider can score jobs (<the chain's reasons>),
  so the jobs are left for a later run", through the run's `stopReason` as the notes' stop is given today (the two
  reasons combine: whichever is set first).

Records and counting:

- `ApplicationRecord.match?: JobMatch` where `JobMatch = { score, summary, met?, gaps?, provider, model }`; the runner
  copies `outcome.match` (or the stored match of a pre-skipped job) onto the record. `low_match` and `match_unscored`
  skips count in the run's skipped-by-reason counts like any other reason, and in the run's log line.
- A dry run scores and records exactly as a live run does: a job below the threshold is `low_match` (not `dry_run`, so it
  does not count toward the dry run's cap), and a job at or above it goes on to the dry run's own skip with its match on
  the record. This is how the owner sees scores before going live.
- Log lines (info): at the start of the run, whether the match is on and the threshold ("AI match is on: a job scoring
  below 60 of 100 is skipped (AI_MATCH_MIN_SCORE)"); one line per scored job with the score, the provider, and the
  summary on one line ("match 72 of 100 for <title> at <company> (groq): <summary>"), and "match 42 of 100 ... from an
  earlier run" for a stored score; the existing skipped line then names the reason. The candidate text is never logged;
  with `LOG_LEVEL=debug` the job part of the prompt and the raw reply are, as for answers.
- `match_unscored` is a skip like any other for the failure count (it neither adds to it nor resets it), but three
  unscored jobs in a row stop the run with their own reason, naming the last cause: a description that is never read
  means the site's page or reply has changed (Naukri's description comes only from its details reply, Indeed's from two
  selectors), and a model that never gives usable JSON would otherwise spend two requests and a page load on every job of
  every run, applying to nothing and never saying so. A job scored (applied to, dry-run skipped, or `low_match`) resets
  the count; a job skipped from a stored score does not touch it. The reason reads "3 jobs in a row could not be scored
  (last: <why>): the site's description may have moved, or the AI gives no usable reply". (My call; the reviewer raised
  it.)

## 6. Dashboard

- `Row.match: { score, summary } | null` from the record, and the detail's job view carries `met` and `gaps` too, every
  text through `redactContacts`. `SkippedJob.match` is the newest posting's.
- **Skipped page:** two reason chips, "Low AI match" (`low_match`; the tooltip gives the score, the threshold line, and the
  summary: "The AI scored your resume against the job description at 42 of 100, below AI_MATCH_MIN_SCORE. <summary>") and
  "Not scored by the AI" (`match_unscored`; its detail says why). The chips take their place in the reason filter as every
  reason does.
- **Application details, Overview tab:** an "AI match" section after "Where the profile matches" when the record has
  one: the score as the bar the Naukri match uses (`matchBar`, given a title that names the AI), the summary, and the
  gaps and the met requirements as chips. Rows with no match show nothing new.
- The Health page's data files list gets `job-matches.jsonl`.
- Not changed: the Applications table's Match column stays Naukri's own score (section 10).

## 7. Commands

- `npm run test-match -- <file>`: scores the resume against a job description in a text file without a browser, as
  `npm run test-ai` tries the providers: the file's first line is the job title (with " at <company>" after it when there
  is one), the rest the description. Prints the provider, the score, the summary, the met and missing requirements, and
  the verdict for the current threshold. Nothing is stored. It is the quick way to see what the scoring does to a
  description the owner pastes in, and to try a threshold.
- `npm run apply*`: as now; the flag and the threshold are read from `.env`.

## 8. Documentation

README: the two settings in All settings; a short "AI match" part under AI answers (what is scored, the rubric in brief,
the default and how to choose it, the dry-run way to see scores, the cost in requests); a bullet under During a run (the
skip, the stop when no provider can score, stored scores and the resume change); the two reasons in the Skipped table; the
AI match line in Application details; `test-match` in Commands; `job-matches.jsonl` under Where things are. `.env.example`:
the two lines with their comments, in the AI block.

## 9. Constraints

- Free-tier AI only, through the existing chain and its cooldowns; no new provider, no paid API. The owner's contact
  details never go to an AI service; the description's are replaced, as for notes and emails.
- No test files (the owner's rule): verification is typecheck, scratch checks with a fake chain for the parse and the gate,
  `npm run test-match` on a few pasted descriptions, and capped dry runs on each site (`DRY_RUN=true`, a cap of 2 or 3)
  with the flag on, reading the scores in the log and on the dashboard. No live application is needed to prove the feature;
  a live run with the flag on comes after the owner has read the dry run's scores.
- Nothing about the browser flows changes: the gate reads what each site's apply already reads; it clicks and fills nothing.
- The flag off leaves every run exactly as today: no callback, no store read, no new log line.

## 10. Not built

- Per-site thresholds or flags (`NAUKRI_AI_MATCH_MIN_SCORE` and the like). One pair of lines for every site.
- Scoring company-site jobs before `OPEN_COMPANY_SITE_JOBS` presses their button: the search leaves those jobs out before
  their page (and their description) is read, so they are pressed as today, unscored.
- Reusing one posting's score for the reposts of the same opening (same site, title, and company under other ids): their
  descriptions can differ by experience band, so each id is scored once. Costs one request per repost the run reaches
  past the company limit; worth revisiting if the store shows many.
- Rescoring a job after some days, or when its description changes. A stored score lives until the resume changes.
- The AI score in the Applications table's Match column or its filter; both stay Naukri's. The detail panel shows it.
- A cross-site view of scores, or any change to the Overview.
- A ceiling on match requests per run (`AI_MATCH_MAX_SCORES_PER_RUN` or the like). The page limits and the caps bound them
  (the owner's decision, 2026-11-15: no ceiling).
- Any change to the Links and Emails pages: a `low_match` job's description still gives up its links and addresses, and
  the Emails page still writes to them, as every outcome's description does today (the owner's decision, 2026-11-15: keep
  the links and emails of low-score jobs).

## 11. Calls made in this design (the owner can change any)

- The lines are named `AI_MATCH_JOBS` and `AI_MATCH_MIN_SCORE`, in the AI block, since they ride on the AI providers.
- The score runs 0 to 100, like Naukri's own match score on the dashboard, with the default threshold 60.
- Fail closed: with the flag on, a job that cannot be scored (no description, no usable reply, no provider) is never
  applied to; it is left for a later run. When no provider at all can score, the run stops rather than opening job after job
  only to leave each unscored; a cooldown of up to 90 seconds is waited out first.
- A dry run scores and records, so scores can be read before going live. The requests it spends are the price of that.
- Stored scores are reused until the resume text changes, and compared against the threshold at read time.
- The gate comes after every free check on each site, so a skipped job costs the AI nothing beyond its own score.
- Three unscored jobs in a row stop the run (section 5), so a moved description or a model that never gives usable JSON
  cannot make a run open every page and apply to nothing without saying why.
- No ceiling on match requests per run beyond the page limits and the caps (section 3); confirmed by the owner.

Approved by the owner on 2026-11-15 ("start working on this"), with three answers: keep the links and emails of low-score
jobs; no ceiling on requests; and score only jobs applied to on the site itself, never a company-site job (section 5).
Built subagent-driven from docs/superpowers/plans/2026-11-15-ai-jd-match.md.
