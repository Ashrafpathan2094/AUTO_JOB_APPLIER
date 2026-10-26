export const NAUKRI_URLS = {
  home: 'https://www.naukri.com/',
  /** A cheap public results page; its search API reply reports whether the browser is logged in (confirmed 2026-10-26). */
  sessionProbe: 'https://www.naukri.com/software-jobs?k=software',
  login: 'https://www.naukri.com/nlogin/login',
  loginPath: '/nlogin/',
  /** Substring of the XHR Naukri's search page calls for results. */
  searchApiPath: '/jobapi/v3/search',
  /** Substring that every Naukri job API request URL contains. The spike filters on it. */
  apiPathPrefix: '/jobapi/',
} as const;

/**
 * Every CSS selector the Naukri portal uses. Comma-separated alternatives are
 * tried together by Playwright. Confirm each against the live site with
 * scripts/naukri-spike.ts before trusting it.
 */
export const SELECTORS = {
  // Home page, logged-in detection
  loggedInMarker: '[class*="nI-gNb-drawer__icon"], [class*="nI-gNb-drawer__bars"]',
  loggedOutMarker: 'a[href*="nlogin/login"], #login_Layer',
  /**
   * Captcha challenges. Google's invisible reCAPTCHA badge is not one: its anchor frame is skipped, and so are the badge
   * and its logo, which both carry "captcha" in their class names. Hidden token inputs are skipped by the id alternative.
   */
  captchaMarker: [
    'iframe[src*="captcha"]:not([src*="/anchor"])',
    '[id*="captcha"]:not(input)',
    '[class*="captcha"]:not(.grecaptcha-badge):not(.grecaptcha-logo)',
  ].join(', '),

  // Login form
  loginEmail: '#usernameField',
  loginPassword: '#passwordField',
  loginSubmit: 'button[type="submit"]',

  // Search results (DOM fallback when the API capture misses)
  jobCard: '.srp-jobtuple-wrapper, article.jobTuple',
  jobCardTitle: 'a.title',
  jobCardCompany: 'a.comp-name, a.subTitle',
  jobCardLocation: '.locWdth, .loc span',
  jobCardExperience: '.expwdth, .exp span',
  jobCardSalary: '.sal-wrap span, .sal span',
  /** Attribute on a result card that holds the job id. The card's href is the fallback. */
  jobCardIdAttribute: 'data-job-id',

  // Job page
  applyButton: '#apply-button, button.apply-button',
  externalApplyButton: '#company-site-button, button.company-site-button',
  alreadyAppliedMarker: '#already-applied, .already-applied',
  applySuccessMarker: '.apply-message, .apply-status-header, [class*="apply-message"]',

  // Chatbot questionnaire drawer. Everything below `drawer` is resolved from the drawer element with locator(), which
  // never counts the drawer itself as an ancestor, so none of these may start with an ancestor of the drawer.
  drawer: '[class*="chatbot_Drawer"]',
  botMessage: '[class*="botMsg"], .botMsg',
  radioOption: '[class*="radio-btn-container"] label',
  checkboxOption: '[class*="checkbox-btn-container"] label',
  dropdown: 'select, [class*="ssc__dropdown"]',
  dropdownOption: '[class*="dropdown-option"], [class*="ssc__option"]',
  textInput: 'div.textArea[contenteditable="true"], [contenteditable="true"]',
  datePicker: 'input[type="date"], [class*="datepicker"] input',
  sendButton: '.sendMsg, [class*="sendMsg"]',
  saveButton: '[class*="save"]',
} as const;

export const TEXT = {
  applySuccess: /successfully applied|application sent|you have applied/i,
  externalApply: /company site|company website/i,
  alreadyApplied: /^applied$/i,
  /** Captures the job id at the end of a job url, such as 123 in /job-listings-react-dev-co-123?src=x. */
  jobUrlId: /-(\d+)(?:\?|$)/,
  /** The title of the page Naukri's edge serves to a browser it refuses (headless Chromium got it on 2026-10-26). */
  accessDeniedTitle: /^access denied$/i,
  /** A phrase in that page's text. Both must match, so a page that only mentions access is not taken for the wall. */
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
  /** True when clicking Apply submits a job that has no questionnaire. Hypothesis until the spike confirms it. */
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
