# Dashboard redesign, third pass: design

Asked by the owner on 2026-11-29, after the second pass (`2026-11-29-dashboard-ui-v2-design.md`, merged at 5759f08): "use [Figma] and redesign this dashboard with better user interface which is fresh and impressive and the user experience if we can add anything more to it." The owner handed over the how again, so every call below is the builder's, listed in section 7 for the owner to judge.

The screens were drawn first in Figma: file "Job Applier dashboard redesign" (`https://www.figma.com/design/djXCxsIGmTJHp4UrzNDlgR`), page Screens (Overview dark and light, Applications with the detail panel, Pipeline with a card being dragged) and page Foundations (the colour, size, and type tokens and the components). All names and numbers there are made-up samples. Where this note and the file differ, this note wins.

## 1. What was still missing

- **Everything is the same box.** Sidebar, header, tiles, and cards are all bordered rectangles of one weight on one background, so nothing leads the eye and the page reads as a stock admin kit.
- **The day has no picture.** The Today band is a sentence and three small rings; the hunt's rhythm (which days the runs went, how long the streak is) is nowhere.
- **The Overview reports but cannot act.** Needs attention lists unknown outcomes and due follow-ups, but each needs a trip to another page to settle.
- **Nothing says what changed.** Coming back after a day, the owner has to compare numbers in their head to see what is new.
- **Nothing says what works.** The owner set AI_MATCH_MIN_SCORE to 60 by a calibration run; the dashboard never shows whether higher-scored jobs actually get more replies.
- **The board only moves by menu.** The Pipeline's cards change stage through a "Move to" menu; dragging a card is what a board invites.

## 2. Goals, non-goals, anti-goals

Goals: a shape that tells global from page at a glance; an Overview that opens on a picture of the hunt; the common chores done where they are shown; what changed since the last visit; what gets replies; drag and drop on the board; a display typeface for titles and figures.

Non-goals: settings on the dashboard (they stay in `.env`); new pages; any change to how runs apply.

Anti-goals: a feature the README describes that is no longer reachable; motion that repeats on its own; text under 4.5:1 in either theme; colour as the only sign; a request off the computer.

## 3. Approaches considered

- **A. Re-skin the current layout** (new colours and type on the same shell). Cheapest; leaves "every box the same" and adds no UX. Dropped.
- **B. A backdrop and a raised page, an Overview rebuilt around a hunt calendar, and four UX additions.** Chosen: it changes the shape (what reads as fresh), puts the one bold element where the owner looks first, and each addition uses data the server already has.
- **C. A feed-style Overview** (one column of events). Loses the figures and charts the owner reads daily. Dropped.

## 4. Design

### 4.1 Tokens and type

- **Backdrop and sheet.** A new `--backdrop` is the window's colour, behind the sidebar; `--bg` becomes the page's own raised sheet. Dark: backdrop `#0c0b11`, bg `#121019`, surface `#1a1722`, surface-2 `#221e2c`, surface-3 `#2c2738`, border `#29253a`, border-strong `#3a3450`, text `#f3f1f8`, text-2 `#ada8bd`, text-3 `#948fa6`. Light: backdrop `#e8e5f0`, bg `#f7f6fb`, surface `#ffffff`, surface-2 `#f1eff7`, surface-3 `#e7e4ef`, border `#e4e0ed`, border-strong `#cfc9de`, text `#16131f`, text-2 `#575269`, text-3 `#5f5a70`. A faint violet cast in both, from the accent.
- The accent, status, site, stage, and named-hue colours stay as they are.
- **Calendar ramp** `--heat-0` to `--heat-4`: dark `#221e2c #3a2f63 #5a44a6 #8466e6 #b794ff`, light `#ece9f3 #dcd0fb #bba1f8 #9468f0 #6d28d9`.
- **Radii by nesting**, not one radius: sheet 16, hero 20, card 16, inner tile 12, control 8, chip a pill.
- **Cards** have no border in the dark theme (the surface step marks them) and a soft two-layer shadow in the light theme. Tables, inputs, and the detail panel keep their borders.
- **Type.** Bricolage Grotesque (variable, OFL 1.1, self-hosted beside Plus Jakarta Sans) for what is read as a heading or a figure: the page title (28/34), the greeting (40/44), the figures (32/36), the streak figures (22/26), the detail panel's title (22/28), slightly tightened. Plus Jakarta Sans for everything else, as now. Figures keep tabular digits.
- The v2 page glow is removed: the calendar carries the colour.

