export const NAUKRI_URLS = {
  home: 'https://www.naukri.com/',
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
  captchaMarker: 'iframe[src*="captcha"], [id*="captcha"], [class*="captcha"]',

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

  // Chatbot questionnaire drawer
  drawer: '[class*="chatbot_Drawer"]',
  botMessage: '[class*="botMsg"], .botMsg',
  radioOption: '[class*="radio-btn-container"] label',
  checkboxOption: '[class*="checkbox-btn-container"] label',
  dropdown: '[class*="chatbot"] select, [class*="ssc__dropdown"]',
  dropdownOption: '[class*="dropdown-option"], [class*="ssc__option"]',
  textInput: 'div.textArea[contenteditable="true"], [class*="chatbot"] [contenteditable="true"]',
  datePicker: '[class*="chatbot"] input[type="date"], [class*="datepicker"] input',
  sendButton: '.sendMsg, [class*="sendMsg"]',
  saveButton: '[class*="chatbot"] [class*="save"]',
} as const;

export const TEXT = {
  applySuccess: /successfully applied|application sent|you have applied/i,
  externalApply: /company site|company website/i,
  alreadyApplied: /^applied$/i,
  /** Captures the job id at the end of a job url, such as 123 in /job-listings-react-dev-co-123?src=x. */
  jobUrlId: /-(\d+)(?:\?|$)/,
} as const;

export const BEHAVIOUR = {
  /** True when clicking Apply submits a job that has no questionnaire. Hypothesis until the spike confirms it. */
  applyClickSubmitsImmediately: true,
  /** Date format the drawer's date widget expects, as shown in its placeholder. Hypothesis until the spike confirms it. */
  dateFormat: 'DD/MM/YYYY',
} as const;
