# Dashboard UI refresh Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Give the dashboard a palette where colour means something, icons beside every heading that has a meaning, a page header that never cuts the title, a grouped sidebar, and quota meters, in light and dark, with every feature where it was.

**Architecture:** A re-skin in place. New tokens (an orchid accent, eleven named hues, neutrals) and a `data-hue` attribute that sets `--hue`/`--hue-text` on any element; the shared parts (KPI tile, menu item, card, empty state, toast) style themselves from those. The page title moves from the top bar into a page header the shell owns. One shared `card()` builder replaces three copies. No server change.

**Tech Stack:** Plain CSS and ES modules under `src/dashboard/public`; TypeScript typecheck only (`npm run typecheck`); the dashboard served from the worktree on port 3001 for screenshots.

**Spec:** `docs/superpowers/specs/2026-11-29-dashboard-ui-refresh-design.md`

## Global Constraints

- No network fetch from the pages, no dependency, no build step, no server change.
- The site colours, the stage colours, the status colours' meanings, every route, address key, filter, shortcut, and saved choice stay as they are.
- Every text colour at 4.5:1 or more on each surface it sits on, in both themes, measured with `scripts/check-contrast.mjs` (Task 1).
- `prefers-reduced-motion: reduce` turns every animation and transition off (base.css already does; keep it).
- No tests (the project has none): verification is `npm run typecheck`, the contrast script, and screenshots of each page in both themes.
- Commit messages in the project's style: `feat:`/`fix:`/`docs:` and a sentence that says what changed and why; no AI attribution.

## Review Focus

