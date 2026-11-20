export const NAUKRI_URLS = {
  /** The origin of Naukri's pages. A search reply counts only when it comes from here and its path starts with `searchApiPath`. */
  origin: 'https://www.naukri.com',
  home: 'https://www.naukri.com/',
  /** A cheap public results page; its search API reply reports whether the browser is logged in (confirmed 2026-10-26). */
  sessionProbe: 'https://www.naukri.com/software-jobs?k=software',
  /** Loads directly, with the login form (confirmed 2026-10-26). */
  login: 'https://www.naukri.com/nlogin/login',
  /** Compared in lower case: Naukri's own login redirect goes to login.naukri.com/nLogin/Login.php, capitals and all (confirmed 2026-10-26). */
  loginPath: '/nlogin/',
  /**
   * Path of the XHR Naukri's results page calls (confirmed 2026-10-26). A reply is taken for the search API's only when it
   * comes from `origin` and its path starts with this. The reply is JSON with noOfJobs, jobDetails (20 to a page) and
   * isLoggedIn (a boolean). Each job has title, jobId (a string), companyName, jdURL (relative), placeholders (a list of
   * { type, label }) and createdDate (epoch milliseconds).
   */
  searchApiPath: '/jobapi/v3/search',
  /** Substring that every Naukri job API request URL contains. The spike filters on it. */
  apiPathPrefix: '/jobapi/',
  /**
   * Path of the reply a job page loads for its own details, followed by the job id (confirmed 2026-10-30). Its JSON holds
   * jobDetails with keySkills ({ preferred, other }, each a list of { label }), salaryDetail.label, experienceText, vacancy,
   * applyCount, viewCount, employmentType, wfhLabel, jobRole, industry, functionalArea and description (HTML).
   */
  jobApiPath: '/jobapi/v4/job/',
  /**
   * Path of the page the browser lands on once an application is in, with or without a questionnaire; it reads
   * 'Applied to "<title>"' (confirmed on ten live applications, 2026-10-30).
   */
  applyConfirmationPath: '/myapply/saveApply',
  /**
   * The page that lists the account's applications. The sync opens it so that its calls to NAUKRI_API run from Naukri's own
   * origin, with the browser's session.
   */
  historyPage: 'https://www.naukri.com/myapply/historypage',
  /** The profile page, where the profile refresh edits the resume headline (seen 2026-11-15). */
  profilePage: 'https://www.naukri.com/mnjuser/profile',
  /** The recommended-jobs page; its own call to `recommendedApiPath` lists the jobs (seen 2026-11-15). */
  recommendedPage: 'https://www.naukri.com/mnjuser/recommendedjobs',
  /** The inbox, whose NVites (recruiter invites) come from a call to a path containing `inboxApiMarker` (seen 2026-11-15). */
  inboxPage: 'https://www.naukri.com/mnjuser/inbox',
  /**
   * The reply the profile page's own scripts fetch about the account (seen 2026-11-15, under v0 and v1): `dashBoard.mod_dt`
   * is the profile's last change, India time as `YYYY-MM-DD HH:MM:SS.0`; `totalSearchAppearancesCount` and
   * `profileViewCount` are the counters the page shows.
   */
  dashboardApiPathSuffix: '/users/self/dashboard',
  /** `POST /jobapi/v2/search/recom-jobs`: `jobDetails[]` with the search reply's job fields (seen 2026-11-15). */
  recommendedApiPath: '/jobapi/v2/search/recom-jobs',
  /**
   * The inbox's list call, `POST .../template/ni-inboxusermails-svc-tmpl_v0`: `successResponse.inbox[]`, each a recruiter
   * mail whose `jobDetails.applyUrlData.jobId` names its job, with `isApplied` on the mail itself (seen 2026-11-15).
   */
  inboxApiMarker: 'ni-inboxusermails-svc-tmpl',
} as const;

/** What the profile refresh uses of the resume-headline section, in one layout of the profile page. */
export interface HeadlineSelectors {
  /** Something on the page that only this layout has: which one is there tells the layout Naukri served. */
  marker: string;
  /** The headline section itself, brought into view once the layout is known. */
  section: string;
  /** The headline as the page shows it, outside the box: what the box must hold when it opens. */
  shown: string;
  /** The control that opens the box. */
  edit: string;
  /** The text box holding the headline once it is open; it takes at most 250 characters. */
  box: string;
  /** Matches while the box is open, and no longer once it has closed. */
  open: string;
  save: string;
  /** Save once it can be pressed. */
  saveReady: string;
  /** The control that closes the box without saving; where there is none, Escape pressed in the box closes it. */
  close?: string;
}

