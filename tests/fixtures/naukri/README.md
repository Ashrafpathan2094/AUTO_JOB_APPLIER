# Naukri fixtures

Not yet captured. Run `npm run spike:naukri` and follow the fixture table.
Each HTML file is the outerHTML of one element; `search-api-*.json` is the body of the search XHR.
When Naukri changes its markup, re-run the spike, replace these files, and update
`src/portals/naukri/selectors.ts`. The fixture tests will tell you what broke.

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