1. A page whose title is long (Applications with an open row's crumb) at 1000 px: the header wraps, nothing is cut, the controls stay usable.
2. A KPI tile whose value is the dash (`–`) or a percentage: the tile's layout holds, the delta chip is absent, the caption shows.
3. The sidebar collapsed (`data-sidebar="collapsed"`): group labels are hidden, icons keep their hue, the attention dot still shows on Overview, the tooltip still names the page.
4. Dark theme on the Skipped page's reason buttons and the Emails page's setup list: the pill tabs' chosen state and the ✓/! marks hold contrast.
5. A match bar at 0, at 33, at 34, at 66, at 67, at 100: the colour steps at 34 and 67 and the number stays readable.

---

### Task 1: Tokens and the contrast check

**Files:**
- Modify: `src/dashboard/public/css/tokens.css` (whole file)
- Create: `scripts/check-contrast.mjs`

**Interfaces:**
- Produces: CSS variables `--accent`, `--accent-hover`, `--on-accent`, `--accent-text`, `--accent-fill`, `--accent-line`; `--c-<hue>` and `--c-<hue>-text` for hue in violet, indigo, blue, cyan, teal, green, lime, amber, orange, rose, pink, slate; `--hue` and `--hue-text` set by `[data-hue="<hue>"]`; `--surface-3`, `--border-strong`, `--text-3`; `--radius: 6px`, `--radius-card: 10px`, `--shadow-card` (light only; `none` in dark); the status, site, stage, spacing, type, layout, z, motion, and focus tokens as today.

- [ ] **Step 1: Write `scripts/check-contrast.mjs`**: reads `tokens.css`, resolves the light and dark values of every `--*-text` and `--text`, `--text-2`, `--text-3`, `--on-accent`, computes WCAG contrast against `--bg`, `--surface`, `--surface-2`, and against the 14% mix of the matching base over `--surface` (emulating `color-mix(in srgb, base 14%, surface)`), prints a table, and exits 1 when any pair is under 4.5 (3.0 for `--text-3`, which is only for captions of 14px+ bold or decorative marks; name it so in the script).
- [ ] **Step 2: Rewrite `tokens.css`** with the palette of spec 6.1: light and dark neutrals, the orchid accent, the eleven hues plus slate, the `[data-hue]` rules, the larger radii, the card shadow, and the existing status, site, stage, spacing, type, layout, z, motion, and focus tokens. Keep the header comment's facts true.
- [ ] **Step 3: Run `node scripts/check-contrast.mjs`** and tune the `-text` values until it passes in both themes.
- [ ] **Step 4: Commit** `feat: new dashboard tokens, an orchid accent, eleven named hues set through data-hue, and a contrast check`.

### Task 2: Shell: page header, grouped sidebar, brand mark, top bar

**Files:**
- Modify: `src/dashboard/public/js/router.js` (ROUTES: add `hue` and `group` to each route)
- Modify: `src/dashboard/public/js/components/shell.js`
- Modify: `src/dashboard/public/js/icons.js` (add `send`, `bell`, `trending`, `funnel`, `pie`, `bolt`, `sparkles`, `folder`, `sliders`, `briefcase`, `mail-open`, `target`, `inbox`)
- Modify: `src/dashboard/public/index.html` (the pre-script shell mirrors the new structure)
- Modify: `src/dashboard/public/favicon.svg`
- Modify: `src/dashboard/public/css/layout.css`
- Modify: `src/dashboard/public/js/components/site-switch.js` (a colour dot before each site's name)

**Interfaces:**
- Produces: `ROUTES[i].hue` (a hue name) and `ROUTES[i].group` (`'hunt' | 'reach' | 'tool'`); `NAV_GROUPS = [{ id, label }]` exported from router.js; the shell's `setPage({ title, routeName, showRange, showSite })` unchanged in signature, now filling `.page-header` (icon in the route's hue, `h1.page-header__title`, the crumb) instead of the top bar; `setCrumb(text)` unchanged.

- [ ] **Step 1: Add hues and groups to ROUTES** as spec 6.2 names them (overview violet, applications blue, skipped amber, pipeline green, companies orange, emails rose, links teal, posts cyan, answers lime, runs slate, visibility pink, health indigo; groups hunt/reach/tool in that order).
- [ ] **Step 2: Rebuild `buildSidebar`**: a `ul.nav-list` per group under `div.nav-group__label` (sentence case, hidden when collapsed), each `a.nav-item` with `data-hue`; the brand mark `span.brand-mark` holding `icon('send')`.
- [ ] **Step 3: Move the title**: `buildTopbar` no longer makes the `h1`; the shell makes `header.page-header` (an icon roundel with `data-hue`, `h1.page-header__title`, the crumb) as the first child of `main.content`, above `div.page`; `setPage` sets the icon, hue, and title; `setCrumb` as today.
- [ ] **Step 4: Site switch dots**: each site button gets `span.site-dot.site-dot--<id>` before its name; All gets none.
- [ ] **Step 5: layout.css**: the shell grid stays; `.sidebar`, `.nav-group__label`, `.nav-item[data-hue]` (icon in `--hue-text`, current row `color-mix(--hue 12%)` tint plus bold), `.brand-mark` gradient `linear-gradient(135deg, var(--accent), var(--c-rose))`, `.topbar` as a single row of controls (`flex-wrap: wrap` kept for narrow windows), `.page-header` (padding `var(--space-5) var(--page-pad) 0`, max width `--content-max`, centred like `.page`), `.page-header__icon` roundel 36px, `.page-header__title` at `--fs-xl`.
- [ ] **Step 6: index.html and favicon**: the placeholder shell mirrors the sidebar brand and an empty page header; the favicon is the paper plane on the same gradient (an SVG `linearGradient`).
- [ ] **Step 7: Run the dashboard from the worktree on 3001 and screenshot Overview** in both themes; the title shows whole; the top bar is one line at 1440.
- [ ] **Step 8: Commit** `feat: the page title moves into a page header with the page's icon, the sidebar is three groups with each page's hue, the brand is a paper plane, and the site switch shows each site's colour`.

### Task 3: Base and components: buttons, inputs, chips, cards, tables, states

**Files:**
- Modify: `src/dashboard/public/css/base.css` (type stack, selection colour, links)
- Modify: `src/dashboard/public/css/components.css` (every section)
- Create: `src/dashboard/public/js/components/card.js`
- Modify: `src/dashboard/public/js/components/chip.js` (`matchBar` colours by score)
- Modify: `src/dashboard/public/js/components/empty.js` (`emptyState` takes `hue`)
- Modify: `src/dashboard/public/js/components/toast.js` (icon roundel class per tone)

**Interfaces:**
- Produces: `card(title, { icon, hue, aside, flush, id, body, className })` in `card.js` returning `section.card` with `div.card__header` holding `span.card__icon[data-hue]` (when `icon`), `h2.card__title`, `div.card__aside`; `matchBar(score, title)` adds `data-level="low" | "mid" | "high"` (under 34, under 67, else) to `.match`; `emptyState({ icon, hue, ... })` sets `data-hue` on `.empty__icon`.

- [ ] **Step 1: base.css**: font stack `"Segoe UI Variable Text", "Segoe UI", Inter, system-ui, -apple-system, Roboto, sans-serif`; `h1`–`h4` with `letter-spacing: -0.01em`; `::selection` in the accent fill.
- [ ] **Step 2: components.css, controls**: `.btn` (radius `--radius`, border `--border-strong`, hover `--surface-2`), `.btn--primary` (accent, `--on-accent`, hover `--accent-hover`, light shadow `0 1px 2px color-mix(accent 30%)`), `.input`/`.select` on `--surface` with `--border-strong`, focus ring accent; `.segmented` as pill tabs (background `--surface-2`, chosen button `--surface` with `--shadow-card` in light and `--surface-3` in dark, `aria-pressed="true"` also bold).
- [ ] **Step 3: components.css, chips and marks**: `.chip` borders at 25% of the tone, `.score-chip` bold, `.site-chip--*` as today, `.badge` neutral, `.badge--warn` amber, `.monogram` tinted by the accent fill at 10%.
- [ ] **Step 4: components.css, cards and KPIs**: `.card` radius 10, `--shadow-card`; `.card__icon` roundel 28px (`color-mix(--hue 14%)`, icon in `--hue-text`); `.kpi` with `.kpi__icon` roundel 32px at the top right, `.kpi__value` 32px/700, `.kpi__delta` as a chip (`ok-fill`/`danger-fill`/neutral), the glow `radial-gradient(120px 80px at 0 0, color-mix(in srgb, var(--hue) 14%, transparent), transparent)` behind the content, `.kpi--link:hover` lifts the border to `--hue`; `.spark__line`/`.spark__dot` take `--hue-text` when inside `[data-hue]`.
- [ ] **Step 5: components.css, table**: `thead th` on `--surface-2`, 12px/600, `--text-2`; `tbody tr[data-key]:hover` `color-mix(accent 5%)`; `tr[aria-current="true"]` `color-mix(accent 10%)` plus `box-shadow: inset 3px 0 var(--accent)`; `.match[data-level]` fill in danger/warn/ok; `.stage-select` as today in tone.
- [ ] **Step 6: components.css, states**: `.empty__icon[data-hue]` roundel 48px; `.toast__icon` roundel 24px by tone; `.activity__icon`, `.timeline__icon`, `.attention__heading .icon` roundels by tone/hue; `.table-footer`, `.popover`, `.panel` with the new radii and shadows.
- [ ] **Step 7: card.js, chip.js, empty.js, toast.js** as the Interfaces block says.
- [ ] **Step 8: Typecheck and screenshot Applications** in both themes: the table header, a hovered row, the stage select, a match bar at 17 and 33 and 75 (any three rows).
- [ ] **Step 9: Commit** `feat: the controls, chips, cards, tables, and states take the new tokens, a shared card builder with an icon in its hue, and the match bar is coloured by its score`.

### Task 4: Overview: hued KPI tiles, card icons, quota meters, coloured funnel

**Files:**
- Modify: `src/dashboard/public/js/components/kpi.js` (`kpiCard` takes `icon` and `hue`)
- Modify: `src/dashboard/public/js/pages/overview.js`
- Modify: `src/dashboard/public/js/charts/funnel.js` (a step may carry `color`)
- Modify: `src/dashboard/public/js/charts/area.js` (bars take `barsColor`, default `var(--c-blue)`)
- Modify: `src/dashboard/public/css/charts.css`, `src/dashboard/public/css/components.css` (`.quota`)

**Interfaces:**
- Consumes: `card()` from Task 3, hues from Task 1.
- Produces: `kpiCard({ label, value, icon, hue, delta, caption, spark, sparkLabel, help, href, onClick, title })`; `funnel.update({ steps: [{ label, count, rate, color }], summary })`; `area.update({ ..., barsColor })`; `.quota` (`ul.quota > li.quota__item[data-site] > span.quota__name, span.quota__track > span.quota__fill, span.quota__figure`).

- [ ] **Step 1: kpi.js**: add `icon` and `hue`; render `span.kpi__icon` with the icon; set `data-hue`; `kpiSkeleton` keeps the same size.
- [ ] **Step 2: overview.js**: the six tiles with the hues and icons of spec 6.2 (`applications`, `users`→use `trending`, `reply`→use `target`, `check`→`star`, `bell`, `calendar`); the four cards through `card()` with icons (`trending` violet, `funnel` cyan, `pie` green, `clock` blue) and Needs attention (`bell` amber); `todayLine` becomes `quotaStrip(today)` with one meter per site (fill `var(--site-<id>)`, width `made/cap`, figure `made of cap`, the same tooltip sentence); attention group headings get `data-hue` by kind (unknown_outcome amber, question violet, follow_up rose, provider_cooling orange, sync_overdue blue, profile_refresh pink); activity icons by kind (application green, site_status blue, run violet).
- [ ] **Step 3: funnel.js and area.js**: a step's `color` sets the bar's `style.fill`; overview passes `color: var(--stage-<stage>)`; area bars take `barsColor` and the legend swatches match.
- [ ] **Step 4: charts.css**: `.chart__bar--info` fill from `currentColor`-free variable `var(--chart-bars, var(--c-blue))`; `.funnel__track` on `--surface-2`; `.donut__track` likewise.
- [ ] **Step 5: Typecheck and screenshot Overview** in both themes at 1440 and at 1000.
- [ ] **Step 6: Commit** `feat: the Overview's tiles each have a hue and an icon, today's quota is a meter per site, the funnel's steps take their stage colours, and the cards have icons`.

### Task 5: The other pages: Pipeline, Health, Visibility, Skipped, Posts, Emails, Answers, Runs, Companies, Links

**Files:**
- Modify: `src/dashboard/public/css/pages.css`
- Modify: `src/dashboard/public/js/pages/health.js`, `visibility.js` (use `card()` with icons and hues; KPI hues), `pipeline.js` (column header count badge in the stage tone), `answers.js`, `skipped.js`, `posts.js`, `runs.js`, `companies.js`, `contacts-page.js`, `email-outreach.js` (icons in headings where there is a heading; nothing else)

**Interfaces:**
- Consumes: `card()`, `kpiCard` with `hue`, hues.

- [ ] **Step 1: health.js**: Providers (`bolt`, amber), AI match (`sparkles`, violet), LinkedIn posts (`posts`, cyan), Sites (`briefcase`, teal), Profile refresh (`sync`, cyan), Last sync (`sync`, green), About (`info`, slate), Data files (`folder`, orange), Settings (`sliders`, slate); the provider status dot keeps its colours.
- [ ] **Step 2: visibility.js**: the KPIs with hues (pink, violet, blue, green) and icons (`visibility`, `calendar`, `target`, `pie`); the cards with icons and hues; the header card's Sync button as today.
- [ ] **Step 3: pages.css**: `.kanban__column` header count in the stage tone (`.kanban__header .badge` coloured from `--stage-*` by `[data-stage]`), column background `--surface-2`, card `--surface`; `.outreach__mark` roundels; `.section__title` as a small sentence-case heading (no uppercase, no tracking) at 12px/600 `--text-2`; `.page-note` as a subtitle (`--text-2`, max-width 80ch); `.rule__code` on `--surface-2`; `.shortcuts__heading` likewise sentence case.
- [ ] **Step 4: email-outreach.js**: the panel's title gets a mail icon in rose through `card()`'s header markup (keep the `outreach__card` class for the form's styles).
- [ ] **Step 5: Typecheck and screenshot** Pipeline, Health, Visibility, Skipped, Emails, Posts, Answers, Runs, Companies, Links in both themes (one screenshot each per theme).
- [ ] **Step 6: Commit** `feat: every page's cards and headings carry an icon in its hue, the board's counts take their stage colours, and the small headings are sentence case`.

### Task 6: README, review, merge

**Files:**
- Modify: `README.md` (Dashboard > Around the pages: the sidebar's groups, the page header, the quota meters, the match bar's colours, the accent)
- Modify: `docs/superpowers/specs/2026-11-29-dashboard-ui-refresh-design.md` (a section 9: how the build differs from the design, if it does)

- [ ] **Step 1: README**: the sidebar bullet lists the three groups in order; a bullet says the page's title and icon sit above its content; the Overview section says today's quota is a meter per site; the Applications section says the Match bar's colour; the site switch bullet keeps the site colours and adds the dots.
- [ ] **Step 2: Whole-branch review** by a fresh reviewer on the most capable model, briefed with the spec and the plan; fix what it finds.
- [ ] **Step 3: Final screenshots** of Overview, Applications, Pipeline in both themes into `.playwright-mcp/after-*.png`; `npm run typecheck`; `node scripts/check-contrast.mjs`.
- [ ] **Step 4: Merge** `feat/ui-refresh` into main with a merge commit in the project's style; push; remove the worktree.