/**
 * Naukri serves two layouts of the profile page, seemingly at random from one load to the next (seen 2026-11-20). The refresh
 * knew only the old one, so every load of the new one failed: that is why about half the refreshes failed from 2026-11-19. The
 * refresh now tells them apart by each layout's marker and uses that layout's selectors; the steps are the same.
 */
export const PROFILE_LAYOUTS: Readonly<Record<'old' | 'new', HeadlineSelectors>> = {
  /**
   * The layout the refresh was built on (seen 2026-11-15): the edit control opens a drawer whose Save is its submit button, and
   * whose Close leaves without saving.
   */
  old: {
    marker: '#lazyResumeHead',
    section: '#lazyResumeHead',
    shown: '#lazyResumeHead .widgetCont .prefill',
    edit: '#lazyResumeHead span.edit[aria-label="Edit resume headline"], span.edit[aria-label="Edit resume headline"]',
    box: '.resumeHeadlineEdit textarea#resumeHeadlineTxt, textarea#resumeHeadlineTxt',
    open: '.resumeHeadlineEdit textarea',
    save: '.resumeHeadlineEdit button[type="submit"]',
    saveReady: '.resumeHeadlineEdit button[type="submit"]',
    close: '.resumeHeadlineEdit .crossLayer [aria-label="Close"]',
  },
  /**
   * The redesigned layout (seen 2026-11-20, a study that saved nothing). Its class names end in build hashes, so only their
   * stable parts are matched. The edit control's label has a capital R. It opens a dialog holding a form that reuses the
   * section's id, so `#resumeHeadline` is always qualified by its tag. Save starts with `aria-disabled="true"`, turns on once
   * the text changes, and is busy while it saves. Escape closes the box. The form's "Improve with AI" control is never pressed.
   * Its marker is its edit control, whose capital-R label the old layout's lacks: a bare `div#resumeHeadline` could be on the
   * old page too, which was never checked for one.
   */
  new: {
    marker: 'div#resumeHeadline [role="button"][aria-label="Edit Resume headline"]',
    section: 'div#resumeHeadline',
    shown: 'div#resumeHeadline [class*="widgetCont"] [class*="prefill"]',
    edit: 'div#resumeHeadline [role="button"][aria-label="Edit Resume headline"]',
    box: 'form#resumeHeadline textarea#FIELD_GPT_TEXTAREA_EDIT',
    open: 'form#resumeHeadline textarea#FIELD_GPT_TEXTAREA_EDIT',
    save: 'form#resumeHeadline button[aria-label="Save"]',
    saveReady: 'form#resumeHeadline button[aria-label="Save"]:not([aria-disabled="true"]):not([aria-busy="true"])',
  },
};

/**
 * The two layouts, in the order the refresh looks for their markers at each look: the new page was seen without the old one's
 * section, while the old page was never checked for anything of the new one's.
 */
export const PROFILE_LAYOUT_ORDER = ['old', 'new'] as const;

/**
 * Paths of the account API the sync calls, on `NAUKRI_URLS.origin`; every reply is JSON (confirmed 2026-10-30).
 */
export const NAUKRI_API = {
  /**
   * The applications and their statuses; query pageSize, days, filterInfo and pageNumber. The reply holds
   * matchingRowsCount, recruiterActivityOnApplication and applyDetails, a list with jobId, jobTitle, company, location,
   * isOpen, jobActivity, logoPath, arsScore and status (a list of { statusId, statusValue, dateTime }).
   */
  history: '/cloudgateway-apply/whtma-services/v0/applyapi/v5/history',
  /**
   * Adds totalApplicants and matchingResults to one application; query jobId and applyType=normal. matchingResults holds
   * applyMatchScore and, for each of Industry, Experience, functionalArea, keySkills, earlyApplicant, and Location, an
   * object with its own userMatching boolean (confirmed 2026-10-30).
   */
  historyDescription: '/cloudgateway-apply/whtma-services/v0/applyapi/v3/history-description',
  /**
   * How often the profile came up in recruiters' searches, and for which keywords; query days (7 or 90) and
   * totalAppearances=1 (confirmed 2026-10-30). The reply holds searchAppearanceTimeline, dayWiseSearchAppearance (the
   * window's own total), searchKeyWords, percentageChange (one figure whatever `days` says: 172 for 7, 30 and 90 days alike on
   * 2026-10-31, with or without totalAppearances; kept as changePercent for the record and never shown as a comparison of
   * periods), and totalSearchAppearances and recruiterActions, which are 90-day figures whatever `days` says and come back 0
   * unless totalAppearances=1 is passed.
   */
  searchImpressions: '/cloudgateway-apply/profile-performance/v0/jobseeker/self/search-impressions',
  /** How the applications of the last `days` days match their jobs; query days. */
  applyMatchScore: '/cloudgateway-apply/whtma-services/v0/users/self/apply-match-score',
} as const;

