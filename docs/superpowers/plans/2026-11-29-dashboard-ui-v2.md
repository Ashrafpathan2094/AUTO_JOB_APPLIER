# Dashboard redesign, second pass: implementation plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Rework the shell and the Overview around today, add a command palette, quick views, score rings, and a self-hosted typeface, without losing any feature.

**Architecture:** Plain ES modules and CSS under `src/dashboard/public`; one additive server change (`bySite` on each day of `Overview.series.applicationsByDay`). The shell drops its top bar; the sidebar takes the global controls; the page header takes the page's controls and sticks.

**Tech Stack:** Plain JS, CSS custom properties, Node `tsc` typecheck, the dashboard served from the worktree on port 3001 for screenshots.

**Spec:** `docs/superpowers/specs/2026-11-29-dashboard-ui-v2-design.md`

## Global Constraints

- No dependency, no build step, no request off the computer (the font is a local woff2 under `public/fonts` with its OFL licence).
- Every route, address key, filter, shortcut, and saved choice keeps working; `/` still goes to a page's own search box first.
- `node scripts/check-contrast.mjs` ends "All pairs pass."; `npm run typecheck` is clean.
- README updated in the same branch; no tests (the project has none).

## Review Focus

1. Pages that do not split by site or take a date range (Answers, Visibility, Health): the page header shows no controls and no leftover note.
2. The collapsed sidebar (window under 1100 px): the status block's sync and run marks still reachable and labelled; the palette button still opens the palette.
3. The palette over a page with an open detail panel, and Esc inside the palette not closing the panel under it.
4. Quick views when the AI score threshold is not known yet (the list's answer has not arrived): Strong AI match falls back to 70.
5. The stacked chart on a single site (switch on Naukri) and on a range with no applications at all.

---

### Task 1: Type, glow, and tokens
**Files:** `public/css/tokens.css`, `public/css/base.css` (`@font-face`), `public/fonts/*`.
- [ ] `@font-face` for Plus Jakarta Sans Variable (latin and latin-ext unicode ranges, weights 200 to 800, swap) in base.css; `--font` and `--font-display` lead with it.
- [ ] Check tabular figures render at one width (`1111` and `0000` the same width with `tabular-nums`) in the browser.
- [ ] Commit.

### Task 2: Shell
**Files:** `js/components/shell.js`, `css/layout.css`, `css/components.css`, `index.html`, `js/components/sync.js` (caption kept, compact layout class).
- [ ] Shell grid of two columns; sidebar gets the Search button, the status block (`sync.indicator`, `sync.root`, theme, shortcuts, collapse).
- [ ] Sticky `.page-header` with `.page-header__controls` (site switch, range); `setPage` shows only what the page uses; the site note is gone.
- [ ] `main` gets `--page-hue` from the route for the glow; `data-scrolled` toggles the header's rule.
- [ ] Collapsed sidebar: Search, sync, theme, shortcuts, collapse as icon buttons with labels.
- [ ] Commit.

### Task 3: Command palette
**Files:** create `js/components/palette.js`; modify `js/components/shortcuts.js` (Ctrl K row, `/` falls back to the palette), `js/components/shell.js` (button), `css/components.css`.
- **Interfaces:** `openPalette({ router, shell })`, `installPalette({ router, shell })` returning `{ open }`.
- [ ] Pages, Actions, Applications (debounced `/api/applications?search=&pageSize=6&kind=application,unknown,site_only`), Search all.
- [ ] Combobox and listbox roles, `aria-activedescendant`, Up, Down, Enter, Esc; focus back to where it was.
- [ ] Commit.

### Task 4: Score rings and the panel header
**Files:** `js/components/chip.js` (`scoreChip` draws a ring), `css/components.css`, `js/components/application-detail.js` (header).
- [ ] Ring 30 px (44 px in the panel), arc by score, `ok` at or above the minimum, `warn` below, accent while unknown; dashed track when stale; title and screen-reader words unchanged.
- [ ] Panel header: large monogram, ring, stage chip.
- [ ] Commit.

### Task 5: Overview
**Files:** `src/dashboard/aggregate.ts` (`bySite`), create `js/charts/stacked.js`, modify `js/pages/overview.js`, `css/components.css`, `css/charts.css`.
- **Interfaces:** `applicationsByDay[i].bySite: Partial<Record<PortalId, number>>` (applied plus unknown); `createStackedChart(container, { height })` with `update({ points: [{ label, title, parts: [{ key, label, value, color }], line }], lineName, lineColor, summary })`.
- [ ] Today band with greeting, sentence, run lines, rings; tiles beside Needs you; stacked chart beside the funnel; stages and activity.
- [ ] Count-up and ring fill on the first load only, none with reduced motion.
- [ ] Commit.

### Task 6: Quick views
**Files:** `js/pages/applications.js`, `css/pages.css`.
- [ ] Seven views as pill tabs; pressed when the filters equal the view's; Strong AI match uses the list's `aiMinScore`, else 70.
- [ ] Commit.

### Task 7: README, review, merge
- [ ] README: Around the pages (no top bar, sidebar status, page header controls), the palette, `/` and Ctrl K in Keyboard shortcuts, Overview, Applications quick views, the AI score ring.
- [ ] Whole-branch review on Opus; fix; re-review on Haiku; screenshots both themes; merge and push; remove the worktree (node_modules link first).
