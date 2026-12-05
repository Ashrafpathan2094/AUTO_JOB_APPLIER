# LinkedIn comments, random pauses everywhere, and an AI usage audit: design

Date: 2026-12-05. Requested by the owner in one message, the how handed over ("do not stop until all of this is done"; questions batched for the end, the owner's standing rule). Three parts, one branch (`feat/comments-delays-audit`), because the second part touches the files of the first and the owner asked for all three at once.

## 1. Intent

1. **Comments on LinkedIn posts.** `npm run posts` already reads whether a post asks people to apply by commenting (`applyHow: comment`). The owner wants the run to know what the post asks them to write ("Interested", or anything like it) and, when the post asks for it and the opening fits, to write that comment on the post itself.
2. **Random pauses wherever the tool acts.** Indeed and Wellfound pause 3 to 8 seconds before each press, and every site pauses between jobs; Naukri's presses, every site's page-to-page loads, scrolls, option picks, and typing happen at machine speed. The owner wants a random pause, up to 10 seconds, before every such move, everywhere, from now on (a standing rule, saved in the project memory).
3. **An audit of AI usage on the dashboard.** The providers answer with token counts that the tool reads for one log line and then drops. The owner wants to see how many tokens were used, when, and where (which command, which run, which purpose: a screening answer, a note, an email, a job match, a post), on an Audit page, with a summary on Health.

## 2. Goals, non-goals, anti-goals

Goals: a comment made only on a post that asks for one and whose opening fits, exactly the words the post asks for, never twice on one post or one text, within a run cap and a day cap, with the same pauses a person would take; a record of every comment and its outcome, shown on the Posts page and Health; a random pause before every press, fill, scroll, and page-to-page load on every site; a record of every AI call with its tokens, and a page that sums them by day, provider, purpose, and command, with every call listed and exportable.

Non-goals: writing a comment of the tool's own (a sentence about the owner); liking, following, connecting, or messaging; replying to comments; reading a post's comments; commenting from the dashboard; a token cost in money (the providers are free tiers); changing what the AI is asked.

Anti-goals: a comment on a post that does not ask for one, or whose opening does not fit; a comment that is not the words the post asks for; a comment posted twice; any press on LinkedIn beyond the three the comment needs (Comment, the editor, the submit button); a run that waits on the owner in the terminal; an address, a name, or a post's text in an AI request or a log line (the comment word itself, "Interested", is not any of those).

## 3. Constraints

- The owner's rules as before: no test files; verification by typecheck, scratch checks, capped dry runs, and headless walks; README and `.env.example` updated in the same branch; no AI attribution; CRLF working copies; worktree with a junctioned `node_modules` and no `.env`.
- LinkedIn publishes no comment limit. The vendor guides found on 2026-12-05 give unverified figures from 20 to 100 a day and agree that bursts and machine pacing, not the count, draw a restriction. Defaults are set low (5 a run, 10 a day) and the README says the figures are unverified.
- LinkedIn's search page (its December 2026 build) re-renders its list, so an element handle to a post goes stale between steps: every step finds the post again by its text.
- The logged-in marker (`a[href*="/messaging/"]`) is gone from this build's top bar; without a fix, `npm run posts` reads every page as logged out. Fixed on this branch: the marker is the notifications, network, or messaging link.

## 4. Facts learned on 2026-12-05 (read-only study over the owner's login, nothing posted)

- A post on the search page is `[role="listitem"]` holding one `[data-testid="expandable-text-box"]`, as before. Its action bar holds `button[aria-label="Follow <name>"]`, a control menu, a reaction button, `button[aria-label="Comment"]` (its text is the comment count), and `button[aria-label="Repost"]`.
- Pressing Comment opens, inside the same list item, `div[role="textbox"][contenteditable="true"]` with `aria-label="Text editor for creating comment"` and the placeholder "Add a comment...", plus the post's existing comments (with Reply buttons). The address stays `/search/results/content/`.
- The submit button appears only once the editor holds text: a `button` with no `aria-label` whose text is exactly "Comment", beside "Show Emoji Picker", "Open GIF picker", and "Share photo". The post's own Comment button has `aria-label="Comment"` and a number as its text, so the two are told apart by the aria-label.
- Ctrl+A then Backspace in the editor empties it.
- A locator that re-finds the item by a plain run of its text (letters, digits, and spaces, 25 characters or more) survives the re-renders; an element handle does not.

## 5. Approaches

**Comments.** (a) Comment in the read loop, as each post is read and scanned: tightly couples reading to the AI's answer and changes the reader's shape. (b) Comment after the scan of each post, on the page the search left open, finding the post again by its text, and falling back to the post's own find address (a LinkedIn search for its first eight words) when it has scrolled out: keeps the reader read-only, costs one navigation at most per comment, and lets a post read in a dry run be commented on by the next live run. (c) A separate `npm run comments` command over the posts store: a second browser session and a second login check for the same work. **Chosen: (b).**

**What to write.** (a) Exactly the words the post asks for (the AI reads them, the code checks the post really mentions commenting and really holds those words): the ask is met, nothing invented, nothing to moderate. (b) An AI-written line about the owner: more to go wrong, looks like spam under a post that asked for one word. **Chosen: (a).** The owner can ask for (b) later.

**Pauses.** (a) One shared helper (`src/runner/delays.ts`) with a site's step pace before a press that submits or navigates (Naukri and LinkedIn gain the `*_STEP_DELAY_*` pair Indeed and Wellfound have) and one short random pause, fixed in code, before a smaller move (a scroll, an option, a field, the next page), plus a random per-character typing speed: few settings, one place to read. (b) A setting for every pause: a dozen new lines nobody would tune. **Chosen: (a).**

**AI usage.** (a) The provider chain appends one line per call to `data/ai-usage.jsonl`, with the purpose each caller names and the command and run the chain was built for; the dashboard sums the file: every caller already goes through the chain, so no call is missed. (b) Each caller logs its own: six places to keep in step. **Chosen: (a).**

## 6. The how

### 6.1 Settings (`.env`)

| Line | Default | Meaning |
| --- | --- | --- |
| `NAUKRI_STEP_DELAY_MIN_MS`, `NAUKRI_STEP_DELAY_MAX_MS` | 3000, 8000 | The random pause before each press on Naukri: Apply, the questionnaire's Save or Send, "Apply on company site", and the refresh's Save. |
| `LINKEDIN_STEP_DELAY_MIN_MS`, `LINKEDIN_STEP_DELAY_MAX_MS` | 3000, 10000 | The random pause before each press a comment needs: Comment, the editor, the submit button. |
| `LINKEDIN_POST_COMMENTS` | false | `true`: a live run comments on a post that asks for a comment and whose opening fits. |
| `LINKEDIN_COMMENT_MAX_PER_RUN` | 5 | Comments one run makes at most. |
| `LINKEDIN_COMMENT_MAX_PER_DAY` | 10 | Comments a day at most, India time, counted from `data/linkedin-comments.jsonl`. |

Each pair needs the first no larger than the second, as the other pairs do. The owner's own `.env` gets `LINKEDIN_POST_COMMENTS=true` (they asked for the comments), the rest at the defaults.

### 6.2 Pauses

`src/runner/delays.ts` gains `Pace { minMs, maxMs }`, `SMALL_PAUSE` (800 to 3000 ms), `TYPING_PACE` (35 to 95 ms a character, chosen once per field), `pause(pace)`, `typingDelayMs()`, and `stepPace(settings)`. Every site's step pace goes before a press that submits or navigates; a small pause goes before a scroll, an option pick, a field fill, a popup close, a sort pick, a "Show more", and each page load after a search's first; typing uses the typing pace. The sync's fixed gap between Naukri's own API calls gets up to 2 seconds of random jitter. The list of places is the plan's Tasks 2 and 3 and the README's new paragraph under The browser window.

### 6.3 Comments

- The AI's reply gains `commentText` on an opening whose `applyHow` is `comment`: the exact word or short phrase the post asks people to write. The code keeps it only when the post's text mentions commenting (`comment`, `comments`, `commenting`) and holds those words (letters compared, case and punctuation aside); a missing `commentText` with the post saying "interest" near "comment" reads as `Interested`. Characters no keyboard types become the plain ones (`plainTyped`); at most 60 characters.
- A post asks for a comment when a fitting opening (score, place, no limit, as today) has `applyHow: comment` and a kept `commentText`. The run counts such posts (`commentAsked`) whether or not it comments.
- A live run with `LINKEDIN_POST_COMMENTS=true` comments on such a post right after it is recorded, unless a comment was already made on that post id or that text (`linkedin-comments.jsonl`, results `commented` or `unverified`), the run's cap or the day's cap is reached (each said once per run), or a stop was asked for. Before each comment it waits the posts pause (`LINKEDIN_MIN_DELAY_MS` to `LINKEDIN_MAX_DELAY_MS`); before each of the three presses, the LinkedIn step pace; the words are typed at the typing pace.
- The steps, each finding the post again by its text: on the page the search left open, else at the post's find address (a search for its first eight words); none found is `not_found`. Press Comment; wait up to 10 seconds for the editor inside the item, else `no_box`. Click the editor and type the words. Wait up to 5 seconds for the submit button (a `button` with no aria-label whose text is "Comment"); none means the editor is emptied (Ctrl+A, Backspace) and the result is `no_box`. Press it. Then wait up to 15 seconds for the editor to empty and the item's text to hold the words once more than before: `commented`; the editor empty but no new copy seen: `unverified`; the editor still holding the words: `failed` with the reason. A login page, a check, or a page off the search stops the run as it does during reading; a stop asked for before the submit press empties the editor and records nothing.
- Each outcome but a stop is one line in `data/linkedin-comments.jsonl` (`postId`, `textHash`, `search`, `text`, `result`, `detail`, `runId`, `at`); `commented` and `unverified` count toward the caps and the run's `commented` count. A dry run comments on nothing and logs what a live run would do. The log names the words written and counts posts; never an author or a post's text.
- The run's lines: the started line gains `comments` (whether the run comments); the finished counts gain `commentAsked` and `commented` (absent in older lines reads as 0). The terminal summary gains `N asked for a comment, M commented`.
- The Posts page: a view **Asks for a comment** with its count; each row says what the post asks (`asks`) and where its comment stands; the detail has a **Comment** section (the words asked, the result and when, the reason for a failure, or what a live run would do); the export gains `asks_comment`, `comment_result`, `comment_at`. Health's LinkedIn posts block gains the comment settings, the comments made today against the day's cap, and the last run's two counts.

### 6.4 AI usage

- The client reads every count the providers send: prompt, cached, completion, reasoning, and total tokens.
- Each call through the provider chain appends one line to `data/ai-usage.jsonl`: when, the command (`apply:naukri`, `posts`, `dashboard`, `test-ai`, `test-match`), the run id when there is one, the purpose the caller names (`answer`, `guess`, `note`, `email`, `match`, `company_site_match`, `post`, `test`; `correction: true` on a second ask for a bad reply), a masked reference (`naukri:123456`, `post c1a2b3c4d5e6f7a8`, `address 3`; never an address, a name, or text), the provider and model, whether it answered, the failure kind and HTTP status when it did not, the time taken, the prompt's characters, and the token counts the reply carried. A line that cannot be written warns once and never fails a call.
- `GET /api/audit` sums the file over the date range: totals, today, all time, by day with a split by provider, by provider and model, by purpose, by command and run, and the calls themselves with filters (provider, purpose, command, outcome), paging, and a CSV. The **Audit** page (sidebar, The tool group, after Health) shows the figures, a stacked chart of tokens per day by provider, the three summary tables, and the list of calls. Health gains an **AI usage** card (today, the last 7 days, all time, by provider; a link to Audit) and a Tokens column in the providers table. Lines exist from this version on; the pages say so when the file is empty.

## 7. Calls for the owner to react to

- A comment is the words the post asks for, nothing more.
- The caps: 5 a run, 10 a day. The research found no official limit.
- `LINKEDIN_POST_COMMENTS=true` added to the owner's `.env`.
- The step pace on Naukri is 3 to 8 seconds, as on Indeed and Wellfound; LinkedIn's 3 to 10.
- The Audit page's name.

## 8. As built

Where the build differs from sections 5 and 6, one line each.

**Comments (6.3)**

- One attempt per post, ever. Section 6.3 blocked a second comment only after a `commented` or `unverified` line; the build blocks it after a line of any result for the post id or its text (a repost under another id), so a `not_found`, `no_box`, or `failed` comment is never retried. The caps still count only `commented` and `unverified`.
- A post a cap or a stop held back has no comment line, so the next live run with comments on reads it again (`awaitingComment` in `src/runner/post-run.ts`): no AI request is made, since its stored verdict is reused by its text, and it is commented on then. Section 6.3 said only that such posts "wait". A post read again counts again in that run's read, new, scored, and asking counts and uses a slot of its read room. A post of the same run is not read twice, and nothing is read again unless the run is live, comments are on, and the run has a way to comment.
- The asked words are kept by a whole-word rule (`askedComment` in `src/matching/post-scanner.ts`): they must hold at least two letters or digits, and their words must appear one after another in the post within twelve words before or after the first word that starts with "comment". Section 6.3 only compared letters. A word such as "hiring" placed just before "comment" passes the window, so the window narrows the fooling cases and does not close them.
- The pause before the editor's click is the short pause (0.8 to 3 seconds), not the LinkedIn step pace; the step pace comes before the Comment press and the submit press only. Section 6.3 gave all three presses the step pace. The README and `.env.example` say so.
- Waiting posts (asking for a comment, no comment line) are read again only while this run can still comment: `LINKEDIN_COMMENT_MAX_PER_RUN` above 0 and the day's made count, read once at the start, below `LINKEDIN_COMMENT_MAX_PER_DAY`. Once the day's limit is spent they are passed over as any handled post is. A comment line that cannot be written is a warning, and the run goes on with its counts updated as if it were written.
- With no words from the AI, `Interested` is asked for only when "interested" or "interest" sits within the same twelve words of the first "comment" word, not anywhere in the post.
- `commentOnPost` takes an optional `assertPage` (default `assertSearchPage`), so a check can run it over a local page; the real wiring leaves it unset.
- The copies of the words under the post are counted in a clone of the list item with the editor removed from the clone, not in the item's text minus the editor's text: a post that holds the words itself made the subtraction read a sent comment as unverified. The count has its own 2 second timeout, and a failure to empty the editor is logged as a warning without the words or the post.
- The typed words get a timeout that grows with their length (5 seconds and 100 ms a character), since the per-character delays count against Playwright's timeout. A stop is looked for before the Comment press, before the editor's click, and after the pause before the submit press (which empties the editor).
- The started line's `comments` is `true` only for a live run with the setting on (`settings.comments && !dryRun`), not the setting alone. A dry run logs the `dry run: a live run would comment ...` line only with `LINKEDIN_POST_COMMENTS=true`.
- The logged-in marker also keeps the old messaging link and the `data-view-name` marker as alternatives, so an older build of the page still reads as logged in.

**Pauses (6.2)**

- The typing timeout grows with the text on Indeed (and Wellfound, which fills through the same function) and Naukri's questionnaire (5 seconds and 95 ms a character), for the same reason; Naukri's typed text is made one line first. Wellfound's popup fills use Indeed's `fillField`, so its field pause and typing speed come from there.
- Naukri's company-site press waits its step pace before the two listeners that precede the press, not right before it, so the pause does not use up their 15 second window. The profile refresh keeps its last-moment check of the headline box after the step pace and before the Save press.
- The short pause also comes before each dropdown fill on Naukri's questionnaire (it sits at the start of `fillAnswer`) and before each invited job's page, replacing the fixed gap there. A deep restore of Wellfound's list (up to 100 scrolls) now waits the short pause for each scroll. The sync's jitter is up to 2 seconds on top of the gap, and not before the very first call.

**AI usage (6.4)**

- One line is written for each provider tried, not for each question: a question that falls back to a second provider has two lines, and the Audit page says so. A second ask after a bad reply is marked `correction`.
- `about` and the run id are not masked by the contact filter (it turned `post 0123456789abcdef` and a run id into `[phone]` text); they are built from ids and hashes. `command`, `provider`, `model`, and the failure kind are masked on the server, and the page puts every log text in as text.
- `NoteRequest.job` is widened with an optional portal and id, so a Wellfound note line has `about` = `wellfound:<id>`. An email request names no site or id, so email lines carry no `about`. `test-match` goes through the matcher, so its lines are purpose `match` under the command `test-match`; `test-ai` prints a third count, `completion`.

**Pages**

- The Audit chart draws no calls line: the day's calls are in the heading of its tooltip, and the stacked chart accepts `lineName: null` (no tooltip row, table column, or total for a line). A call whose time does not read as a date is left out of the range, the days, today, and the last 7 days, and counted in a note under the chart (`undated`); it stays in the all-time sums and in the filter lists. A usage line with a count of the wrong type is skipped by the reader.
- The days of the chart run without gaps (the days between the first and last call have zero rows, up to 366 days). A call's tokens are the provider's own total, or the prompt and the reply added, or the prompt alone. The list drops its optional columns (About, Model, Cached, Completion, in that order) when narrow, and the page does not show its skeleton again on a filter change. Audit has no `g` shortcut, and the purpose words exist in both `audit.ts` and `audit.js`.
- On the Posts page the Job? column is 190 pixels wide (it was 132) to hold the asked words and the state chip, and `postRows` and `postDetail` lost the default of their `listing` argument, since `comments` follows it (the only callers are in `routes.ts`).