/** Headers the account API wants besides the browser's cookies (confirmed 2026-10-30). */
export const NAUKRI_API_HEADERS = {
  appid: '107',
  systemid: '107',
  accept: 'application/json',
  'x-requested-with': 'XMLHttpRequest',
} as const;

/**
 * Every CSS selector the Naukri portal uses. Comma-separated alternatives are tried together by Playwright.
 *
 * A live check of the public pages on 2026-10-26 (logged out, no account) confirmed what is marked "confirmed" below.
 * Everything else is still a hypothesis. The logged-in header, the questionnaire drawer, and the external-apply,
 * already-applied and success markers cannot be checked without an account: capture them with scripts/naukri-spike.ts
 * while logged in, then replace the hypotheses here.
 */
export const SELECTORS = {
  // Header. The session check reads the search reply's isLoggedIn flag first and uses these only when that gives no answer.
  /** Hypothesis: whether it shows when logged in has not been checked. It is absent when logged out (confirmed 2026-10-26). */
  loggedInMarker: '[class*="nI-gNb-drawer__icon"], [class*="nI-gNb-drawer__bars"]',
  /**
   * The header login link is a.nI-gNb-lg-rg__login, with the address login.naukri.com/nLogin/Login.php (confirmed
   * 2026-10-26). The address has capital letters, so its match ignores case. #login_Layer is a hypothesis.
   */
  loggedOutMarker: 'a.nI-gNb-lg-rg__login, a[href*="nlogin/login" i], #login_Layer',
  /**
   * Captcha challenges. Google's invisible reCAPTCHA badge is not one: its anchor frame is skipped, and so are the badge
   * and its logo, which both carry "captcha" in their class names. Hidden token inputs are skipped by the id alternative.
   * A hidden element with a captcha class exists on live results pages (confirmed 2026-10-26), so only visible matches count.
   */
  captchaMarker: [
    'iframe[src*="captcha"]:not([src*="/anchor"])',
    '[id*="captcha"]:not(input)',
    '[class*="captcha"]:not(.grecaptcha-badge):not(.grecaptcha-logo)',
  ].join(', '),

  // Login form. Confirmed 2026-10-26 on /nlogin/login: both fields, and two submit buttons (Login first, then Use OTP).
  loginEmail: '#usernameField',
  loginPassword: '#passwordField',
  loginSubmit: 'button[type="submit"]',

  // Search results (DOM fallback when the API capture misses). Confirmed 2026-10-26 on a results page, on all 20 cards:
  // .srp-jobtuple-wrapper, a.title, a.comp-name, .locWdth and .expwdth. No card had a salary element, so that selector
  // matched nothing. The other alternatives are hypotheses.
  jobCard: '.srp-jobtuple-wrapper, article.jobTuple',
  jobCardTitle: 'a.title',
  jobCardCompany: 'a.comp-name, a.subTitle',
  jobCardLocation: '.locWdth, .loc span',
  jobCardExperience: '.expwdth, .exp span',
  jobCardSalary: '.sal-wrap span, .sal span',
  /** Attribute on a result card that holds the job id (confirmed 2026-10-26: .srp-jobtuple-wrapper[data-job-id]). The card's href is the fallback. */
  jobCardIdAttribute: 'data-job-id',

  // Job page
  /**
   * An element with the id and the class apply-button exists on a live job page (confirmed 2026-10-26). A logged-out visitor
   * only has the copy in the sticky header, inside a display:none container, while the visible slot shows "Continue with Google".
   */
  applyButton: '#apply-button, button.apply-button',
  /**
   * The button of a job applied to on the company's own site: `#company-site-button`, a `button` reading "Apply on company site",
   * seen 2026-11-08 on a company-site job's page. `button.company-site-button` is a hypothesis.
   */
  externalApplyButton: '#company-site-button, button.company-site-button',
  /** span#already-applied.already-applied reading "Applied" replaces the Apply button once a job is applied to (confirmed 2026-10-30). */
  alreadyAppliedMarker: '#already-applied, .already-applied',
  /**
   * Not seen on the live site (2026-10-30): after an application the page shows the already-applied state instead, which
   * isApplySuccessVisible also accepts. Kept in case a banner appears for some jobs.
   */
  applySuccessMarker: '.apply-message, .apply-status-header, [class*="apply-message"]',
  /**
   * The error message Naukri shows at the top of the job page when it will not take an application: a section with
   * role="alert" and the classes styles_user-msg__YLRsE and styles_error__PZ5op, reading "There was an error while processing
   * your request, please try again later" (seen 2026-11-01 on every Apply after the account's 50th application of the day,
   * those made by hand included). It goes within seconds. The class names end in build hashes, so only their stable parts count.
   */
  applyErrorAlert: '[role="alert"][class*="user-msg"][class*="error"]',

  // Chatbot questionnaire drawer. Confirmed on a live application on 2026-10-30: the drawer mounts after Apply, its bot
  // messages, single-choice radio options, and number boxes were read and filled, and Send advanced the form. Checkbox
  // groups confirmed from two live drawers on 2026-10-31: a `.multiselectcheckboxes` block holds `.multicheckboxes-container`
  // with `input.mcc__checkbox[data-index]` and `label.mcc__label` pairs, the text box stays hidden (`d-none`), and the
  // footer's `div.send` carries the class `disabled` until a box is ticked, after which `.sendMsg` sends. Dropdowns and
  // date widgets are still hypotheses. Everything below `drawer` is resolved from the drawer element with locator(), which
  // never counts the drawer itself as an ancestor, so none of these may start with an ancestor of the drawer.
  drawer: '[class*="chatbot_Drawer"]',
  botMessage: '[class*="botMsg"], .botMsg',
  radioOption: '[class*="radio-btn-container"] label',
  checkboxOption: '.multicheckboxes-container label.mcc__label, [class*="checkbox-btn-container"] label',
  dropdown: 'select, [class*="ssc__dropdown"]',
  dropdownOption: '[class*="dropdown-option"], [class*="ssc__option"]',
  textInput: 'div.textArea[contenteditable="true"], [contenteditable="true"]',
  datePicker: 'input[type="date"], [class*="datepicker"] input',
  sendButton: '.sendMsg, [class*="sendMsg"]',
  /** The footer's send control while nothing is chosen yet; it loses `disabled` once an option is ticked (confirmed 2026-10-31). */
  sendDisabled: '.send.disabled',
  saveButton: '[class*="save"]',
} as const;

