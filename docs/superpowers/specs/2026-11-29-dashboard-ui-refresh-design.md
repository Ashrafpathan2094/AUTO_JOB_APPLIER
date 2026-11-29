# Dashboard look and feel refresh: design

Asked by the owner on 2026-11-29. The owner said to start and not stop, and to use the builder's own judgement on the experience ("you can change anything in the UX part if you think you can make it better"), so every call below is the builder's, made as the owner would have made it from what they said. Section 8 lists what the owner may want to change after seeing it.

## 1. What the owner asked for, in their words

The dashboard and its tables are "very basic and bland looking". Add different colours for labels, headers, and tiles, with proper icons and colours. "I don't like this blue." It should feel alive, modern, and clean. Look into the features and how they work, and make the dashboard easier to use. Build for both light and dark.

## 2. Why, and what success looks like

The owner opens the dashboard every day, during and after runs, to see how the hunt is going and what needs them. Today every page is the same grey boxes with one periwinkle blue for everything that has a colour: the brand mark, the links, the charts, the active menu item, the funnel, the match bars. Nothing tells the pages, the figures, or the cards apart at a glance. Success: the owner lands on Overview and reads it without reading, each figure and page having a colour and an icon of its own, in a palette that holds together in light and dark, with no feature lost and a few things easier than before.

## 3. What exists today, and what this change touches

- The dashboard is plain JS under `src/dashboard/public`: one shell (`js/components/shell.js`: sidebar, top bar, content), hash routes (`js/router.js`), pages under `js/pages`, shared parts under `js/components` and `js/charts`, inline SVG icons from `js/icons.js` drawn through `dom.js`.
- Colour and size come from `css/tokens.css` (dark is the default, light is `data-theme="light"`), with `base.css`, `layout.css`, `components.css` (2,200 lines), `charts.css`, and `pages.css` over it. One accent (`--accent: #7c8cff`) carries every interactive and every chart colour. Four status colours (ok, warn, danger, info), one colour per job site (Naukri teal, Indeed orange, Wellfound raspberry, LinkedIn blue), and the stage colours stay as they are: the README and the owner know them.
- The top bar holds the page title, which the controls beside it cut to "Overvi..." at 1440 px; the controls themselves wrap to two lines.
- Each page starts with a paragraph of explanation (`.page-note`) above its toolbar.
- The static files are served with `cache-control: no-store`, so a change shows on the next load.

This change touches the six CSS files, `icons.js`, the shell, the KPI card, the chart drawing where a colour is chosen, the pages that build cards (Overview, Health, Visibility), the Overview's today line, the sidebar's route table, the favicon, the README's Dashboard section, and nothing on the server.

## 4. Goals, non-goals, anti-goals

Goals: a palette where colour means something (a page, a figure, a status, a site, a stage), with an icon beside every heading that has a meaning; one accent that is not blue, used only for what is interactive; both themes measured for contrast; the same features in the same places, with the page title never cut off and the sidebar easier to scan.

Non-goals: new pages, new data, new settings; a build step or a bundler; a web font loaded from the internet (the dashboard talks to nothing but its own server); changing the site colours or the stage colours; touching the server.

Anti-goals (a failure even if it works): text that fails 4.5:1 on its background in either theme; colour as the only way to tell two things apart; motion that runs by itself; a feature the README describes that is no longer where it says.

## 5. Approaches considered

- **A. Re-skin in place: new tokens, a `data-hue` mechanism, icons on headings, the title moved into the page.** Keeps every page's code and behaviour; the look changes through the tokens and a few shared parts. Chosen.
- **B. Rebuild the pages on a component library (a CSS framework, or a UI kit).** A dependency and a build step for a local tool, and every page rewritten for a look that would be the kit's, not this dashboard's. Dropped.
- **C. Only change the accent colour.** Answers "I don't like this blue" and nothing else the owner asked. Dropped.

## 6. Design

### 6.1 Palette

The accent is an orchid purple, the one hue none of the sites and none of the statuses use (teal, orange, raspberry, blue; green, amber, red, blue): `#7c3aed` on light, `#c4a2ff` on dark, with its own `-text`, `-fill`, and `-line` as today. It is for what is interactive: primary buttons, links, focus, selection, the active filter. It is no longer the colour of every chart.