### 4.2 Shell

- The sidebar sits on the backdrop with no fill of its own. The page sits on a sheet inset 8 px from the window's top, right, and bottom, with the sheet radius, a 1 px border, and its own scroll.
- Sidebar items: the icon in text-2; the current page as a pill of surface-2 with its icon in the page's hue. Group labels stay sentence case.
- A run going shows as a small card at the sidebar's foot: a live dot, the site, applications so far, and a thin bar against the day's limit when the limit is known.
- **Page header**: the title in the display face, and under it one line: today's date on the Overview ("Sunday 29 November"), the range ("Last 30 days") on a page that takes one, nothing otherwise. The open item (crumb) stays after the title. The page icon tile goes (the sidebar shows the page's colour). The site switch and the range stay at the right, only where used.

### 4.3 Overview

From the top:

1. **Hero** (radius 20): at the left the greeting (display, 40), the day in one sentence (as now), today against each site's limit as three small meter tiles (site, "13 / 50", a bar in the site's colour; these replace the v2 rings), and a line per run going. At the right the **hunt calendar**: 26 weeks by 7 days of cells, Monday on top, each cell the day's applications (applied plus unknown, as the chart counts them) in the five-step ramp, today outlined, month names over the columns, Mon, Wed, and Fri at the left, "Less ... More" as its legend. Under it three streak tiles: current streak, longest streak, best day. A cell's tooltip names the day and its count; pressing a cell opens Applications for that day (custom range from and to that day). The calendar follows the site switch and ignores the date range. The cells sweep in once on the page's first load, never with reduced motion.
2. **Since you were last here**, a one-line strip in the accent's tint, only when something changed: "Since Saturday 22:10", then what changed with an icon each (recruiter actions, applications sent, runs finished), and Mark as seen. See 4.4.
3. **The figures** in one card titled by the range, three by two, split by hairlines (not six separate tiles), each with its icon, figure, change, and sparkline at the cell's foot; the Needs attention and Follow-ups due cells keep their links.
4. **Needs attention** beside the figures, each item with its buttons (4.5).
5. **Applications per day** (the stacked columns, unchanged in meaning) beside **How far they got**: the funnel as labelled bars with each step's share of the one before, and under a rule "Where they stand now", the stages as one stacked bar with a legend (this replaces the Stages donut card).
6. **What gets replies** (4.6) beside **Recent activity** (round icon tiles, unchanged in meaning).

**The calendar's data and streaks** (builder's calls, from the builder check):

- `Overview.calendar: { from: string; days: Array<{ day: string; count: number }> }`. `from` is the Monday 25 weeks before the Monday of today's week; `days` holds every day from `from` to today inclusive, oldest first (176 to 182 entries), so entry `i` sits in column `floor(i / 7)` and row `i % 7` (Monday on top). The days after today in this week get no cell.
- A day's count is the `bySite` total `applicationsByDay` gives that day (applied plus unknown, every site shown, counted the same way so the calendar and the chart agree), worked out over all the dataset's rows whatever the range; the site switch applies through `narrowDataset`. Days are India's calendar days (`dataset.dayKey`), as everywhere else.
- The client works out the streak tiles from `days`: a streak day is a day with a count of at least 1, and a streak is consecutive calendar days, weekends included. The current streak counts back from today, or from yesterday while today has none yet (so it stays alive until today ends); the longest streak and the best day are over the weeks shown. The best day's tile names its date.
- Cells are buttons with the day and count as their name ("Sat 7 Nov: 72 applications"); the grid is one tab stop with the arrow keys moving between days.

