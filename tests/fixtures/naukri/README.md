# Naukri fixtures

Not yet captured. Run `npm run spike:naukri` and follow the fixture table.
Each HTML file is the outerHTML of one element; `search-api-*.json` is the body of the search XHR.
When Naukri changes its markup, re-run the spike, replace these files, and update
`src/portals/naukri/selectors.ts`. The fixture tests will tell you what broke.

## Capture workflow

1. Run `npm run spike:naukri` and browse in the window. Save each element with `save <name> [css selector]`, using the file name from the table without `.html`. Names may contain only letters, digits, `-` and `_`. `search-api-1.json` is saved automatically when the search XHR fires.
2. The spike writes every capture to `data/fixtures-raw/`. That folder is gitignored, so raw captures are not committed. If you set `DATA_DIR` to another folder, that folder must also be gitignored or sit outside the repo. Before each write, the spike masks email addresses and Indian mobile numbers written as 10 unbroken digits with an optional `+91` prefix. For HTML it also removes `<script>` blocks and hidden `<input>` tags. It does not remove names, phone numbers with spaces or dashes inside them, or any other personal detail.
3. Open each file in `data/fixtures-raw/` and check that no name, email address, phone number, or other personal detail remains. Edit out anything left over.
4. Move each checked file into `tests/fixtures/naukri/` under the name in the table.
5. Run `git status` and confirm that nothing under `data/` is listed before you commit.

| File | What it is |
| --- | --- |
| home-logged-in.html | Top navigation while logged in |
| home-logged-out.html | Top navigation while logged out |
| search-results.html | A results page |
| search-api-1.json | The search XHR body for that page |
| job-can-apply.html | Job page with a plain Apply button |
| job-external.html | Job page that applies on the company site |
| job-already-applied.html | Job page already applied to |
| drawer-single.html | Questionnaire drawer at a radio question |
| drawer-multi.html | Questionnaire drawer at a checkbox question |
| drawer-text.html | Questionnaire drawer at a free-text question |
| drawer-select.html | Questionnaire drawer at a dropdown question (optional) |
| drawer-date.html | Questionnaire drawer at a date question (optional) |
| apply-success.html | Page state after a successful application |
