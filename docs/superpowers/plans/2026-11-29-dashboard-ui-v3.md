# Dashboard redesign, third pass: implementation plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Give the dashboard a backdrop-and-sheet shell, an Overview led by a hunt calendar, a display typeface, and four UX additions (since you were last here, buttons on Needs attention, what gets replies, drag and drop on the Pipeline), without losing any feature.

**Architecture:** Plain ES modules and CSS under `src/dashboard/public` with no build step; additive server changes in `src/dashboard/aggregate.ts` and `src/dashboard/routes.ts` (`calendar`, `replies`, `since` on the overview's answer, `url` on attention items, a `since` query parameter). Tokens first, then the shell, the shared parts, the server, and the pages that use them.

**Tech Stack:** Plain JS, CSS custom properties, Node with TypeScript (`npm run typecheck`), tsx for scratch checks.

**Spec:** `docs/superpowers/specs/2026-11-29-dashboard-ui-v3-design.md` (read it whole before any task; section numbers below point into it). The Figma file it names shows the intended look.

## Global Constraints

- No dependency, no build step, no request off the computer. The second typeface is already in `src/dashboard/public/fonts` (`bricolage-grotesque-latin-standard-normal.woff2`, `bricolage-grotesque-latin-ext-standard-normal.woff2`, `BricolageGrotesque-OFL.txt`).
- Every route, address key, filter, shortcut, saved choice, and README-described feature keeps working.
- `node scripts/check-contrast.mjs` ends "All pairs pass."; `npm run typecheck` is clean; changed browser files pass `node --check <file>`.
- No test files, test dependencies, or test scripts (the owner's rule). Server logic is checked with a scratch script in the session scratchpad, run with `npx tsx`, over made-up objects; it is never committed.
- Never run apply, sync, refresh, posts, email, or browser commands, and never start a dashboard over the owner's data (`data/`); the controller looks at the running dashboard after each task.
- Copy: sentence case, plain words, no middle dots joining new strings, no arrows appended to links or buttons, no all-caps labels.
- Both themes; `prefers-reduced-motion` turns every new animation off; keyboard focus stays visible.
- Commits: plain conventional messages (`feat:`, `fix:`, `docs:`), no trailers, no mention of any assistant or tool that wrote the code. README.md is updated in the same branch for anything a user would notice (Task 9 does the full pass; a task may add its own lines).

## Review Focus

1. A dataset with no applications at all, and one whose applications are all older than 26 weeks: the hero, the calendar (all `--heat-0`, streaks 0), What gets replies ("Too few scored applications to compare yet."), and no since strip, with no console error. Owned by Tasks 5 and 7.
2. The site switch on a site with a handful of applications (Indeed): calendar, replies, and since narrow to that site, and the streak tiles read 0 rather than breaking. Owned by Tasks 4 and 5.
3. The collapsed sidebar (window under 1100 px): the sheet keeps its inset and radius, the run card shrinks to its dot and short label, nothing overflows. Owned by Task 2.
4. Dropping a card on its own lane, on a collapsed Rejected lane, and a save the server refuses: nothing happens, the lane opens after the drop, and the board stays as the server has it with the error toast. Owned by Task 8.
5. A Needs attention button pressed twice quickly, or pressed while a quiet reload is running: one save, the button disabled while it runs, the item gone after the reload. Owned by Task 6.

---

### Task 1: Tokens and the second typeface

**Files:**
- Modify: `src/dashboard/public/css/tokens.css`, `src/dashboard/public/css/base.css` (font faces), `scripts/check-contrast.mjs`

**Interfaces:**
- Produces: `--backdrop`; new values for `--bg`, `--surface`, `--surface-2`, `--surface-3`, `--track`, `--raised`, `--border`, `--border-strong`, `--text`, `--text-2`, `--text-3`; `--heat-0` to `--heat-4`; `--radius` 8px, `--radius-inner` 12px, `--radius-card` 16px, `--radius-hero` 20px, `--radius-sheet` 16px; `--font-display` leading with `"Bricolage Grotesque Variable"`; `--fs-hero`/`--lh-hero` 40px/44px, `--fs-title`/`--lh-title` 28px/34px, `--fs-kpi`/`--lh-kpi` 32px/36px, `--fs-figure-sm`/`--lh-figure-sm` 22px/26px, `--fs-panel-title`/`--lh-panel-title` 22px/28px, `--tracking-display` -0.02em; `--sidebar-w` 240px.

- [ ] **Step 1:** In tokens.css set the neutral values of spec 4.1 for both themes (`--bg` is the sheet's colour). `--track` takes the surface-2 value; `--raised` takes the surface-3 value in the dark theme and `#ffffff` in the light one. Add `--backdrop` to both themes. Keep the accent, status, site, stage, and hue tokens as they are.
- [ ] **Step 2:** Add `--heat-0` to `--heat-4` with the spec's values per theme, the radius and type tokens above, and `--sidebar-w: 240px`. Light `--shadow-card`: `0 1px 2px rgba(22, 19, 31, 0.04), 0 4px 14px rgba(22, 19, 31, 0.06)`; dark `--shadow-panel`: `0 24px 64px rgba(0, 0, 0, 0.55), 0 2px 6px rgba(0, 0, 0, 0.3)`; light `--shadow-panel`: `0 24px 64px rgba(23, 18, 31, 0.16), 0 2px 6px rgba(23, 18, 31, 0.06)`. Update the file's header comment for the backdrop and sheet.
- [ ] **Step 3:** In base.css add two `@font-face` rules for `"Bricolage Grotesque Variable"` (the Latin and Latin Extended files, `font-weight: 200 800`, `font-stretch: 75% 100%`, `font-display: swap`, `format("woff2-variations")` then `format("woff2")`), with the unicode ranges the Plus Jakarta Sans faces already use for the same two subsets.
- [ ] **Step 4:** In check-contrast.mjs add `backdrop` to `SURFACES` (sidebar text sits on it) and update its header comment.
- [ ] **Step 5:** Run `node scripts/check-contrast.mjs`. Expected: "All pairs pass." If a pair fails, darken (light theme) or lighten (dark theme) only that text token in small steps until it passes, and name the changed value in the commit message.
- [ ] **Step 6:** Run `npm run typecheck`. Expected: clean.
- [ ] **Step 7:** Commit: `feat: new dashboard tokens: a backdrop behind the sidebar and a raised page, greys with a violet cast, a calendar ramp, radii by nesting, and Bricolage Grotesque for titles and figures`

### Task 2: Shell: the backdrop, the sheet, the sidebar, and the page header

**Files:**
- Modify: `src/dashboard/public/css/layout.css`, `src/dashboard/public/js/components/shell.js`, `src/dashboard/public/js/components/sync.js`, `src/dashboard/public/css/components.css` (only the sections "Pill tabs, the site dots, sync, and run indicators" from "One indicator per running site" on, and "The run indicators in the sidebar")

**Interfaces:**
- Consumes: Task 1 tokens.
- Produces: `export function pageSubtitle(routeName: string, range: { preset, from, to }, now: Date): string` in shell.js; the shell's page header has `.page-header__subtitle`; the sync summary gains `today: Array<{ site, made, cap }>` (copied from the overview's `today`).

- [ ] **Step 1:** layout.css: the shell's background is `--backdrop`; `.sidebar` has no background and no right border; `.content` is the sheet: `margin: 8px 8px 8px 0`, `border: 1px solid var(--border)`, `border-radius: var(--radius-sheet)`, `background: var(--bg)`, `box-shadow: var(--shadow-card)` in the light theme only; the radial glow and `--page-hue` use go. Keep `overflow: auto` and `scroll-padding-top` on `.content`.
- [ ] **Step 2:** Sidebar items (spec 4.2): the icon in `--text-2`; the current item (`[aria-current="page"]`) a pill of `--surface-2` with its icon in `var(--hue)`; the bar at the sidebar's edge goes; count badges a pill of `--surface-2` in `--text-2`, the Overview's warn badge as now. The collapsed sidebar keeps the pill as the current page's mark.
- [ ] **Step 3:** shell.js: the page header loses its icon tile (remove `iconHost` and `.page-header__icon` CSS); the title and the crumb sit on one line with `.page-header__subtitle` under them. The title uses `--font-display`, `--fs-title`/`--lh-title`, weight 650, `--tracking-display`.
- [ ] **Step 4:** Implement `pageSubtitle(routeName, range, now)`: for `overview`, the day as `Intl.DateTimeFormat('en-GB', { weekday: 'long', day: 'numeric', month: 'long' })` formats it, a comma, then `all time` for the `all` preset, the custom label as `rangeLabel` gives it for `custom`, else `the ` plus `rangeLabel(range)` in lower case ("Sunday 29 November, the last 30 days"); for any other route with `range: true` in ROUTES, `rangeLabel(range)`; otherwise an empty string (the subtitle element is hidden). The shell sets it in `setPage` and again when `range` changes.
- [ ] **Step 5:** sync.js: add `today: overview.today ?? []` to the summary. The run indicator becomes a run card per running site: `.pulse-dot`, the site's name, "{n} sent", and when that site's `today` entry has a cap above 0, a 4px bar of `today.made / cap` in `var(--site-<id>)`. Keep the existing `title`, `aria-live`, and the collapsed sidebar's short label beside the dot.
- [ ] **Step 6:** Run `node --check` on shell.js and sync.js, `node scripts/check-contrast.mjs`, `npm run typecheck`. Expected: all clean.
- [ ] **Step 7:** Commit: `feat: the sidebar sits on a backdrop and each page on a raised sheet; the current page is a pill in its colour; the page header shows the title in the display face with the day or the range under it; a run going is a card with its progress against the day's limit`

### Task 3: Shared parts: cards, controls, tables, and the detail panel

**Files:**
- Modify: `src/dashboard/public/css/components.css`, `src/dashboard/public/css/pages.css` (only rules that restate card, table, or control looks), `src/dashboard/public/css/charts.css` (only colours and radii)

**Interfaces:**
- Consumes: Task 1 tokens.

- [ ] **Step 1:** Cards (`.card`): radius `--radius-card`; no border in the dark theme; `--shadow-card` in the light theme; the card header's icon roundel keeps its hue.
- [ ] **Step 2:** Controls: buttons and inputs take `--radius`; pill tabs and segmented controls sit on `--track` with the chosen one on `--raised`; chips and badges stay pills.
- [ ] **Step 3:** Data table: wrapped in a card surface with `--radius-card`, rows 52px at the comfortable density and 40px at compact (keep the Density menu working; update its words if they name a height), the open row's tint and bar as now.
- [ ] **Step 4:** Detail panel (`.panel`): inset 16px from the window's top, right, and bottom, `--radius-card`, `1px solid var(--border-strong)`, `--shadow-panel`; its header title in `--font-display` at `--fs-panel-title`; the initials at 48px.
- [ ] **Step 5:** Popover, toast, command palette, skeleton, and empty states: radii from the scale (popover and palette `--radius-inner`, toast `--radius-inner`), surfaces as now.
- [ ] **Step 6:** Run `node scripts/check-contrast.mjs` and `npm run typecheck`. Expected: clean.
- [ ] **Step 7:** Commit: `feat: cards without borders in the dark theme and with a soft shadow in the light one, radii by nesting, controls on a track, 52px table rows, and a floating detail panel with its title in the display face`

### Task 4: Server: calendar, replies, since, and the attention item's link

**Files:**
- Modify: `src/dashboard/aggregate.ts`, `src/dashboard/routes.ts` (the overview handler, `parseOverviewQuery`, and the route comment)

**Interfaces:**
- Produces, on `Overview` in aggregate.ts:
  - `calendar: { from: string; days: Array<{ day: string; count: number }> }` (spec 4.3, "The calendar's data and streaks").
  - `replies: { bySite: Array<{ site: PortalId; applications: number; replied: number }>; byScore: Array<{ band: '85-100' | '70-84' | '50-69' | '0-49'; applications: number; replied: number }>; unscored: { applications: number; replied: number }; aiMinScore: number | null }` (spec 4.6).
  - `since?: { at: string; applications: number; recruiterActions: number; runs: number }` (spec 4.4), present only when the request gave `since`.
  - `AttentionItem.url: string | null`.
- `OverviewInput` gains `since?: string` and `aiMinScore?: number | null`; `parseOverviewQuery` accepts `since` (an ISO time `Date.parse` reads; else 400 `invalid since`).

- [ ] **Step 1:** `calendar`: from the Monday 25 weeks before the Monday of `dataset.today`'s week to `dataset.today`, one entry per day, counting each row as `applicationsByDay`'s `bySite` does (any kind but skipped and failed, with a known date), over all the dataset's rows whatever the range.
- [ ] **Step 2:** `replies`: over all time on the rows the response rate counts (`application` and `site_only` kinds), `replied` when `RANK[row.reached] >= RANK.viewed`; `bySite` for each site that has at least one such row, in the site list's order; `byScore` by `row.match?.score` in the four bands (lower edge included), every band listed even when empty; `unscored` for rows with no `match`; `aiMinScore` from the input (the route passes the configured AI_MATCH_MIN_SCORE, as the applications route does).
- [ ] **Step 3:** `since`: when `input.since` is given, `applications` counts `application` and `unknown` rows with `dryRun !== true` and `appliedAt` after it; `recruiterActions` counts rows with at least one recruiter action (as `recruiterActionDays` finds them) dated after it, each row once; `runs` counts `finished` run events after it.
- [ ] **Step 4:** `attentionItems` sets `url: row.url ?? null` on items about an application and `null` on the others.
- [ ] **Step 5:** routes.ts: parse `since`, pass `since` and the AI minimum score into `buildOverview`, and extend the route comment for `GET /api/overview` with `since` and the new fields.
- [ ] **Step 6:** Scratch check (session scratchpad, not committed): build a made-up `DashboardData` with records on three sites over four weeks (dry runs and unknowns among them), a few status histories with recruiter actions, two finished runs, and match scores across the bands; call `buildDataset` and `buildOverview` and print `calendar.days.length`, the first `day` (a Monday), the last `day` (today), a few counts, `replies`, and `since` for a time two weeks back. Expected: the counts match the made-up data by hand.
- [ ] **Step 7:** Run `npm run typecheck`. Expected: clean.
- [ ] **Step 8:** Commit: `feat: the overview's answer carries the 26-week calendar of applications, the reply rates by site and by AI score band, and with since= what changed after a moment; attention items carry the job's link`

### Task 5: Overview hero and the hunt calendar

**Files:**
- Create: `src/dashboard/public/js/charts/calendar.js`
- Modify: `src/dashboard/public/js/pages/overview.js` (the Today band becomes the hero), `src/dashboard/public/css/components.css` (replace the "The Overview's Today band" section), `src/dashboard/public/css/charts.css` (calendar)

**Interfaces:**
- Consumes: `overview.calendar` (Task 4), Task 1 tokens.
- Produces: `export function createCalendar(container, { onDay })` returning `{ update({ from, days, today }), destroy() }`; `export function streaks(days, today)` returning `{ current: number, longest: number, best: { day: string, count: number } | null }` (both in calendar.js).

- [ ] **Step 1:** `streaks(days, today)` per spec 4.3: consecutive days with a count of at least 1; the current streak from today back, or from yesterday when today's count is 0; the longest and the best day over `days`. Check it in a scratch script with three made-up runs of days (today 0, today 2, an empty list). Expected: the hand-worked values.
- [ ] **Step 2:** `createCalendar`: an SVG or a CSS grid of 12px cells with 4px gaps, Monday on top, month names over the first column of each month, Mon, Wed, Fri at the left, the level by count (0 is `--heat-0`; 1 to 4 split at the quartiles of the non-zero counts shown, rounded up, so one busy day does not wash out the rest), today with a 1.5px `--text` outline. Each cell is a button with the name "Sat 7 Nov: 72 applications"; one tab stop for the grid, the arrow keys move a day (left and right a week, up and down a day), Enter presses it. `onDay(day)` runs on a press.
- [ ] **Step 3:** In overview.js the hero replaces `todayBand`: the greeting in `--font-display` at `--fs-hero`; `daySentence` as now; the three meter tiles (spec 4.3) in place of the rings; the run lines as now; the calendar at the right with its "Less ... More" legend and the three streak tiles (`--fs-figure-sm`). `onDay` navigates to `hrefFor('/applications', { range: 'custom', from: day, to: day })`, using the address keys the range control already writes.
- [ ] **Step 4:** On the page's first load only, the cells fade in column by column over 400ms (the figures' count-up stays); nothing moves with reduced motion or on a quiet reload.
- [ ] **Step 5:** Update the skeleton view to the hero's shape.
- [ ] **Step 6:** Run `node --check` on both files, `node scripts/check-contrast.mjs`, `npm run typecheck`. Expected: clean.
- [ ] **Step 7:** Commit: `feat: the Overview opens on a hero: the greeting and the day, today against each site's limit as meters, and a 26-week calendar of applications with the current and longest streak and the best day; a day opens its applications`

### Task 6: Since you were last here, and buttons on Needs attention

**Files:**
- Modify: `src/dashboard/public/js/state.js` (the `lastSeenAt` choice), `src/dashboard/public/js/pages/overview.js` (the strip, the attention items' buttons), `src/dashboard/public/css/components.css` ("Lists on the overview" section and a new strip section)

**Interfaces:**
- Consumes: `overview.since`, `AttentionItem.url` (Task 4); `saveAnnotation(id, patch)` from api.js; `toast` from toast.js; `dayKey()` from state.js.
- Produces: `export function sinceMoment()` in overview.js returning the session's ISO time or null.

- [ ] **Step 1:** state.js: `lastSeenAt` (ISO string or null; default null; an unreadable value reads as null).
- [ ] **Step 2:** `sinceMoment()` per spec 4.4: `sessionStorage` key `jobApplier.since` holds the session's moment (`'none'` when there was no earlier visit); on the first call of a tab, copy `lastSeenAt` into it and set `lastSeenAt` to now; on `visibilitychange` to hidden, set `lastSeenAt` to now.
- [ ] **Step 3:** The overview request adds `since` when `sinceMoment()` is not null. The strip (spec 4.3 item 2, 4.4) renders between the hero and the figures when any of `applications`, `recruiterActions`, `runs` is above 0: "Since {weekday} {HH:mm}" (or "Since {d Mon} {HH:mm}" when more than six days back), then each count above 0 as an icon and words ("3 recruiter actions", "13 applications sent", "1 run finished") linking as the spec says, then a Mark as seen button that sets the session's moment to now and removes the strip.
- [ ] **Step 4:** Attention items (spec 4.5): each kind's buttons, built with the existing `button()` helper (`small: true`); a button is disabled and shows its busy state while its save runs; success shows the toast and calls the page's quiet reload; failure shows `toast.error(error.message)` and leaves the item. Check on {Site} is an `<a target="_blank" rel="noopener">` to `item.url`, shown only when `url` is set. The item's title link to the detail panel stays.
- [ ] **Step 5:** Run `node --check` on the changed files and `npm run typecheck`. Expected: clean.
- [ ] **Step 6:** Commit: `feat: since you were last here: what changed since the last visit, cleared with Mark as seen; Needs attention items have their own buttons: Mark applied, Check on the site, Done, In 3 days, Add a rule, Open Health, Sync now`

### Task 7: Overview body: figures, how far they got, what gets replies, recent activity

**Files:**
- Modify: `src/dashboard/public/js/pages/overview.js`, `src/dashboard/public/js/components/kpi.js` (a grouped variant), `src/dashboard/public/css/components.css` ("KPI tiles", "Lists on the overview"), `src/dashboard/public/css/charts.css` (funnel)

**Interfaces:**
- Consumes: `overview.replies` (Task 4), `overview.funnel`, `overview.stages`.
- Produces: `export function repliesSentence(replies)` in overview.js returning the sentence of spec 4.6 (with "Your threshold is {n}." appended when `aiMinScore` is a number).

- [ ] **Step 1:** The six figures in one card titled by the range ("Last 30 days"), three by two, hairlines between the cells, each cell's sparkline at its foot; `kpiCard` keeps its options and gains `{ grouped: true }` for the borderless cell look. The Needs attention and Follow-ups due cells keep their action and link.
- [ ] **Step 2:** How far they got: the funnel as labelled bars (stage dot and name, the share of the step before, the count, a bar against the first step) and under a rule "Where they stand now" as one stacked bar of `overview.stages` with a legend of name and count; the Stages donut card goes from the Overview.
- [ ] **Step 3:** `repliesSentence(replies)` per spec 4.6, then the What gets replies card: the sentence, then By site and By AI score as bars of the rate with "{rate}% of {applications}" (rates to one decimal), the site bars in the site colours and the score bars in the accent, a band with no applications shown as "none yet". Check `repliesSentence` in a scratch script with five made-up `replies` objects covering each wording. Expected: the spec's sentences.
- [ ] **Step 4:** Recent activity: round icon tiles in the hue of what happened, the title over the detail, the time at the right.
- [ ] **Step 5:** The page order of spec 4.3: hero, strip, figures beside Needs attention, Applications per day beside How far they got, What gets replies beside Recent activity; one column under 1100px.
- [ ] **Step 6:** Run `node --check`, `node scripts/check-contrast.mjs`, `npm run typecheck`. Expected: clean.
- [ ] **Step 7:** Commit: `feat: the Overview's figures share one card; the funnel and the stages are one card, How far they got; What gets replies shows the reply rate by site and by AI score with what it means for your threshold; recent activity in round tiles`

### Task 8: Pipeline drag and drop, and the Applications page

**Files:**
- Modify: `src/dashboard/public/js/pages/pipeline.js`, `src/dashboard/public/css/pages.css` ("Pipeline board", "Applications: the quick views"), `src/dashboard/public/css/components.css` ("Kanban")

**Interfaces:**
- Consumes: pipeline.js's existing `move(row, stage)` and `address.set({ expand })`.

- [ ] **Step 1:** Lanes and cards per spec 4.8: lanes on `--surface` with `--radius-card`, cards on `--surface-2` with `--radius-inner`.
- [ ] **Step 2:** Cards get `draggable="true"`; the title link and the buttons inside get `draggable="false"`. `dragstart` stores the row's id in `dataTransfer` and marks the card `.is-dragging` (opacity 0.4); every lane (collapsed ones too) is a drop target: `dragover` on another lane shows `.kanban__drop` (a dashed `--accent` slot with "Drop to mark as {stage in lower case}"), `drop` calls `move(row, stage)`, and a drop on Rejected or Withdrawn adds it to `expand` after the save; a drop on the card's own lane does nothing; `dragend` clears every mark.
- [ ] **Step 3:** Applications: the quick views as one row of pills with counts on `--track`, the table card of Task 3, nothing else in its behaviour changes.
- [ ] **Step 4:** Run `node --check` on pipeline.js and `npm run typecheck`. Expected: clean.
- [ ] **Step 5:** Commit: `feat: Pipeline cards can be dragged to another lane to set their stage, with a drop slot in the lane under them; lanes and cards in the new surfaces; the Applications quick views as one row of pills`

### Task 9: README, the design note's "As built", and the whole-branch pass

**Files:**
- Modify: `README.md`, `docs/superpowers/specs/2026-11-29-dashboard-ui-v3-design.md` (a section 8 "As built")

- [ ] **Step 1:** README: the dashboard's description for the backdrop and sheet, the page header's line, the run card, the Overview's hero and calendar (a day opens its applications), since you were last here and Mark as seen, the Needs attention buttons, How far they got, What gets replies, the Pipeline's drag and drop, the second typeface and its licence, and `GET /api/overview`'s `since` and new fields where the README lists the API. Search the README for every place that names the rings, the Stages donut, the page glow, the page icon in the header, or the tiles, and update each.
- [ ] **Step 2:** `.env.example` is unchanged (no setting is added); confirm by diffing the env schema's keys with it.
- [ ] **Step 3:** Spec section 8 lists where the build differs from the design, one line each.
- [ ] **Step 4:** Run `npm run typecheck` and `node scripts/check-contrast.mjs`. Expected: clean.
- [ ] **Step 5:** Commit: `docs: the README describes the dashboard's third redesign, and its design note says where the build differs from it`