### 4.4 Since you were last here

- The dashboard remembers when it was last open (`lastSeenAt` in the saved choices). The first Overview load of a browser session keeps the previous `lastSeenAt` for the session as the "since" moment and writes the present one; leaving the tab (it becomes hidden) writes the time again. With no earlier visit there is no strip.
- `GET /api/overview?since=<ISO time>` adds `since: { at, applications, recruiterActions, runs }`: live applications made after `at` (dry runs left out), recruiter actions (a site's status beyond applied) after `at`, and runs finished after `at`, on the site shown. Without `since` the answer has no `since` block.
- The strip shows only the counts above zero and hides when all are zero. Mark as seen moves the session's "since" to now and hides the strip. Each count links where it can: recruiter actions to Applications with Heard back, applications to Applications for the range since then, runs to Runs.
- Builder's calls: `recruiterActions` counts applications with a recruiter action dated after `at`, each once (Naukri can date all of an application's statuses to the same second, which is why the Recruiter actions figure counts applications too). The session's "since" lives in `sessionStorage`, which is per tab: a tab keeps the moment it started with, and a new tab starts from the last time any tab was open or hidden. `lastSeenAt` is a new saved choice in state.js (an ISO time or null, null by default, anything unreadable read as null).

### 4.5 Needs attention, with its buttons

Each item keeps its title link (the detail panel) and gets buttons for what it needs:

- **Unknown outcome**: Mark applied (sets the owner's stage to Applied, as the Pipeline's menu does) and Check on Naukri, Indeed, or Wellfound (the job's page, a new tab). `AttentionItem` gains `url` (the job's page, or null).
- **Follow-up due**: Done (clears the follow-up date) and In 3 days (moves it three days from today).
- **Question needs you**: Add a rule (the Answers page).
- **Provider cooling down** and **Profile refresh**: Open Health.
- **Sync overdue**: Sync now (as now).

A button shows it is working while its save runs, then a toast says what was done ("Marked Backend Engineer as applied."), and the Overview reloads quietly. An error toast leaves the item as it was.