export const TEXT = {
  // Hypotheses: these three texts need an account to check.
  applySuccess: /successfully applied|application sent|you have applied/i,
  externalApply: /company site|company website/i,
  alreadyApplied: /^applied$/i,
  /**
   * Captures the job id at the end of a job url, such as 123 in /job-listings-react-dev-co-123?src=x. Live job urls look
   * like https://www.naukri.com/job-listings-...-<id> (confirmed 2026-10-26).
   */
  jobUrlId: /-(\d+)(?:\?|$)/,
  /** The title of the "Access Denied" page Naukri's edge showed headless Chromium on every page on 2026-10-26. */
  accessDeniedTitle: /^access denied$/i,
  /** A phrase from the text of that page. Both must match, so a page that only mentions access is not taken for the wall. */
  accessDeniedBody: /permission to access/i,
  /**
   * Marks a text box as numeric when it appears in the question text or the box's placeholder. Unit words such as lakhs
   * and lpa count; plain "number" and "digits" do not, so "mobile number" stays text.
   */
  numberHint: /\b(years?|yrs|amount|salary|ctc|lakhs?|lpa)\b/i,
  /** Attributes that can hold a text box's placeholder, tried in order. A contenteditable box has no native placeholder. */
  placeholderAttributes: ['placeholder', 'data-placeholder'],
  /**
   * Prompt text that marks a native select option without a value attribute as a placeholder rather than a choice, such as
   * "Select an option" or "-- Choose --". An option that has a value attribute is always a choice.
   */
  selectPlaceholder: /^\s*(--\s*)?(select|choose)\b/i,
} as const;

export const BEHAVIOUR = {
  /**
   * True when clicking Apply submits a job that has no questionnaire. On 2026-10-30 the live application opened the
   * questionnaire right after the click, and jobs without questions were submitted by the click alone (confirmed 2026-10-30).
   */
  applyClickSubmitsImmediately: true,
  /** Date format the drawer's date widget expects, as shown in its placeholder. Hypothesis until the spike confirms it. */
  dateFormat: 'DD/MM/YYYY',
  /**
   * How long to wait, once the drawer has closed after an answer, for the success marker or for the drawer to come back
   * with the next question. Hypothesis until the spike shows how long the site takes.
   */
  drawerCloseGraceMs: 3000,
  /**
   * How long to wait, after an answer is sent, for the answered question's widget to go (its option elements detached or
   * hidden, or its text box emptied or replaced) before the drawer is read again. Hypothesis until the spike shows how the
   * drawer moves from one question to the next.
   */
  widgetDetachMs: 3000,
} as const;
