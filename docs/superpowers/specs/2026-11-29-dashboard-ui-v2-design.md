# Dashboard redesign, second pass: design

Asked by the owner on 2026-11-29, after the first pass (`2026-11-29-dashboard-ui-refresh-design.md`, merged at ee74f41): "the design looks good but I think it is still missing something both with the UI and the UX perspective, again redesign this and make it better, I like this but I don't want this, I think it can be better." The owner handed over the how again, so every call below is the builder's.

## 1. What was still missing

The first pass coloured the old layout; it did not change how the dashboard works. Looking at it as the owner uses it:

- **The shape is a stock admin template.** A top bar of five controls over every page, a grid of tiles, then cards. Nothing says "this is your job hunt today".
- **What needs the owner is at the bottom of the Overview.** The list of what to act on (unknown outcomes, questions, follow-ups, a provider cooling, a stale sync) sits below four charts.
- **The top bar mixes global and page controls.** Search, sync, and theme are global; the site switch and the date range belong to the page, and they show a note when a page does not use them. At 1000 px the bar wraps to two lines.
- **Getting around is by mouse.** Twelve pages, and the only keyboard way to a job is `/` then typing on Applications.
- **The main chart says little.** A spiky area of applications per day, with no sign of which site did the work.
- **Common views take several clicks.** "Who has looked at my applications", "my follow-ups", "my starred jobs", "the strong matches" each need filter chips opened and set.
- **The type is the system's.** Segoe UI carries no personality of its own.

## 2. Goals, non-goals, anti-goals

Goals: an Overview that opens on today and on what needs the owner; page controls where they apply; one place to jump anywhere or do anything by keyboard; a chart that shows which site did the work; one-click common views of the applications; a typeface and a few marks (rings, a page glow) that make it feel made for this.

Non-goals: new data beyond the per-site daily counts; settings on the dashboard (the owner keeps settings in `.env`); new pages.

Anti-goals: a feature the README describes that is no longer reachable; motion that repeats on its own; text under 4.5:1; colour as the only sign.

## 3. Approaches considered

- **A. Keep the shell, add parts.** A palette and quick views on the old layout. Leaves the top bar's clutter and the Overview's order as they are. Dropped: it answers the parts, not the "missing something".
- **B. Rework the shell and the Overview around today; add the palette, quick views, rings, and a typeface.** Chosen.
- **C. A different layout altogether (a single-column feed).** Loses the tables and the board the owner uses daily. Dropped.

## 4. Design

### 4.1 Shell
- No top bar. The sidebar holds what is global: the brand; a **Search or jump to** button (Ctrl K) that opens the command palette; the three page groups; and at its foot a status block with each site's running run, the last sync with the Sync menu, and three small buttons (theme, shortcuts, collapse).
- Each page starts with a **sticky page header**: the page's icon, title, and open item on the left; the page's own controls (site switch, date range) on the right, only those the page uses. A page that does not split by site shows nothing there, where the old bar showed a sentence. The header blurs what scrolls under it and gains a rule once the page scrolls.
- A soft glow of the page's colour sits at the top of the content.

### 4.2 Command palette
- Ctrl K (or Cmd K) anywhere, the sidebar's Search button, or `/` on a page without a search box of its own opens it; `/` on a page with its own search box still goes to that box (Applications now has one marked so).
- One box over three groups: **Pages** (the twelve, each in its colour, with its `g` shortcut), **Actions** (sync all, sync each site, switch theme, collapse or expand the sidebar, keyboard shortcuts), and **Applications** (the first six matches of the typed words across all time, each opening its details), ending with **Search all applications for "…"**, which opens Applications with that search over all time.
- Up and Down move, Enter opens, Esc closes; it is a combobox over a listbox for assistive technology.

### 4.3 Overview
- **Today**, a band at the top: a greeting by the time of day and one sentence of the day ("You sent 3 applications today. 14 things need you. 18 recruiter actions in the last 30 days."), with a line for each site's run going now; at its right one ring per site, in the site's colour, filled to today's applications against its daily limit, "13 / 50" inside.
- Then the six tiles, three by two, beside **Needs you** (the attention list, moved up from the bottom), so what to act on is on the first screen.
- Then **Applications per day** as columns stacked by site in the site colours, with recruiter actions as a line over them; the funnel beside it.
- Then the stages and the recent activity.
- On the first load of the page the tiles' figures count up once, and the rings fill once; never on the quiet refresh, never with reduced motion.

### 4.4 Applications
- **Quick views** above the toolbar, one click each: All, Waiting to hear (Applied), Heard back (Viewed or further, rejections included), Shortlisted or further, Follow-up due, Starred, Strong AI match (your score or more). A view sets the filters (the date range, the site, and the search stay); changing a filter by hand leaves no view pressed. The filter chips stay for the rest.

### 4.5 Score rings and the detail panel
- The AI score everywhere is a ring: the arc as long as the score, green at or above your score and amber below it, the number in the middle, a dashed track when it came from an earlier resume text. Its tooltip and its words for a screen reader stay as they were.
- The detail panel's header gets the company's initials large in the company's colour, the ring for the AI score when there is one, and the stage as a chip.

### 4.6 Type
- **Plus Jakarta Sans** (variable, 200 to 800), self-hosted from `src/dashboard/public/fonts` under its licence (SIL OFL 1.1, the licence file beside it), Latin and Latin Extended only, `font-display: swap`; the system's sans-serif behind it for anything else.

## 5. Constraints

No request leaves the computer (the font is a local file); the server change is additive (a `bySite` count on each day of the Overview's series); every route and address key stays; the README is updated in the same branch; `scripts/check-contrast.mjs` passes.

## 6. For the owner to look at

- The Today band's sentence and the greeting.
- The quick views and their names.
- The sidebar's status block in place of the top bar.
- The typeface.

## 7. How the build differs from the design

- The list beside the figures keeps its name, Needs attention, so it matches its figure, the sidebar's count, and the README; "Needs you" was only the design's working name.
- The list's items show their name, and under it what they are about, since the list is a third of the width now.
- An empty ring (no applications yet today, or a score of 0) draws no arc: a rounded line end would leave a dot.
- Ctrl K opens the palette even while typing in a box; / does not, as before.
- Applications' own search box is marked as the page's, so / goes to it there, as it went to the old top-bar search on that page.