Builder's calls: the buttons save through `POST /api/applications/:id/annotation` (`saveAnnotation` in api.js), as the detail panel and the Pipeline menu do; the last save wins, as there. In 3 days is three days after today as `dayKey()` in state.js counts today. `url` is the row's own `url` (the job's page on its site), whatever kind the row is.

### 4.6 What gets replies

- `Overview.replies`: over all time on the site shown, the tracked applications the response rate counts (made by the tool or listed by a site; unknown outcomes left out), `bySite: [{ site, applications, replied }]` and `byScore: [{ band, applications, replied }]` for the AI score bands 85 and up, 70 to 84, 50 to 69, and under 50, plus `unscored: { applications, replied }` and `aiMinScore` (AI_MATCH_MIN_SCORE). "Replied" is the response rate's: viewed or further, rejections after that included.
- The card shows one sentence first, then the two breakdowns as bars with each rate and its count ("8.2% of 191"). The sentence compares jobs scored 70 or more with the scored rest when each side has at least ten applications: "Jobs the AI scored 70 or more got a reply 3 times as often as the rest." (or "about as often", or "less often"), followed by "Your threshold is 60."; with too few, "Too few scored applications to compare yet."
- All time, not the range: replies come days after applying, and a short range would mislead.
- Builder's calls: the bands use the AI score (`row.match.score`), never Naukri's own match score; each band includes its lower edge (85 to 100, 70 to 84, 50 to 69, 0 to 49). The sentence's ratio is the rate of jobs scored 70 or more over the rate of the scored rest: 1.25 or more reads "got a reply {k} times as often as the rest" (k to one decimal, a trailing .0 dropped); 0.8 or less reads "got replies less often than the rest ({a}% against {b}%)"; between, "got replies about as often as the rest ({a}% and {b}%)". When the rest has none and the 70-or-more side has some: "Jobs the AI scored 70 or more got replies ({a}%); the rest got none yet." When neither side has any: "No scored application has had a reply yet."

### 4.7 Applications and the detail panel

- Quick views as one row of pills with counts; the toolbar's search box and filter chips as now; the table on a card with 52 px rows, the company's initials, title over company, the site as a dot and name, the stage pill, the AI ring.
- The detail panel floats: inset 16 px from the window's edges, the card radius, a strong border, and a deep shadow; its header has the initials at 48 px, the title in the display face, the company and place, the site, stage, and when, the ring at 44 px, and the actions in a row.

### 4.8 Pipeline: drag and drop

- Lanes on the card surface with a coloured dot, name, and count; cards on surface-2 with the initials, title, company, site, age, and ring.
- A card can be dragged to another lane: the lane under it shows a dashed drop slot in the accent ("Drop to mark as shortlisted"); dropping saves the stage exactly as the "Move to" menu does (the same toast, the same reload). The card being dragged fades in place.
- Dropping on Rejected or Withdrawn opens that lane. The keyboard keeps its way: the card's menu still moves it, and the arrow keys still move the focus.
- Builder's calls: the browser's own drag and drop on the card (`draggable`), with the card's title link and buttons not draggable themselves, so a press on them still opens or acts; a collapsed Rejected or Withdrawn lane takes a drop as it is and opens after it; a drop on the card's own lane does nothing; a failed save shows the error toast and the board stays as the server has it. No touch dragging: the card's menu covers touch.

### 4.9 The other pages

Skipped, Companies, Emails, Links, Posts, Answers, Runs, Visibility, and Health take the new tokens, shell, cards, tables, and controls without layout changes of their own.

Builder's calls: the page header's line under the title follows `range` in router.js ROUTES: the Overview shows today's date and the range ("Sunday 29 November, the last 30 days"); the other pages with `range: true` (Applications, Skipped, Companies, Emails, Links, Posts, Runs) show the range ("Last 30 days"); Pipeline, Answers, Visibility, and Health show none. The sheet is the existing scroll container (`main.content`), inset, so the sticky header and the table headers that stick under it keep working as they do; the detail panel stays fixed to the window.

### 4.10 The second typeface

Bricolage Grotesque from the npm registry's `@fontsource-variable/bricolage-grotesque` (SIL OFL 1.1), the Latin and Latin Extended woff2 files with every axis the package ships (weight at least; width and optical size when present), copied into `public/fonts` with the licence text beside them, `font-display: swap`.

## 5. Constraints

- No dependency and no build step; Bricolage Grotesque is a local woff2 with its licence beside it.
- Server changes are additive: `calendar`, `replies`, and `since` on the overview's answer, `url` on attention items, and the overview's `since` parameter (a valid ISO time, else 400).
- Every route, address key, filter, shortcut, and saved choice keeps working.
- `node scripts/check-contrast.mjs` passes with the backdrop added to its surfaces; `npm run typecheck` is clean; the README is updated in the same branch; no tests.

## 6. Figma

Drawn with the Figma connector on the owner's Starter team, which allows about 20 tool calls a month and one mode per variable collection, so the file has a "Color dark" and a "Color light" collection with the same names. One defect is left in the file: on the Pipeline screen the cards' initials tiles show solid instead of tinted (the tint was lost after a late edit, and the plan's call limit was reached before it could be fixed).

## 7. For the owner to look at

- The backdrop and the raised page, and the violet cast in the greys.
- Bricolage Grotesque for titles and figures.
- The hunt calendar as the Overview's hero, and the meters in place of the v2 rings.
- "Since you were last here": when a visit counts as seen (the start of a browser session, and leaving the tab).
- The buttons on Needs attention, and "In 3 days" as the follow-up snooze.
- What gets replies: all time rather than the range, the score bands, and the ten-application floor for the sentence.
- Drag and drop on the Pipeline.

## 8. As built

Where the build differs from sections 1 to 7, one line each:

- Applications' quick views are one row of pills without counts (4.7): the list's answer has no count for Follow-up due, Starred, or Strong AI match, and adding them would be new server work; the counts the Figma file shows are missing.
- What gets replies has a "Not scored" row under By AI score, from `replies.unscored` (4.6), shown when it holds applications: on the owner's data most applications are unscored, so leaving it out would mislead.
- Light-theme cards keep a 1 px hairline border beside the shadow (4.1): white cards on the near-white sheet need an edge. Dark-theme cards have none, as designed.
- The run card in the sidebar shows the site's name and "{n} sent" side by side on one line, with a bar against the day's limit under them (a screen reader hears "{site} run going" with the name) (4.2), not "applications so far"; with the limit unknown the bar is left out, and the collapsed sidebar shows the site's short label.
- The page header's day on the Overview refreshes on navigation or a range change, not at midnight (4.9): a page left open past midnight shows the old date until the next navigation.
- `since.runs` counts only the runs of the site shown and leaves out dry runs (4.4), like `since.applications`.
- The drop slot (4.8) is the first item at the top of an open lane's list and sticks there while the lane scrolls; in a collapsed lane it follows the header. At the end of the list it was never seen on a long lane.
- `charts/funnel.js` is removed: How far they got draws the funnel as labelled bars on the page (4.3), and nothing else imported it. `js/replies.js` holds the What gets replies sentence apart from the page so it holds no DOM.
- The Overview's hero is two columns (greeting and meters, calendar and streaks) only from 1100px up; below that the calendar goes under the words in its own cells (4.3), and its Less to More key then sits at the box's right edge, not the grid's.
- The best day takes the latest of days with an equal count (4.3).
- The meters carry no site dot (4.3): the site's name, and its colour on the bar, tell the site.
- Pressing a calendar cell goes through the router to Applications with a custom range from and to that day, the same address a link makes (4.3).
- Needs attention items keep their title, time, and detail in one column with the buttons on a row under the detail (4.5); button names begin with their visible words, and focus returns to the pressed button when a save fails.
- The density heights are 52 px and 40 px (the `--row-h` and `--row-h-compact` tokens), as the Density menu says; they were 44 px and 36 px.
- The Stages donut card is gone from the Overview (its stages are the bar under "Where they stand now" in How far they got); the donut itself stays on Visibility.
- lastSeenAt: the time the dashboard was last open or left (4.4) is its own localStorage key, `jobApplier.lastSeenAt`, handled in `js/pages/overview.js` next to `sinceMoment()`, not a saved choice in `state.js`: a tab reads it afresh at its first call and writes it at once (no timer) at that call, when it turns hidden, and on `pagehide`, so leaving a tab rewrites none of the other saved choices and a closing tab still records its time.
- After an attention save succeeds and the quiet reload removes the item, focus goes to the next item's first button, else the card's title; while a save runs, a reload draws that item's buttons disabled with aria-busy (4.5).
- The hunt calendar's levels (4.3) split the distinct non-zero counts shown into quartiles, rounded up, and the highest count is always level 4, not quartiles of all the non-zero counts: with a daily limit many days share the top count, and quartiles of every count put them on a pale step. A line at the left of the legend names the day under the focus or the pointer, hidden from screen readers.
- The Applications table keeps the site as its N, In, W chip, not "a dot and name" (4.7).
- The detail panel's score ring stays 52 px, not 44 px (4.7).
- Pipeline cards carry the company's initials, small (22 px), at the start of the title line (4.8), the same monogram and colour as the table's.
- The Applications quick views wrap onto a second line in a narrow window (4.7) instead of scrolling sideways.
- In the light theme the sidebar's current page is a pill on `--surface` with `--shadow-card`; the dark theme keeps `--surface-2`.
