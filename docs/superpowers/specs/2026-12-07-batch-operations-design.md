# Batch operations on the dashboard's tables: design

Date: 2026-12-07. Branch: `feat/batch-operations`.

## 1. Intent

The owner: "in the skipped section I need to go select one by one and then mark it as applied; I want to mark batch as
applied, or maybe I want to discard some of the jobs, so I can do batch operations. Research all of the available tables
and features and add a batch kind of feature." And, as a standing rule: every table gets this from now on.

## 2. Goals, non-goals

Goals

- Every table and row list of the dashboard lets several rows be selected and acted on at once.
- A new action, **Discard**, for a skipped job the owner does not want: it leaves the pending list and the tool never
  applies to it. It can be put back.
- One shared selection and one shared bar, so every page behaves the same and a later table gets it for free.

Non-goals: a batch form of a note (it would overwrite each job's own text), of flagging a wrong answer (one question of
one application), of "Send me this one" (a test), or of Send (already a whole-list action behind its own confirm); undo
beyond each action's own opposite; selection on the Overview's short lists, Health, and Visibility (no row actions there).

## 3. Approaches

A. **Selection in the shared table, one bar component, batch routes on the server (chosen).** `DataTable` gains a
   selection; a page says which actions its rows take; the server takes a list in one request and writes it in one go.
B. Fan out one request per row from the browser, as the Skipped page already does for a job of several postings. No server
   work, but hundreds of requests, partial failures row by row, and no single write.
C. A separate "bulk edit" page. Rejected: the owner selects where they read.

## 4. What is decided

### 4.1 Selecting

- A checkbox column, first, on every `DataTable`, and a checkbox on each row of the custom lists (the written emails, the
  written WhatsApp messages, the Pipeline's cards).
- The header's checkbox selects or clears the rows shown on the page. With every row of the page selected and more rows
  matching the filters, the bar offers "Select all N that match": the page then reads the matching rows' ids, as the
  Emails page's "Remove all shown" already reads them, up to 2,000; past that it says so and selects none beyond.
- Shift+click selects the range from the last row clicked. `x` selects the row the keyboard is on. Escape clears.
- A selection is the rows' ids. It is cleared when the page, a filter, the range, the site, or the sort changes, and after
  an action that ran. Paging keeps it.
- A row that an action cannot take (already in the state asked for, or not eligible) is passed over and counted in the
  result's line; it never stops the others.

### 4.2 The bar

Shown at the bottom of the content while at least one row is selected: "N selected", the page's actions, and Clear. An
action that cannot be undone by its own opposite, or that touches more than 50 rows, asks once before it runs, naming the
action and the count. The result is one toast: how many were changed, how many passed over and why.

### 4.3 The actions, page by page

| Page | Batch actions |
| --- | --- |
| Skipped | Mark applied, Undo mark, Discard, Put back, Copy links, Export selected |
| Applications | Set stage, Star, Unstar, Add tag, Remove tag, Set follow-up, Clear follow-up, Copy links, Export selected |
| Pipeline | Set stage, Star, Unstar |
| Emails (list) | Remove, Put back, Delete (added by hand only, with a confirm that counts them), Copy, Export selected |
| Emails (written) | Send it, Don't send, Forget |
| Phones (list) | Remove, Put back, Copy, Export selected |
| Phones (written) | Send it, Don't send, Remove |
| Links, Posts | Copy, Export selected |
| Companies, Runs, Audit | Export selected |

Copy puts the rows' main value (a link, an address, a number), one per line, on the clipboard. Export selected downloads
the selected rows as CSV with the page's own columns, built in the browser from the rows it holds.

### 4.4 Discard

- A new field of an annotation, `discardedAt` (ISO text, or null to put back), set through `discarded: boolean` in a patch,
  as `appliedByHand` sets `appliedByHandAt`.
- A discarded job: is not in the Skipped page's Pending view; is in a new **Discarded** view beside Pending and Applied;
  is never applied to by a run (the runner leaves it out as it leaves out a job marked applied by hand, with the reason
  `discarded` when it meets it); keeps its record, score, and description. Marking it applied by hand clears the discard,
  and discarding clears a by-hand mark: a job is one or the other.
- Discard is offered on the Skipped page (a row's own button too, beside Mark applied), not on Applications: a job the
  tool applied to is withdrawn or rejected through its stage.

### 4.5 The HTTP API (guarded as the other write routes are)

- `POST /api/applications/annotations` (new): `{ ids: string[] (1 to 500), patch: { stage?, starred?, followUpAt?,
  appliedByHand?, discarded?, addTags?: string[], removeTags?: string[] } }`. `patch` takes the fields the one-job route
  takes except `note` and `tags`; `addTags` and `removeTags` change each job's own tag list on the server (never one list
  for all; the result still within 12 tags of 32 characters, a job that would pass 12 is passed over). All lines are
  written in one append. Answers `{ changed: number, passedOver: Array<{ id, why }> }`; an id the dashboard does not know
  is passed over. The body limit of this route is raised to fit 500 ids.
- `POST /api/applications/:id/annotation` (existing) also takes `discarded: boolean`.
- `POST /api/emails/draft` and `POST /api/whatsapp/draft` also take a list: `{ addresses: string[], send }` /
  `{ numbers: string[], send }` (1 to 100 / 200), answering `{ changed, refused: [{ address | number, why }] }`; the
  one-item bodies keep working.
- The list routes that exist (`/api/emails/remove`, `/delete`, `/forget`, `/api/whatsapp/remove`) are used as they are, in
  parts of their own limits.
- The Skipped list's query gains the `discarded` view; rows carry `discardedAt`.

## 5. Verification

No test cases (the owner's rule). `npm run typecheck`, the contrast script, scratch checks of the server's batch routes
with curl over made-up data, and the pages looked at in a browser over made-up data.