Eleven named hues join the tokens, each as a base for fills, bars, and icons and a `-text` that holds 4.5:1 on the surfaces: violet, indigo, blue, cyan, teal, green, lime, amber, orange, rose, pink, and a slate neutral. A `data-hue="<name>"` attribute on any element sets `--hue` and `--hue-text` for it, and the shared parts (the KPI tile, the menu item, the card icon, the empty state's icon, the attention group) style themselves from those two variables. Light and dark each give the hues their own values, and every `-text` value is measured against the surface, the second surface, and its own 14% fill over the surface.

Neutrals: a cooler, slightly lighter light theme (`#f4f5f9` page, white surfaces) and a neutral dark one (`#0c0f16` page, `#141821` surfaces), with a third surface for hover and a stronger border for controls. Radii go up (6 and 10 px, pills as they are); the light theme's cards get a soft two-layer shadow; the dark theme keeps its borders.

### 6.2 Where colour and icons go

- **Sidebar**: three groups with a small sentence-case label each: Hunt (Overview, Applications, Skipped, Pipeline, Companies), Reach out (Emails, Links, Posts), The tool (Answers, Runs, Visibility, Health). Every item's icon is in its page's hue; the current page's row is tinted in that hue. The brand mark is a paper plane on a purple-to-rose gradient, the one gradient in the dashboard, and the favicon is the same.
- **Top bar**: the global controls only: search, site switch (each site with its colour dot before its name), date range, sync, run indicators, theme. The page title and its crumb move into a page header at the top of the content, with the page's icon in its hue.
- **KPI tiles**: each tile has a hue, an icon in a tinted roundel, a larger figure, the delta as a small chip, the sparkline in the tile's hue, and a soft glow of its hue in one corner. Overview: Applications violet, Recruiter actions blue, Response rate cyan, Shortlisted green, Needs attention amber, Follow-ups rose. Visibility: pink, violet, blue, green.
- **Cards**: a heading has an icon in a tinted roundel when it has a hue. One shared `card()` builder replaces the three copies in Overview, Health, and Visibility.
- **Today's quota**: the Overview's "Naukri 0 of 50, Indeed 0 of 25, Wellfound 0 of 20 today" line becomes one meter per site, in the site's colour, with the same figures and the same tooltip.
- **Charts**: the area in the accent, the recruiter-action bars in blue; each funnel step in its stage colour; the match bar coloured by its score (under 34 danger, under 67 warn, else ok), so a low match reads as low.
- **Tables**: a tinted header row, hover in a faint accent tint, the open row marked with an accent bar at its left as well as its tint. The segmented controls (site, range, Pending/Applied, the reason buttons) become pill tabs with the chosen one raised.
- **States**: empty states, toasts, the timeline, and the activity list use tinted roundels in the hue of their meaning.

### 6.3 What is easier

- The title is never cut off, and the controls stay on one line at 1440 px.
- The sidebar reads as three groups of a few, not twelve of a kind.
- Today's quota reads as meters.
- A match score's colour says whether it is low.
- The current page, the current filter, and the open row are told by colour and by shape (tint plus icon, tint plus count, tint plus bar), never by colour alone.

### 6.4 What does not change

Every route, address, filter, shortcut, and saved choice; the site and stage colours; the words on the pages; the server and its API; the data.

## 7. Constraints

No network fetch from the pages; no dependency; no build step; `prefers-reduced-motion` honoured; keyboard focus visible everywhere; every text colour at 4.5:1 or more on each surface it sits on, in both themes, measured.

## 8. For the owner to look at

- The accent (orchid purple). Any hue that is not a site's or a status's can take its place in `tokens.css` alone.
- The sidebar's three groups and the order inside them.
- The quota meters in place of the sentence.

## 9. How the build differs from the design

- A company's monogram in a table takes a hue of its own from its name (one of eight, none near a site's colour), the same on every page, so the rows of one company stand out. The design left monograms grey.
- The Applied stage chip and select are in the accent, as Applied already was on the stage donut and the board.
- The Health page's provider counts are green (successes), amber (rate limits), and red (failures) when above zero.
- An empty state takes the hue of its icon's page when it names none, so no page had to name one.
- Segmented controls sit on a track colour of their own: the second surface was almost the page colour in the light theme.
- The caption grey (--text-3) is held to 4.5:1 like every other text colour, since it carries counts and times; the contrast check measures it on the track too.
- The attention card on the Overview is flush, so its groups line up with its header instead of sitting in a second padding.
