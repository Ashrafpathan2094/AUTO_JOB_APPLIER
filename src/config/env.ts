import { config as loadDotenv } from 'dotenv';
import { z } from 'zod';
import { phoneValue } from '../core/jd-contacts';
import type { LogLevel } from '../core/logger';
import type { PortalId, SearchFilters } from '../core/types';
import { isSiteId, SITES } from '../portals/sites';

export const KNOWN_PROVIDER_BASE_URLS: Readonly<Record<string, string>> = {
  groq: 'https://api.groq.com/openai/v1',
  gemini: 'https://generativelanguage.googleapis.com/v1beta/openai',
  openrouter: 'https://openrouter.ai/api/v1',
  cerebras: 'https://api.cerebras.ai/v1',
  mistral: 'https://api.mistral.ai/v1',
  huggingface: 'https://router.huggingface.co/v1',
  nvidia: 'https://integrate.api.nvidia.com/v1',
};

/**
 * Providers whose address names the account, built from AI_<NAME>_ACCOUNT_ID when AI_<NAME>_BASE_URL is not set. Cloudflare
 * Workers AI: developers.cloudflare.com/workers-ai/configuration/open-ai-compatibility/ (checked 2026-11-15).
 */
const ACCOUNT_PROVIDER_BASE_URLS: Readonly<Record<string, (accountId: string) => string>> = {
  cloudflare: (accountId) => `https://api.cloudflare.com/client/v4/accounts/${encodeURIComponent(accountId)}/ai/v1`,
};

/**
 * Providers the tool once knew that no longer answer, and why. Listed in AI_PROVIDERS without an address of their own, they
 * are a configuration problem that says so. GitHub Models: github.blog/changelog/2026-07-30-github-models-is-now-retired/.
 */
const RETIRED_PROVIDERS: Readonly<Record<string, string>> = {
  github: 'GitHub Models was retired on 2026-07-30',
};

/**
 * Where a Naukri run can take jobs from (NAUKRI_SOURCES): `nvites`, the recruiter invites in the Naukri inbox; `recommended`,
 * the recommended-jobs page; `search`, the keyword search. A run takes them in the order the line names them.
 */
export const NAUKRI_SOURCES = ['nvites', 'recommended', 'search'] as const;
export type NaukriSource = (typeof NAUKRI_SOURCES)[number];

/** The orders Wellfound's jobs list offers under "Sort by" (seen 2026-11-08): Recommended, Most recent, Last Active. */
export const WELLFOUND_SORTS = ['most_recent', 'recommended', 'last_active'] as const;
export type WellfoundSort = (typeof WELLFOUND_SORTS)[number];

/**
 * The places LINKEDIN_LOCATIONS can name, each with LinkedIn's own number for it (the geoId of its search address), confirmed on
 * LinkedIn's search page on 2026-12-06. LinkedIn's search takes a place by that number only: a typed place name in the address
 * is dropped. Bangalore is the old name of bengaluru. Another place is given as its number.
 */
export const LINKEDIN_PLACES: Readonly<Record<string, string>> = {
  india: '102713980',
  mumbai: '106164952',
  bengaluru: '105214831',
  bangalore: '105214831',
};

/** A place a LinkedIn search is made in: the name it was given by (the number itself for a bare number) and LinkedIn's number for it. */
export interface LinkedInPlace {
  name: string;
  geoId: string;
}

/** LinkedIn's "Date posted" filter on its post search (LINKEDIN_POST_DATE): the last 24 hours, week, or month. */
export const LINKEDIN_POST_DATES = ['past-24h', 'past-week', 'past-month'] as const;
export type LinkedInPostDate = (typeof LINKEDIN_POST_DATES)[number];

export interface AiProviderConfig {
  name: string;
  baseUrl: string;
  apiKey: string;
  model: string;
}

export interface Config {
  naukri: {
    filters: SearchFilters;
    excludeTitleKeywords: string[];
    requireTitleKeywords: string[];
    excludeCompanies: string[];
    /**
     * The most applications to make on Naukri in one day, by India's calendar (NAUKRI_MAX_APPLICATIONS_PER_DAY). Naukri's own
     * limit is 50 a day, those made by hand included; past it, every Apply gets an error message until midnight.
     */
    maxApplicationsPerDay: number;
    /** The random pause before each press on Naukri: Apply, the questionnaire's Save or Send, "Apply on company site", the refresh's Save (NAUKRI_STEP_DELAY_MIN_MS, _MAX_MS). */
    stepDelayMinMs: number;
    stepDelayMaxMs: number;
    email?: string;
    password?: string;
    /**
     * Where a Naukri run takes its jobs from, in order (NAUKRI_SOURCES): the recruiter invites in the inbox, then the
     * recommended jobs, then the keyword search, unless the line names fewer or another order. A job met twice is taken once.
     */
    sources: NaukriSource[];
    /**
     * Whether `npm run refresh` changes the resume headline (a full stop added at its end, or the one it added taken away), so
     * Naukri marks the profile as updated (NAUKRI_REFRESH_HEADLINE). False only opens the profile and reads its figures.
     */
    refreshHeadline: boolean;
  };
  /**
   * Indeed's own lines (INDEED_*). Each site's search and filters are its own (the owner's decision, 2026-11-07): nothing is
   * taken from the NAUKRI_* lines, so an Indeed line left empty stays empty.
   */
  indeed: {
    domain: string;
    filters: SearchFilters;
    excludeTitleKeywords: string[];
    requireTitleKeywords: string[];
    excludeCompanies: string[];
    /** Whether the search leaves Indeed's Easily-apply filter off, so company-site jobs are listed on the Skipped page. */
    listCompanySiteJobs: boolean;
    /** Indeed's own dry-run line (INDEED_DRY_RUN), on by default; the shared DRY_RUN still turns Indeed's dry run on as well. */
    dryRun: boolean;
    maxApplicationsPerRun: number;
    maxApplicationsPerDay: number;
    minDelayMs: number;
    maxDelayMs: number;
    /** The random pause before each button press in Indeed's form, Apply now included (INDEED_STEP_DELAY_MIN_MS, _MAX_MS). */
    stepDelayMinMs: number;
    stepDelayMaxMs: number;
    /**
     * How long a run waits for the owner to tick an "I'm not a robot" box above Submit before it leaves the job unsent
     * (INDEED_CAPTCHA_WAIT_SECONDS; the owner's decision, 2026-11-07). 0 leaves such a job at once.
     */
    captchaWaitSeconds: number;
  };
  /**
   * Wellfound's own lines (WELLFOUND_*), taking nothing from the other sites'. The search itself is the account's saved search
   * on wellfound.com/jobs (role, place, skills, experience), set on that page; these lines leave some of its jobs out.
   */
  wellfound: {
    /** How many loads of the jobs list are read, the first and each scroll for more (about 14 startups each). */
    maxPages: number;
    /**
     * The jobs list's "Sort by" (WELLFOUND_SORT): Most recent unless the owner names another (the owner's decision,
     * 2026-11-08). Wellfound does not keep the choice, so the tool picks it each time the list loads.
     */
    sort: WellfoundSort;
    jobAgeDays?: number;
    /** A job asking more years than this is left out; unset, the owner's own years are used. */
    maxYearsRequired?: number;
    /** The job types kept (`full-time`, `contract`, `internship`, `cofounder`...). */
    jobTypes: string[];
    /**
     * When set, a remote job is kept only if one of its accepted places names one of these (or it names none). Empty, the
     * default, keeps every remote job wherever it hires (the owner's decision, 2026-11-07).
     */
    remotePlaces: string[];
    excludeTitleKeywords: string[];
    requireTitleKeywords: string[];
    excludeCompanies: string[];
    /** Wellfound's own dry-run line (WELLFOUND_DRY_RUN), on by default; the shared DRY_RUN turns it on as well. */
    dryRun: boolean;
    maxApplicationsPerRun: number;
    maxApplicationsPerDay: number;
    minDelayMs: number;
    maxDelayMs: number;
    /** The random pause before each button press on Wellfound (WELLFOUND_STEP_DELAY_MIN_MS, _MAX_MS). */
    stepDelayMinMs: number;
    stepDelayMaxMs: number;
  };
  run: {
    maxApplicationsPerRun: number;
    maxApplicationsPerCompany: number;
    headless: boolean;
    dryRun: boolean;
    pauseOnUnknownQuestion: boolean;
    /** Whether a question no rule, saved answer, or AI can answer gets a guess instead of going to the terminal (GUESS_UNKNOWN_ANSWERS). */
    guessUnknownAnswers: boolean;
    minDelayMs: number;
    maxDelayMs: number;
    maxConsecutiveFailures: number;
    /** Whether a live run ends by pulling Naukri's own status for every application (SYNC_AFTER_RUN). */
    syncAfterRun: boolean;
    /**
     * The sites whose company-site jobs a live run opens on the site once its applications are done (OPEN_COMPANY_SITE_JOBS):
     * the site's own "Apply on company site" is pressed and the company's page closed as soon as it loads. Naukri and Wellfound
     * unless the line names others; empty for `none`. Indeed is left out by default: its press does not mark the job applied,
     * and may bill the employer (docs/superpowers/specs/2026-11-08-company-site-opens-design.md).
     */
    openCompanySiteJobs: PortalId[];
    dataDir: string;
    logLevel: LogLevel;
  };
  /** The profile refresh (`npm run refresh`) and its schedule (`npm run refresh:schedule`). */
  refresh: {
    /** The sites `npm run refresh` covers when no site is named (REFRESH_SITES): Naukri, Indeed, and Wellfound unless the line names fewer; LinkedIn has no refresh. */
    sites: PortalId[];
    /**
     * When the scheduled refresh runs each day (REFRESH_SCHEDULE_FROM, REFRESH_SCHEDULE_TO, as HH:MM on this computer's
     * clock), and the minutes between two runs (REFRESH_SCHEDULE_EVERY_MINUTES).
     */
    schedule: { from: string; to: string; everyMinutes: number };
  };
  /**
   * LinkedIn's own lines (LINKEDIN_*). LinkedIn is two things here: a site the tool applies on, through the Easy Apply jobs of
   * its search (`apply`, docs/superpowers/specs/2026-12-06-linkedin-easy-apply-design.md), and a source of addresses and links
   * in its posts (`posts`, docs/superpowers/specs/2026-11-28-linkedin-posts-design.md). Both drive the one saved browser profile.
   */
  linkedin: {
    /** What `npm run apply:linkedin` searches for and how it applies; every line is LinkedIn's own and takes nothing from another site's. */
    apply: {
      filters: SearchFilters;
      /**
       * The places to search (LINKEDIN_LOCATIONS) with LinkedIn's number for each; the search address carries the number. Empty:
       * one search per keyword with no place, which LinkedIn answers in the account's own default place. `filters.locations`
       * holds the same names, for the run's recorded filters.
       */
      places: LinkedInPlace[];
      excludeTitleKeywords: string[];
      requireTitleKeywords: string[];
      excludeCompanies: string[];
      /** LinkedIn's own dry-run line (LINKEDIN_DRY_RUN), on by default; the shared DRY_RUN turns it on as well. */
      dryRun: boolean;
      maxApplicationsPerRun: number;
      maxApplicationsPerDay: number;
      /** The random pause between two jobs (LINKEDIN_APPLY_MIN_DELAY_MS, _MAX_DELAY_MS); not the posts run's pause between posts. */
      minDelayMs: number;
      maxDelayMs: number;
      /** The random pause before each button press on LinkedIn, the form's included (LINKEDIN_STEP_DELAY_MIN_MS, _MAX_MS: the posts run's lines too). */
      stepDelayMinMs: number;
      stepDelayMaxMs: number;
      /** Whether the review step's "Follow company" box is left ticked (LINKEDIN_FOLLOW_COMPANIES); off, it is unticked before Submit. */
      followCompanies: boolean;
      /**
       * Whether a form's Work experience or Education page that LinkedIn did not prefill may be answered by the AI from the resume text
       * (LINKEDIN_FILL_PROFILE_SECTIONS). Off, only what profile.yaml states is filled and the job is skipped when LinkedIn wants more.
       */
      fillProfileSections: boolean;
      /**
       * Whether a required box that asks you to agree to, acknowledge, or declare something is ticked for you
       * (LINKEDIN_TICK_REQUIRED_CONSENTS). Off, such a job is skipped as `required_box`.
       */
      tickRequiredConsents: boolean;
    };
    /** What `npm run posts` reads, and what it does with a post's openings. */
    posts: {
      /** The search lines (LINKEDIN_POST_SEARCHES, separated by semicolons). `npm run posts` needs at least one. */
      searches: string[];
      date: LinkedInPostDate;
      /** Posts read for each search line (LINKEDIN_POST_MAX_PER_SEARCH), and in one run (LINKEDIN_POST_MAX_PER_RUN). */
      maxPerSearch: number;
      maxPerRun: number;
      /** A post with fewer words than this and no email address is kept unscored, with no AI request (LINKEDIN_POST_MIN_WORDS). */
      minWords: number;
      /** The lowest score an opening may get and still be emailed (LINKEDIN_POST_MIN_SCORE; AI_MATCH_MIN_SCORE when unset). */
      minScore: number;
      /**
       * Where the owner can work, in lower case (LINKEDIN_POST_LOCATIONS; the places of NAUKRI_LOCATIONS when unset), or `any`
       * for no place rule, which is also what a NAUKRI_LOCATIONS of no places gives, as it searches Naukri anywhere.
       */
      locations: string[] | 'any';
      /** Whether a run writes and sends the emails it queued, through the Emails page's own emailing (LINKEDIN_POST_SEND_EMAILS). */
      sendEmails: boolean;
      /** The random pause between two posts, not between scrolls (LINKEDIN_MIN_DELAY_MS, LINKEDIN_MAX_DELAY_MS). */
      minDelayMs: number;
      maxDelayMs: number;
      /** The random pause before the two presses a comment on LinkedIn makes, the post's Comment button and the submit button (LINKEDIN_STEP_DELAY_MIN_MS, _MAX_MS); the editor click takes the short pause fixed in code. */
      stepDelayMinMs: number;
      stepDelayMaxMs: number;
      /** Whether a run comments the words a post asks for on a post whose opening fits (LINKEDIN_POST_COMMENTS). */
      comments: boolean;
      /** The most comments one run makes (LINKEDIN_COMMENT_MAX_PER_RUN), and the most in one day, India's calendar (LINKEDIN_COMMENT_MAX_PER_DAY). */
      commentMaxPerRun: number;
      commentMaxPerDay: number;
      /** The random pause after every comment a run tries, before the next post (LINKEDIN_COMMENT_GAP_MIN_MS, _MAX_MS). */
      commentGapMinMs: number;
      commentGapMaxMs: number;
    };
  };
  ai: {
    providers: AiProviderConfig[];
    minConfidence: number;
    /**
     * Whether a question the AI is not sure of (below minConfidence) or cannot answer validly takes the AI's best guess, so
     * the application goes on (AI_GUESS_WHEN_UNSURE, on by default: the owner's decision, 2026-11-08). With no AI provider
     * answering at all, the plain guess answers instead, whatever GUESS_UNKNOWN_ANSWERS says.
     */
    guessWhenUnsure: boolean;
    /**
     * Whether each job's description is scored against the resume before applying, and a job below matchMinScore is skipped
     * as low_match (AI_MATCH_JOBS, off by default; docs/superpowers/specs/2026-11-15-ai-jd-match-design.md). Needs an AI provider.
     */
    matchJobs: boolean;
    /** The lowest score, 0 to 100, a job's description may get and still be applied to (AI_MATCH_MIN_SCORE, 60 by default; same spec). */
    matchMinScore: number;
    /**
     * The sites whose company-site jobs a run scores too, pressing nothing to do so (AI_MATCH_COMPANY_SITE_JOBS): none unless the
     * line names them. Needs an AI provider, but not AI_MATCH_JOBS (docs/superpowers/specs/2026-11-20-company-site-scores-design.md).
     */
    matchCompanySiteJobs: PortalId[];
    /** The most requests one run spends scoring company-site jobs (AI_MATCH_COMPANY_SITE_MAX_PER_RUN, 30 by default); 0 is no limit. */
    matchCompanySiteMaxPerRun: number;
    /** Whether each scored job's description is kept in data/job-descriptions/<site>/ (AI_MATCH_KEEP_DESCRIPTIONS, on by default). */
    keepDescriptions: boolean;
    timeoutMs: number;
    /** The most tokens a reply may use, the thinking of a reasoning model included. */
    maxTokens: number;
    baseCooldownSeconds: number;
    maxCooldownSeconds: number;
  };
  profilePath: string;
  /** The filled resume text the AI reads (RESUME_PATH); the profile is read instead when it is missing or unfilled. */
  resumePath: string;
  dashboardPort: number;
  /** Emailing the addresses found in job descriptions from the Emails page (docs/superpowers/specs/2026-11-08-jd-emails-design.md). */
  email: {
    /** The Gmail address the emails are sent from (GMAIL_ADDRESS). */
    address?: string;
    /** Its app password (GMAIL_APP_PASSWORD): never printed, logged, or shown on the dashboard. */
    appPassword?: string;
    /** The folder holding the one resume PDF attached to every email (EMAIL_RESUME_DIR). */
    resumeDir: string;
    /** Emails a day at most, by India's day (EMAIL_MAX_PER_DAY), and the random pause between two (EMAIL_MIN_DELAY_MS, _MAX_MS). */
    maxPerDay: number;
    minDelayMs: number;
    maxDelayMs: number;
    /** The owner's own email for the addresses added by hand, with its placeholders (EMAIL_TEMPLATE_PATH). */
    templatePath: string;
  };
  /** WhatsApp messages to the numbers on the Phones page (docs/superpowers/specs/2026-12-06-whatsapp-messages-design.md). */
  whatsapp: {
    /** Send the resume PDF with the message, the message as its caption (WHATSAPP_ATTACH_RESUME). */
    attachResume: boolean;
    /**
     * Whether a live run writes and sends the messages for the numbers it found, when its own work is done (WHATSAPP_SEND_FROM_RUNS);
     * off, they wait on the Phones page for the owner's Send.
     */
    sendFromRuns: boolean;
    /** Messages a day at most, by India's day (WHATSAPP_MAX_PER_DAY), and the random gap between two (WHATSAPP_MIN_DELAY_MS, _MAX_MS). */
    maxPerDay: number;
    minDelayMs: number;
    maxDelayMs: number;
    /** The random pause before each button press in WhatsApp Web (WHATSAPP_STEP_DELAY_MIN_MS, _MAX_MS). */
    stepDelayMinMs: number;
    stepDelayMaxMs: number;
    /** The owner's own number that Send me this one sends to, as `+` and its digits (WHATSAPP_TEST_NUMBER); never printed or logged. */
    testNumber?: string;
  };
}

export class ConfigError extends Error {
  /** `advice`, when there is any, is a last line of the message after the problems; it is not itself a problem. */
  constructor(
    public readonly problems: string[],
    advice?: string,
  ) {
    super(`Invalid configuration:\n- ${problems.join('\n- ')}${advice ? `\n${advice}` : ''}`);
    this.name = 'ConfigError';
  }
}

const blankToUndefined = (value: unknown) =>
  typeof value === 'string' && value.trim() === '' ? undefined : value;

const csv = z
  .preprocess(blankToUndefined, z.string().optional())
  .transform((value) => (value ?? '').split(',').map((s) => s.trim()).filter(Boolean));

const optionalNumber = () => z.preprocess(blankToUndefined, z.coerce.number().optional());
const optionalInt = () => z.preprocess(blankToUndefined, z.coerce.number().int().min(0).optional());
const intOr = (def: number, min = 0) => z.preprocess(blankToUndefined, z.coerce.number().int().min(min).default(def));
const boolOr = (def: boolean) =>
  z
    .preprocess(blankToUndefined, z.enum(['true', 'false']).default(def ? 'true' : 'false'))
    .transform((value) => value === 'true');
const stringOr = (def: string) => z.preprocess(blankToUndefined, z.string().default(def));
const optionalString = () => z.preprocess(blankToUndefined, z.string().trim().optional());

const DEFAULT_AI_PROVIDERS = 'groq';
const NO_AI_PROVIDERS = 'none';

/** Ends the error when a listed provider has no key or no model: the usual cause is a provider listed before its key exists. */
const PROVIDER_LIST_ADVICE = 'List in AI_PROVIDERS only the providers whose keys you have, or set AI_PROVIDERS=none.';

/** `none`, in any case and with spaces around it, turns the AI tier off. Anything else is a list of provider names. */
const isNoProviders = (value: string): boolean => value.trim().toLowerCase() === NO_AI_PROVIDERS;

const parseProviderNames = (value: string): string[] =>
  value.split(',').map((s) => s.trim().toLowerCase()).filter(Boolean);

/**
 * The sites whose jobs can lead to a company's own site: every site but LinkedIn, whose search asks for Easy Apply only, so
 * it has no "Apply on company site" press to make and no company-site job to score. Naming LinkedIn in OPEN_COMPANY_SITE_JOBS
 * or AI_MATCH_COMPANY_SITE_JOBS is a problem that says so, rather than a line that quietly does nothing.
 */
const COMPANY_SITE_IDS: readonly PortalId[] = SITES.map((site) => site.id).filter((id) => id !== 'linkedin');

/** The problem for names that cannot be listed in a company-site setting: unknown ones first, then LinkedIn; undefined when all are fine. */
function companySiteNamesProblem(names: string[], ending: string): string | undefined {
  const unknown = names.filter((name) => !isSiteId(name));
  if (unknown.length > 0) {
    return `unknown site${unknown.length === 1 ? '' : 's'} ${unknown.map((name) => `"${name}"`).join(', ')} (the sites are ${COMPANY_SITE_IDS.join(', ')}; ${ending})`;
  }
  if (names.includes('linkedin')) {
    return `linkedin has no company-site jobs (its search asks for Easy Apply only); remove it (the sites are ${COMPANY_SITE_IDS.join(', ')}; ${ending})`;
  }
  return undefined;
}

/** The sites a run opens company-site jobs on when OPEN_COMPANY_SITE_JOBS is empty. Indeed's press does not mark the job applied. */
const DEFAULT_COMPANY_SITE_OPENS: readonly PortalId[] = ['naukri', 'wellfound'];

/**
 * OPEN_COMPANY_SITE_JOBS: site ids, comma-separated, in any case. Empty (or only commas) gives the default sites, and `none`
 * alone gives no site. A name that is no site's id is a problem, reported under the setting's name like any other.
 */
const companySiteOpens = z.preprocess(blankToUndefined, z.string().optional()).transform((value, ctx): PortalId[] => {
  if (value === undefined) return [...DEFAULT_COMPANY_SITE_OPENS];
  if (value.trim().toLowerCase() === 'none') return [];
  const names = value.split(',').map((s) => s.trim().toLowerCase()).filter(Boolean);
  const problem = companySiteNamesProblem(names, 'none alone opens no company-site job');
  if (problem) {
    ctx.addIssue({ code: z.ZodIssueCode.custom, message: problem });
    return z.NEVER;
  }
  const sites = [...new Set(names.filter(isSiteId))];
  return sites.length > 0 ? sites : [...DEFAULT_COMPANY_SITE_OPENS];
});

/**
 * AI_MATCH_COMPANY_SITE_JOBS: site ids, comma-separated, in any case. Unlike OPEN_COMPANY_SITE_JOBS there is no default: absent,
 * empty, or `none` gives no site, which is how runs behaved before. A name that is no site's id is a problem, reported under the
 * setting's name like any other.
 */
const companySiteScores = z.preprocess(blankToUndefined, z.string().optional()).transform((value, ctx): PortalId[] => {
  if (value === undefined || value.trim().toLowerCase() === 'none') return [];
  const names = value.split(',').map((s) => s.trim().toLowerCase()).filter(Boolean);
  const problem = companySiteNamesProblem(names, 'none alone scores no company-site job');
  if (problem) {
    ctx.addIssue({ code: z.ZodIssueCode.custom, message: problem });
    return z.NEVER;
  }
  return [...new Set(names.filter(isSiteId))];
});

/**
 * NAUKRI_SOURCES: source names, comma-separated, in any case, in the order a run takes them. Empty gives all three, invites
 * first (the owner asked for invited jobs first, 2026-11-15). A name that is no source is a problem under the setting's name.
 */
const naukriSources = z.preprocess(blankToUndefined, z.string().optional()).transform((value, ctx): NaukriSource[] => {
  if (value === undefined) return [...NAUKRI_SOURCES];
  const names = value.split(',').map((s) => s.trim().toLowerCase()).filter(Boolean);
  const isSource = (name: string): name is NaukriSource => (NAUKRI_SOURCES as readonly string[]).includes(name);
  const unknown = names.filter((name) => !isSource(name));
  if (unknown.length > 0) {
    ctx.addIssue({
      code: z.ZodIssueCode.custom,
      message: `unknown source${unknown.length === 1 ? '' : 's'} ${unknown.map((name) => `"${name}"`).join(', ')} (the sources are ${NAUKRI_SOURCES.join(', ')})`,
    });
    return z.NEVER;
  }
  const sources = [...new Set(names.filter(isSource))];
  return sources.length > 0 ? sources : [...NAUKRI_SOURCES];
});

/**
 * REFRESH_SITES: site ids, comma-separated, in any case. Empty gives every site that has a profile refresh, which is every site
 * but LinkedIn. A name that is no site's id is a problem, and so is linkedin, which has nothing to refresh.
 */
const refreshSites = z.preprocess(blankToUndefined, z.string().optional()).transform((value, ctx): PortalId[] => {
  const every = SITES.map((site) => site.id).filter((id) => id !== 'linkedin');
  if (value === undefined) return every;
  const names = value.split(',').map((s) => s.trim().toLowerCase()).filter(Boolean);
  const unknown = names.filter((name) => !isSiteId(name));
  if (unknown.length > 0) {
    ctx.addIssue({
      code: z.ZodIssueCode.custom,
      message: `unknown site${unknown.length === 1 ? '' : 's'} ${unknown.map((name) => `"${name}"`).join(', ')} (the sites are ${every.join(', ')})`,
    });
    return z.NEVER;
  }
  if (names.includes('linkedin')) {
    ctx.addIssue({
      code: z.ZodIssueCode.custom,
      message: `linkedin has no profile refresh; remove it (the sites are ${every.join(', ')})`,
    });
    return z.NEVER;
  }
  const sites = [...new Set(names.filter(isSiteId))];
  return sites.length > 0 ? sites : every;
});

/**
 * LINKEDIN_LOCATIONS: comma-separated places, each a name from LINKEDIN_PLACES (in any case, spaces around it ignored) or
 * LinkedIn's own number for a place, digits only. Empty gives no place, so each keyword is searched once, in the account's own
 * default place. A place met twice (a name and its number, or two names for one place) is taken once. An entry that is neither
 * is a problem under the setting's name that lists the known names and says how to find a number.
 */
const linkedinPlaces = z.preprocess(blankToUndefined, z.string().optional()).transform((value, ctx): LinkedInPlace[] => {
  if (value === undefined) return [];
  const entries = value.split(',').map((s) => s.trim()).filter(Boolean);
  const unknown = entries.filter((entry) => !/^\d+$/.test(entry) && !Object.hasOwn(LINKEDIN_PLACES, entry.toLowerCase()));
  if (unknown.length > 0) {
    ctx.addIssue({
      code: z.ZodIssueCode.custom,
      message:
        `unknown place${unknown.length === 1 ? '' : 's'} ${unknown.map((entry) => `"${entry}"`).join(', ')} (the known places are ${Object.keys(LINKEDIN_PLACES).join(', ')}; ` +
        'for another, search jobs on LinkedIn, choose the place, and copy the number after geoId= in the address)',
    });
    return z.NEVER;
  }
  const places: LinkedInPlace[] = entries.map((entry) => {
    const name = entry.toLowerCase();
    return /^\d+$/.test(entry) ? { name: entry, geoId: entry } : { name, geoId: LINKEDIN_PLACES[name] };
  });
  return places.filter((place, index) => places.findIndex((other) => other.geoId === place.geoId) === index);
});

/** LINKEDIN_POST_SEARCHES: search lines separated by semicolons, since a line may hold commas; each trimmed, empty ones dropped. */
const postSearches = z
  .preprocess(blankToUndefined, z.string().optional())
  .transform((value) => (value ?? '').split(';').map((s) => s.trim()).filter(Boolean));

/**
 * LINKEDIN_POST_LOCATIONS: places, comma-separated, in lower case, or `any` alone (in any case) for no place rule. Empty (or
 * only commas) gives undefined, for the places of NAUKRI_LOCATIONS to stand in. `any` listed with places is a problem: it
 * would read as a place, while whoever wrote it believes the rule is off.
 */
const postLocations = z.preprocess(blankToUndefined, z.string().optional()).transform((value, ctx): string[] | 'any' | undefined => {
  if (value === undefined) return undefined;
  if (value.trim().toLowerCase() === 'any') return 'any';
  const places = value.split(',').map((s) => s.trim().toLowerCase()).filter(Boolean);
  if (places.length === 1 && places[0] === 'any') return 'any';
  if (places.includes('any')) {
    ctx.addIssue({ code: z.ZodIssueCode.custom, message: 'any turns the place rule off, so it must stand alone; remove it, or remove the places' });
    return z.NEVER;
  }
  return places.length > 0 ? places : undefined;
});

/** A time of day as HH:MM on the 24-hour clock (07:30, 9:00, 21:15), given back as HH:MM with two digits each. */
const clockTime = (def: string) =>
  z.preprocess(blankToUndefined, z.string().default(def)).transform((value, ctx): string => {
    const match = /^(\d{1,2}):(\d{2})$/.exec(value.trim());
    const hours = match ? Number(match[1]) : NaN;
    const minutes = match ? Number(match[2]) : NaN;
    if (!(hours >= 0 && hours <= 23 && minutes >= 0 && minutes <= 59)) {
      ctx.addIssue({ code: z.ZodIssueCode.custom, message: 'must be a time of day as HH:MM, such as 09:00' });
      return z.NEVER;
    }
    return `${String(hours).padStart(2, '0')}:${String(minutes).padStart(2, '0')}`;
  });

/** Minutes since midnight of an HH:MM time. */
export function minutesOfDay(time: string): number {
  const [hours, minutes] = time.split(':').map(Number);
  return hours * 60 + minutes;
}

/** The provider names AI_PROVIDERS asks for: the default list when blank, and none at all for `none`. */
function requestedProviderNames(raw: string | undefined): string[] {
  const requested = blankToUndefined(raw);
  const value = typeof requested === 'string' ? requested : DEFAULT_AI_PROVIDERS;
  return isNoProviders(value) ? [] : parseProviderNames(value);
}

export interface ConfigOptions {
  /**
   * False for a command that never asks the AI tier anything (check-login): AI_PROVIDERS is not checked, the providers it
   * lists are not read, and `ai.providers` comes back empty. Defaults to true.
   */
  requireAi?: boolean;
  /** False for a command that does not search (check-login): the site's keywords may be missing. Defaults to true. */
  requireKeywords?: boolean;
  /** The site whose keywords `requireKeywords` checks. Defaults to Naukri. */
  site?: PortalId;
}

function createEnvSchema(requirements: { aiProviders: boolean }) {
  return z.object({
    NAUKRI_KEYWORDS: csv,
    NAUKRI_LOCATIONS: csv,
    NAUKRI_EXPERIENCE_YEARS: optionalInt(),
    NAUKRI_SALARY_MIN_LPA: optionalNumber(),
    NAUKRI_JOB_AGE_DAYS: optionalInt(),
    NAUKRI_MAX_PAGES: intOr(3),
    NAUKRI_EXCLUDE_TITLE_KEYWORDS: csv,
    NAUKRI_REQUIRE_TITLE_KEYWORDS: csv,
    NAUKRI_EXCLUDE_COMPANIES: csv,
    NAUKRI_MAX_APPLICATIONS_PER_DAY: intOr(50),
    NAUKRI_STEP_DELAY_MIN_MS: intOr(3000),
    NAUKRI_STEP_DELAY_MAX_MS: intOr(8000),
    NAUKRI_EMAIL: optionalString(),
    NAUKRI_PASSWORD: optionalString(),
    NAUKRI_SOURCES: naukriSources,
    NAUKRI_REFRESH_HEADLINE: boolOr(true),
    REFRESH_SITES: refreshSites,
    REFRESH_SCHEDULE_FROM: clockTime('09:00'),
    REFRESH_SCHEDULE_TO: clockTime('12:00'),
    REFRESH_SCHEDULE_EVERY_MINUTES: intOr(30, 5),
    LINKEDIN_POST_SEARCHES: postSearches,
    // "Past-Week" and " past-week " read as past-week.
    LINKEDIN_POST_DATE: z.preprocess(
      (value) => (typeof value === 'string' && value.trim() !== '' ? value.trim().toLowerCase() : undefined),
      z.enum(LINKEDIN_POST_DATES).default('past-24h'),
    ),
    LINKEDIN_POST_MAX_PER_SEARCH: intOr(20, 1),
    LINKEDIN_POST_MAX_PER_RUN: intOr(40, 1),
    LINKEDIN_POST_MIN_WORDS: intOr(15),
    LINKEDIN_POST_MIN_SCORE: z.preprocess(blankToUndefined, z.coerce.number().int().min(0).max(100).optional()),
    LINKEDIN_POST_LOCATIONS: postLocations,
    LINKEDIN_POST_SEND_EMAILS: boolOr(false),
    LINKEDIN_MIN_DELAY_MS: intOr(4000),
    LINKEDIN_MAX_DELAY_MS: intOr(9000),
    LINKEDIN_STEP_DELAY_MIN_MS: intOr(3000),
    LINKEDIN_STEP_DELAY_MAX_MS: intOr(10000),
    LINKEDIN_KEYWORDS: csv,
    LINKEDIN_LOCATIONS: linkedinPlaces,
    LINKEDIN_JOB_AGE_DAYS: optionalInt(),
    LINKEDIN_MAX_PAGES: intOr(3, 1),
    LINKEDIN_EXCLUDE_TITLE_KEYWORDS: csv,
    LINKEDIN_REQUIRE_TITLE_KEYWORDS: csv,
    LINKEDIN_EXCLUDE_COMPANIES: csv,
    LINKEDIN_DRY_RUN: boolOr(true),
    LINKEDIN_MAX_APPLICATIONS_PER_RUN: intOr(10),
    LINKEDIN_MAX_APPLICATIONS_PER_DAY: intOr(20),
    LINKEDIN_APPLY_MIN_DELAY_MS: intOr(20000),
    LINKEDIN_APPLY_MAX_DELAY_MS: intOr(60000),
    LINKEDIN_FOLLOW_COMPANIES: boolOr(false),
    LINKEDIN_FILL_PROFILE_SECTIONS: boolOr(false),
    LINKEDIN_TICK_REQUIRED_CONSENTS: boolOr(true),
    LINKEDIN_POST_COMMENTS: boolOr(false),
    LINKEDIN_COMMENT_MAX_PER_RUN: intOr(5),
    LINKEDIN_COMMENT_MAX_PER_DAY: intOr(10),
    LINKEDIN_COMMENT_GAP_MIN_MS: intOr(30000),
    LINKEDIN_COMMENT_GAP_MAX_MS: intOr(120000),
    INDEED_DOMAIN: stringOr('in.indeed.com'),
    INDEED_KEYWORDS: csv,
    INDEED_LOCATIONS: csv,
    INDEED_JOB_AGE_DAYS: optionalInt(),
    INDEED_MAX_PAGES: intOr(3),
    INDEED_EXCLUDE_TITLE_KEYWORDS: csv,
    INDEED_REQUIRE_TITLE_KEYWORDS: csv,
    INDEED_EXCLUDE_COMPANIES: csv,
    INDEED_LIST_COMPANY_SITE_JOBS: boolOr(true),
    INDEED_DRY_RUN: boolOr(true),
    INDEED_MAX_APPLICATIONS_PER_RUN: intOr(10),
    INDEED_MAX_APPLICATIONS_PER_DAY: intOr(25),
    INDEED_MIN_DELAY_MS: intOr(8000),
    INDEED_MAX_DELAY_MS: intOr(20000),
    INDEED_STEP_DELAY_MIN_MS: intOr(3000),
    INDEED_STEP_DELAY_MAX_MS: intOr(8000),
    INDEED_CAPTCHA_WAIT_SECONDS: intOr(300),
    WELLFOUND_MAX_PAGES: intOr(10, 1),
    // "Most recent", "most-recent", and "most_recent" all read as most_recent.
    WELLFOUND_SORT: z.preprocess(
      (value) => (typeof value === 'string' && value.trim() !== '' ? value.trim().toLowerCase().replace(/[\s-]+/g, '_') : undefined),
      z.enum(WELLFOUND_SORTS).default('most_recent'),
    ),
    WELLFOUND_JOB_AGE_DAYS: optionalInt(),
    WELLFOUND_MAX_YEARS_REQUIRED: optionalInt(),
    WELLFOUND_JOB_TYPES: csv,
    WELLFOUND_REMOTE_PLACES: csv,
    WELLFOUND_EXCLUDE_TITLE_KEYWORDS: csv,
    WELLFOUND_REQUIRE_TITLE_KEYWORDS: csv,
    WELLFOUND_EXCLUDE_COMPANIES: csv,
    WELLFOUND_DRY_RUN: boolOr(true),
    WELLFOUND_MAX_APPLICATIONS_PER_RUN: intOr(10),
    WELLFOUND_MAX_APPLICATIONS_PER_DAY: intOr(20),
    WELLFOUND_MIN_DELAY_MS: intOr(10000),
    WELLFOUND_MAX_DELAY_MS: intOr(25000),
    WELLFOUND_STEP_DELAY_MIN_MS: intOr(3000),
    WELLFOUND_STEP_DELAY_MAX_MS: intOr(8000),
    MAX_APPLICATIONS_PER_RUN: intOr(20),
    MAX_APPLICATIONS_PER_COMPANY: intOr(2, 1),
    HEADLESS: boolOr(false),
    DRY_RUN: boolOr(false),
    PAUSE_ON_UNKNOWN_QUESTION: boolOr(true),
    GUESS_UNKNOWN_ANSWERS: boolOr(true),
    MIN_DELAY_MS: intOr(4000),
    MAX_DELAY_MS: intOr(12000),
    MAX_CONSECUTIVE_FAILURES: intOr(5),
    SYNC_AFTER_RUN: boolOr(true),
    OPEN_COMPANY_SITE_JOBS: companySiteOpens,
    DATA_DIR: stringOr('./data'),
    LOG_LEVEL: z.preprocess(blankToUndefined, z.enum(['debug', 'info', 'warn', 'error']).default('info')),
    AI_PROVIDERS: z.preprocess(blankToUndefined, z.string().default(DEFAULT_AI_PROVIDERS)).refine(
      (value) => !requirements.aiProviders || isNoProviders(value) || parseProviderNames(value).length > 0,
      'must list at least one provider, or be "none" to turn the AI tier off',
    ),
    AI_MIN_CONFIDENCE: z.preprocess(blankToUndefined, z.coerce.number().min(0).max(1).default(0.6)),
    AI_GUESS_WHEN_UNSURE: boolOr(true),
    AI_MATCH_JOBS: boolOr(false),
    AI_MATCH_MIN_SCORE: z.preprocess(blankToUndefined, z.coerce.number().int().min(0).max(100).default(60)),
    AI_MATCH_COMPANY_SITE_JOBS: companySiteScores,
    AI_MATCH_COMPANY_SITE_MAX_PER_RUN: intOr(30),
    AI_MATCH_KEEP_DESCRIPTIONS: boolOr(true),
    AI_TIMEOUT_MS: intOr(30000),
    AI_MAX_TOKENS: intOr(1024, 64),
    AI_BASE_COOLDOWN_SECONDS: intOr(60),
    AI_MAX_COOLDOWN_SECONDS: intOr(86400),
    PROFILE_PATH: stringOr('./profile/profile.yaml'),
    RESUME_PATH: stringOr('./profile/resume.txt'),
    DASHBOARD_PORT: intOr(3000),
    GMAIL_ADDRESS: optionalString(),
    GMAIL_APP_PASSWORD: optionalString(),
    EMAIL_RESUME_DIR: stringOr('./profile/resume-pdf'),
    EMAIL_MAX_PER_DAY: intOr(20),
    EMAIL_MIN_DELAY_MS: intOr(60000),
    EMAIL_MAX_DELAY_MS: intOr(120000),
    EMAIL_TEMPLATE_PATH: stringOr('./profile/email-template.txt'),
    WHATSAPP_ATTACH_RESUME: boolOr(true),
    WHATSAPP_SEND_FROM_RUNS: boolOr(false),
    WHATSAPP_MAX_PER_DAY: intOr(15),
    WHATSAPP_MIN_DELAY_MS: intOr(60000),
    WHATSAPP_MAX_DELAY_MS: intOr(180000),
    WHATSAPP_STEP_DELAY_MIN_MS: intOr(3000),
    WHATSAPP_STEP_DELAY_MAX_MS: intOr(8000),
    WHATSAPP_TEST_NUMBER: optionalString(),
  });
}

function envKeyFor(providerName: string): string {
  return providerName.toUpperCase().replace(/[^A-Z0-9]/g, '_');
}

interface ExpandedProviders {
  providers: AiProviderConfig[];
  /** True when a listed provider has no key or no model, which the error answers with PROVIDER_LIST_ADVICE. */
  missingKeyOrModel: boolean;
}

function expandProviders(env: NodeJS.ProcessEnv, names: string[], problems: string[]): ExpandedProviders {
  const providers: AiProviderConfig[] = [];
  let missingKeyOrModel = false;
  for (const name of names) {
    const key = envKeyFor(name);
    const ownBaseUrl = env[`AI_${key}_BASE_URL`]?.trim();
    // A retired provider has no address left to call, so its key and model do not matter: the listing is the problem.
    if (!ownBaseUrl && Object.hasOwn(RETIRED_PROVIDERS, name)) {
      problems.push(`AI_PROVIDERS lists "${name}", but ${RETIRED_PROVIDERS[name]}: remove ${name} from AI_PROVIDERS`);
      continue;
    }
    const apiKey = env[`AI_${key}_API_KEY`]?.trim();
    const model = env[`AI_${key}_MODEL`]?.trim();
    const accountBaseUrl = Object.hasOwn(ACCOUNT_PROVIDER_BASE_URLS, name) ? ACCOUNT_PROVIDER_BASE_URLS[name] : undefined;
    const accountId = env[`AI_${key}_ACCOUNT_ID`]?.trim();
    const baseUrl =
      ownBaseUrl ||
      (accountBaseUrl && accountId ? accountBaseUrl(accountId) : undefined) ||
      (Object.hasOwn(KNOWN_PROVIDER_BASE_URLS, name) ? KNOWN_PROVIDER_BASE_URLS[name] : undefined);
    if (!apiKey) problems.push(`AI_${key}_API_KEY is required because "${name}" is listed in AI_PROVIDERS`);
    if (!model) problems.push(`AI_${key}_MODEL is required because "${name}" is listed in AI_PROVIDERS`);
    if (!apiKey || !model) missingKeyOrModel = true;
    if (!baseUrl) {
      problems.push(
        accountBaseUrl
          ? `AI_${key}_ACCOUNT_ID is required because "${name}" is listed in AI_PROVIDERS: its address names your account (or set AI_${key}_BASE_URL)`
          : `AI_${key}_BASE_URL is required because "${name}" is not a known provider`,
      );
    }
    if (apiKey && model && baseUrl) providers.push({ name, apiKey, model, baseUrl });
  }
  return { providers, missingKeyOrModel };
}

/**
 * The providers AI_PROVIDERS lists and the model each is set to, for a screen that shows which are in use. Only names and
 * model ids are read, never a key, and nothing is checked: a provider listed without its key or model is still listed.
 */
export function listConfiguredProviders(env: NodeJS.ProcessEnv = process.env): Array<{ name: string; model: string | null }> {
  return requestedProviderNames(env.AI_PROVIDERS).map((name) => ({
    name,
    model: env[`AI_${envKeyFor(name)}_MODEL`]?.trim() || null,
  }));
}

type ParsedEnv = z.infer<ReturnType<typeof createEnvSchema>>;

/** The job types Wellfound keeps when WELLFOUND_JOB_TYPES is empty: internships and co-founder posts are left out. */
const DEFAULT_WELLFOUND_JOB_TYPES = ['full-time', 'contract'];

/** Wellfound's own lines; a line left empty stays empty (no other site's line stands in for it). */
function wellfoundSettings(e: ParsedEnv): Config['wellfound'] {
  return {
    maxPages: e.WELLFOUND_MAX_PAGES,
    sort: e.WELLFOUND_SORT,
    jobAgeDays: e.WELLFOUND_JOB_AGE_DAYS,
    maxYearsRequired: e.WELLFOUND_MAX_YEARS_REQUIRED,
    jobTypes: e.WELLFOUND_JOB_TYPES.length > 0 ? e.WELLFOUND_JOB_TYPES : DEFAULT_WELLFOUND_JOB_TYPES,
    // Remote jobs are applied to wherever they hire, unless the owner names the places (the owner's decision, 2026-11-07).
    remotePlaces: e.WELLFOUND_REMOTE_PLACES,
    excludeTitleKeywords: e.WELLFOUND_EXCLUDE_TITLE_KEYWORDS,
    requireTitleKeywords: e.WELLFOUND_REQUIRE_TITLE_KEYWORDS,
    excludeCompanies: e.WELLFOUND_EXCLUDE_COMPANIES,
    dryRun: e.WELLFOUND_DRY_RUN,
    maxApplicationsPerRun: e.WELLFOUND_MAX_APPLICATIONS_PER_RUN,
    maxApplicationsPerDay: e.WELLFOUND_MAX_APPLICATIONS_PER_DAY,
    minDelayMs: e.WELLFOUND_MIN_DELAY_MS,
    maxDelayMs: e.WELLFOUND_MAX_DELAY_MS,
    stepDelayMinMs: e.WELLFOUND_STEP_DELAY_MIN_MS,
    stepDelayMaxMs: e.WELLFOUND_STEP_DELAY_MAX_MS,
  };
}

/** LinkedIn's own apply lines; a line left empty stays empty (no other site's line stands in for it). */
function linkedinApplySettings(e: ParsedEnv): Config['linkedin']['apply'] {
  return {
    filters: { keywords: e.LINKEDIN_KEYWORDS, locations: e.LINKEDIN_LOCATIONS.map((place) => place.name), jobAgeDays: e.LINKEDIN_JOB_AGE_DAYS, maxPages: e.LINKEDIN_MAX_PAGES },
    places: e.LINKEDIN_LOCATIONS,
    excludeTitleKeywords: e.LINKEDIN_EXCLUDE_TITLE_KEYWORDS,
    requireTitleKeywords: e.LINKEDIN_REQUIRE_TITLE_KEYWORDS,
    excludeCompanies: e.LINKEDIN_EXCLUDE_COMPANIES,
    dryRun: e.LINKEDIN_DRY_RUN,
    maxApplicationsPerRun: e.LINKEDIN_MAX_APPLICATIONS_PER_RUN,
    maxApplicationsPerDay: e.LINKEDIN_MAX_APPLICATIONS_PER_DAY,
    minDelayMs: e.LINKEDIN_APPLY_MIN_DELAY_MS,
    maxDelayMs: e.LINKEDIN_APPLY_MAX_DELAY_MS,
    stepDelayMinMs: e.LINKEDIN_STEP_DELAY_MIN_MS,
    stepDelayMaxMs: e.LINKEDIN_STEP_DELAY_MAX_MS,
    followCompanies: e.LINKEDIN_FOLLOW_COMPANIES,
    fillProfileSections: e.LINKEDIN_FILL_PROFILE_SECTIONS,
    tickRequiredConsents: e.LINKEDIN_TICK_REQUIRED_CONSENTS,
  };
}

/**
 * LinkedIn's posts lines. With no places of its own, the run takes the places of NAUKRI_LOCATIONS, and with none there either
 * any place, as Naukri's search then is; with no score of its own, AI_MATCH_MIN_SCORE.
 */
function linkedinPostSettings(e: ParsedEnv): Config['linkedin']['posts'] {
  const naukriPlaces = e.NAUKRI_LOCATIONS.map((place) => place.toLowerCase());
  return {
    searches: e.LINKEDIN_POST_SEARCHES,
    date: e.LINKEDIN_POST_DATE,
    maxPerSearch: e.LINKEDIN_POST_MAX_PER_SEARCH,
    maxPerRun: e.LINKEDIN_POST_MAX_PER_RUN,
    minWords: e.LINKEDIN_POST_MIN_WORDS,
    minScore: e.LINKEDIN_POST_MIN_SCORE ?? e.AI_MATCH_MIN_SCORE,
    locations: e.LINKEDIN_POST_LOCATIONS ?? (naukriPlaces.length > 0 ? naukriPlaces : 'any'),
    sendEmails: e.LINKEDIN_POST_SEND_EMAILS,
    minDelayMs: e.LINKEDIN_MIN_DELAY_MS,
    maxDelayMs: e.LINKEDIN_MAX_DELAY_MS,
    stepDelayMinMs: e.LINKEDIN_STEP_DELAY_MIN_MS,
    stepDelayMaxMs: e.LINKEDIN_STEP_DELAY_MAX_MS,
    comments: e.LINKEDIN_POST_COMMENTS,
    commentMaxPerRun: e.LINKEDIN_COMMENT_MAX_PER_RUN,
    commentMaxPerDay: e.LINKEDIN_COMMENT_MAX_PER_DAY,
    commentGapMinMs: e.LINKEDIN_COMMENT_GAP_MIN_MS,
    commentGapMaxMs: e.LINKEDIN_COMMENT_GAP_MAX_MS,
  };
}

export function parseConfig(env: NodeJS.ProcessEnv, options: ConfigOptions = {}): Config {
  const requireAi = options.requireAi ?? true;
  const requireKeywords = options.requireKeywords ?? true;
  const site = options.site ?? 'naukri';
  const problems: string[] = [];
  const parsed = createEnvSchema({ aiProviders: requireAi }).safeParse(env);
  if (!parsed.success) {
    for (const issue of parsed.error.issues) {
      problems.push(`${issue.path.join('.') || '(root)'}: ${issue.message}`);
    }
  }

  // A command that does not use the AI tier is not held to provider settings it never reads.
  const { providers, missingKeyOrModel } = requireAi
    ? expandProviders(env, requestedProviderNames(env.AI_PROVIDERS), problems)
    : { providers: [], missingKeyOrModel: false };

  if (parsed.success) {
    // A command that searches needs the keywords of the site it runs, from that site's own line. Wellfound has none: its
    // search is the saved search on wellfound.com/jobs.
    // Without the keyword search among NAUKRI_SOURCES (invites and recommended jobs only), no keyword is needed.
    if (requireKeywords && site === 'naukri' && parsed.data.NAUKRI_KEYWORDS.length === 0 && parsed.data.NAUKRI_SOURCES.includes('search')) {
      problems.push('NAUKRI_KEYWORDS: must list at least one keyword (or leave search out of NAUKRI_SOURCES)');
    }
    if (requireKeywords && site === 'indeed' && parsed.data.INDEED_KEYWORDS.length === 0) {
      problems.push('INDEED_KEYWORDS: must list at least one keyword (Indeed no longer takes NAUKRI_KEYWORDS)');
    }
    if (requireKeywords && site === 'linkedin' && parsed.data.LINKEDIN_KEYWORDS.length === 0) {
      problems.push('LINKEDIN_KEYWORDS: must list at least one keyword (LinkedIn jobs are searched by LINKEDIN_KEYWORDS alone)');
    }
    if (requireAi && parsed.data.AI_MATCH_JOBS && requestedProviderNames(env.AI_PROVIDERS).length === 0) {
      problems.push('AI_MATCH_JOBS=true needs an AI provider in AI_PROVIDERS');
    }
    const windowMinutes = minutesOfDay(parsed.data.REFRESH_SCHEDULE_TO) - minutesOfDay(parsed.data.REFRESH_SCHEDULE_FROM);
    if (windowMinutes <= 0) {
      problems.push('REFRESH_SCHEDULE_TO: must be later in the same day than REFRESH_SCHEDULE_FROM (the schedule cannot cross midnight)');
    } else if (parsed.data.REFRESH_SCHEDULE_EVERY_MINUTES > windowMinutes) {
      problems.push(`REFRESH_SCHEDULE_EVERY_MINUTES: must not be more than the ${windowMinutes} minutes from REFRESH_SCHEDULE_FROM to REFRESH_SCHEDULE_TO`);
    }
    if (parsed.data.MIN_DELAY_MS > parsed.data.MAX_DELAY_MS) problems.push('MIN_DELAY_MS must not exceed MAX_DELAY_MS');
    if (parsed.data.EMAIL_MIN_DELAY_MS > parsed.data.EMAIL_MAX_DELAY_MS) problems.push('EMAIL_MIN_DELAY_MS must not exceed EMAIL_MAX_DELAY_MS');
    if (parsed.data.GMAIL_ADDRESS !== undefined && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(parsed.data.GMAIL_ADDRESS)) problems.push('GMAIL_ADDRESS: must be an email address');
    if (parsed.data.WELLFOUND_MIN_DELAY_MS > parsed.data.WELLFOUND_MAX_DELAY_MS) {
      problems.push('WELLFOUND_MIN_DELAY_MS must not exceed WELLFOUND_MAX_DELAY_MS');
    }
    if (parsed.data.WELLFOUND_STEP_DELAY_MIN_MS > parsed.data.WELLFOUND_STEP_DELAY_MAX_MS) {
      problems.push('WELLFOUND_STEP_DELAY_MIN_MS must not exceed WELLFOUND_STEP_DELAY_MAX_MS');
    }
    if (parsed.data.INDEED_STEP_DELAY_MIN_MS > parsed.data.INDEED_STEP_DELAY_MAX_MS) {
      problems.push('INDEED_STEP_DELAY_MIN_MS must not exceed INDEED_STEP_DELAY_MAX_MS');
    }
    if (parsed.data.INDEED_MIN_DELAY_MS > parsed.data.INDEED_MAX_DELAY_MS) {
      problems.push('INDEED_MIN_DELAY_MS must not exceed INDEED_MAX_DELAY_MS');
    }
    // The post search lines are not required here: only `npm run posts` reads them, and it says so itself.
    if (parsed.data.LINKEDIN_APPLY_MIN_DELAY_MS > parsed.data.LINKEDIN_APPLY_MAX_DELAY_MS) {
      problems.push('LINKEDIN_APPLY_MIN_DELAY_MS must not exceed LINKEDIN_APPLY_MAX_DELAY_MS');
    }
    if (parsed.data.LINKEDIN_MIN_DELAY_MS > parsed.data.LINKEDIN_MAX_DELAY_MS) {
      problems.push('LINKEDIN_MIN_DELAY_MS must not exceed LINKEDIN_MAX_DELAY_MS');
    }
    if (parsed.data.LINKEDIN_STEP_DELAY_MIN_MS > parsed.data.LINKEDIN_STEP_DELAY_MAX_MS) {
      problems.push('LINKEDIN_STEP_DELAY_MIN_MS must not exceed LINKEDIN_STEP_DELAY_MAX_MS');
    }
    if (parsed.data.LINKEDIN_COMMENT_GAP_MIN_MS > parsed.data.LINKEDIN_COMMENT_GAP_MAX_MS) {
      problems.push('LINKEDIN_COMMENT_GAP_MIN_MS must not exceed LINKEDIN_COMMENT_GAP_MAX_MS');
    }
    if (parsed.data.NAUKRI_STEP_DELAY_MIN_MS > parsed.data.NAUKRI_STEP_DELAY_MAX_MS) {
      problems.push('NAUKRI_STEP_DELAY_MIN_MS must not exceed NAUKRI_STEP_DELAY_MAX_MS');
    }
    if (parsed.data.WHATSAPP_MIN_DELAY_MS > parsed.data.WHATSAPP_MAX_DELAY_MS) {
      problems.push('WHATSAPP_MIN_DELAY_MS must not exceed WHATSAPP_MAX_DELAY_MS');
    }
    if (parsed.data.WHATSAPP_STEP_DELAY_MIN_MS > parsed.data.WHATSAPP_STEP_DELAY_MAX_MS) {
      problems.push('WHATSAPP_STEP_DELAY_MIN_MS must not exceed WHATSAPP_STEP_DELAY_MAX_MS');
    }
    // The line is named, never its value: it is the owner's own number.
    if (parsed.data.WHATSAPP_TEST_NUMBER !== undefined && !phoneValue(parsed.data.WHATSAPP_TEST_NUMBER)?.startsWith('+')) {
      problems.push('WHATSAPP_TEST_NUMBER: must be a phone number with a country code, such as +91 and ten digits');
    }
  }

  if (!parsed.success || problems.length > 0) {
    throw new ConfigError(problems, missingKeyOrModel ? PROVIDER_LIST_ADVICE : undefined);
  }

  const e = parsed.data;
  return {
    naukri: {
      filters: {
        keywords: e.NAUKRI_KEYWORDS,
        locations: e.NAUKRI_LOCATIONS,
        experienceYears: e.NAUKRI_EXPERIENCE_YEARS,
        salaryMinLpa: e.NAUKRI_SALARY_MIN_LPA,
        jobAgeDays: e.NAUKRI_JOB_AGE_DAYS,
        maxPages: e.NAUKRI_MAX_PAGES,
      },
      excludeTitleKeywords: e.NAUKRI_EXCLUDE_TITLE_KEYWORDS,
      requireTitleKeywords: e.NAUKRI_REQUIRE_TITLE_KEYWORDS,
      excludeCompanies: e.NAUKRI_EXCLUDE_COMPANIES,
      maxApplicationsPerDay: e.NAUKRI_MAX_APPLICATIONS_PER_DAY,
      stepDelayMinMs: e.NAUKRI_STEP_DELAY_MIN_MS,
      stepDelayMaxMs: e.NAUKRI_STEP_DELAY_MAX_MS,
      email: e.NAUKRI_EMAIL,
      password: e.NAUKRI_PASSWORD,
      sources: e.NAUKRI_SOURCES,
      refreshHeadline: e.NAUKRI_REFRESH_HEADLINE,
    },
    indeed: {
      domain: e.INDEED_DOMAIN,
      // Experience and salary stay unset: Indeed's search has no such filters.
      filters: {
        keywords: e.INDEED_KEYWORDS,
        locations: e.INDEED_LOCATIONS,
        jobAgeDays: e.INDEED_JOB_AGE_DAYS,
        maxPages: e.INDEED_MAX_PAGES,
      },
      excludeTitleKeywords: e.INDEED_EXCLUDE_TITLE_KEYWORDS,
      requireTitleKeywords: e.INDEED_REQUIRE_TITLE_KEYWORDS,
      excludeCompanies: e.INDEED_EXCLUDE_COMPANIES,
      listCompanySiteJobs: e.INDEED_LIST_COMPANY_SITE_JOBS,
      dryRun: e.INDEED_DRY_RUN,
      maxApplicationsPerRun: e.INDEED_MAX_APPLICATIONS_PER_RUN,
      maxApplicationsPerDay: e.INDEED_MAX_APPLICATIONS_PER_DAY,
      minDelayMs: e.INDEED_MIN_DELAY_MS,
      maxDelayMs: e.INDEED_MAX_DELAY_MS,
      stepDelayMinMs: e.INDEED_STEP_DELAY_MIN_MS,
      stepDelayMaxMs: e.INDEED_STEP_DELAY_MAX_MS,
      captchaWaitSeconds: e.INDEED_CAPTCHA_WAIT_SECONDS,
    },
    wellfound: wellfoundSettings(e),
    run: {
      maxApplicationsPerRun: e.MAX_APPLICATIONS_PER_RUN,
      maxApplicationsPerCompany: e.MAX_APPLICATIONS_PER_COMPANY,
      headless: e.HEADLESS,
      dryRun: e.DRY_RUN,
      pauseOnUnknownQuestion: e.PAUSE_ON_UNKNOWN_QUESTION,
      guessUnknownAnswers: e.GUESS_UNKNOWN_ANSWERS,
      minDelayMs: e.MIN_DELAY_MS,
      maxDelayMs: e.MAX_DELAY_MS,
      maxConsecutiveFailures: e.MAX_CONSECUTIVE_FAILURES,
      syncAfterRun: e.SYNC_AFTER_RUN,
      openCompanySiteJobs: e.OPEN_COMPANY_SITE_JOBS,
      dataDir: e.DATA_DIR,
      logLevel: e.LOG_LEVEL,
    },
    refresh: {
      sites: e.REFRESH_SITES,
      schedule: { from: e.REFRESH_SCHEDULE_FROM, to: e.REFRESH_SCHEDULE_TO, everyMinutes: e.REFRESH_SCHEDULE_EVERY_MINUTES },
    },
    linkedin: { apply: linkedinApplySettings(e), posts: linkedinPostSettings(e) },
    ai: {
      providers,
      minConfidence: e.AI_MIN_CONFIDENCE,
      guessWhenUnsure: e.AI_GUESS_WHEN_UNSURE,
      matchJobs: e.AI_MATCH_JOBS,
      matchMinScore: e.AI_MATCH_MIN_SCORE,
      matchCompanySiteJobs: e.AI_MATCH_COMPANY_SITE_JOBS,
      matchCompanySiteMaxPerRun: e.AI_MATCH_COMPANY_SITE_MAX_PER_RUN,
      keepDescriptions: e.AI_MATCH_KEEP_DESCRIPTIONS,
      timeoutMs: e.AI_TIMEOUT_MS,
      maxTokens: e.AI_MAX_TOKENS,
      baseCooldownSeconds: e.AI_BASE_COOLDOWN_SECONDS,
      maxCooldownSeconds: e.AI_MAX_COOLDOWN_SECONDS,
    },
    profilePath: e.PROFILE_PATH,
    resumePath: e.RESUME_PATH,
    dashboardPort: e.DASHBOARD_PORT,
    email: {
      address: e.GMAIL_ADDRESS,
      appPassword: e.GMAIL_APP_PASSWORD,
      resumeDir: e.EMAIL_RESUME_DIR,
      maxPerDay: e.EMAIL_MAX_PER_DAY,
      minDelayMs: e.EMAIL_MIN_DELAY_MS,
      maxDelayMs: e.EMAIL_MAX_DELAY_MS,
      templatePath: e.EMAIL_TEMPLATE_PATH,
    },
    whatsapp: {
      attachResume: e.WHATSAPP_ATTACH_RESUME,
      sendFromRuns: e.WHATSAPP_SEND_FROM_RUNS,
      maxPerDay: e.WHATSAPP_MAX_PER_DAY,
      minDelayMs: e.WHATSAPP_MIN_DELAY_MS,
      maxDelayMs: e.WHATSAPP_MAX_DELAY_MS,
      stepDelayMinMs: e.WHATSAPP_STEP_DELAY_MIN_MS,
      stepDelayMaxMs: e.WHATSAPP_STEP_DELAY_MAX_MS,
      ...(e.WHATSAPP_TEST_NUMBER === undefined ? {} : { testNumber: phoneValue(e.WHATSAPP_TEST_NUMBER) }),
    },
  };
}

export function loadConfig(options: ConfigOptions = {}, env: NodeJS.ProcessEnv = process.env): Config {
  loadDotenv({ quiet: true });
  return parseConfig(env, options);
}

/** The settings one run reads: the site's search, its exclusions, and its own dry-run line, caps, and delays. */
export interface SiteRunSettings {
  site: PortalId;
  filters: SearchFilters;
  excludeTitleKeywords: string[];
  requireTitleKeywords: string[];
  excludeCompanies: string[];
  dryRun: boolean;
  maxApplicationsPerRun: number;
  maxApplicationsPerDay: number;
  minDelayMs: number;
  maxDelayMs: number;
}

/**
 * Naukri runs on the shared lines it always had; Indeed, Wellfound, and LinkedIn on their own, each dry whenever DRY_RUN or its own
 * dry-run line (INDEED_DRY_RUN, WELLFOUND_DRY_RUN, LINKEDIN_DRY_RUN) says so.
 */
export function siteRunSettings(config: Config, site: PortalId): SiteRunSettings {
  if (site === 'naukri') {
    const { naukri, run } = config;
    return {
      site,
      filters: naukri.filters,
      excludeTitleKeywords: naukri.excludeTitleKeywords,
      requireTitleKeywords: naukri.requireTitleKeywords,
      excludeCompanies: naukri.excludeCompanies,
      dryRun: run.dryRun,
      maxApplicationsPerRun: run.maxApplicationsPerRun,
      maxApplicationsPerDay: naukri.maxApplicationsPerDay,
      minDelayMs: run.minDelayMs,
      maxDelayMs: run.maxDelayMs,
    };
  }
  if (site === 'indeed') {
    const { indeed } = config;
    return {
      site,
      filters: indeed.filters,
      excludeTitleKeywords: indeed.excludeTitleKeywords,
      requireTitleKeywords: indeed.requireTitleKeywords,
      excludeCompanies: indeed.excludeCompanies,
      dryRun: config.run.dryRun || indeed.dryRun,
      maxApplicationsPerRun: indeed.maxApplicationsPerRun,
      maxApplicationsPerDay: indeed.maxApplicationsPerDay,
      minDelayMs: indeed.minDelayMs,
      maxDelayMs: indeed.maxDelayMs,
    };
  }
  if (site === 'linkedin') {
    const { apply } = config.linkedin;
    return {
      site,
      // The place names are in filters.locations; the portal reads the numbers from config.linkedin.apply.places.
      filters: apply.filters,
      excludeTitleKeywords: apply.excludeTitleKeywords,
      requireTitleKeywords: apply.requireTitleKeywords,
      excludeCompanies: apply.excludeCompanies,
      dryRun: config.run.dryRun || apply.dryRun,
      maxApplicationsPerRun: apply.maxApplicationsPerRun,
      maxApplicationsPerDay: apply.maxApplicationsPerDay,
      minDelayMs: apply.minDelayMs,
      maxDelayMs: apply.maxDelayMs,
    };
  }
  const { wellfound } = config;
  return {
    site,
    // Wellfound's search is the saved search on wellfound.com/jobs, so it has no keywords or places here; its own filters live
    // in config.wellfound.
    filters: { keywords: [], locations: [], jobAgeDays: wellfound.jobAgeDays, maxPages: wellfound.maxPages },
    excludeTitleKeywords: wellfound.excludeTitleKeywords,
    requireTitleKeywords: wellfound.requireTitleKeywords,
    excludeCompanies: wellfound.excludeCompanies,
    dryRun: config.run.dryRun || wellfound.dryRun,
    maxApplicationsPerRun: wellfound.maxApplicationsPerRun,
    maxApplicationsPerDay: wellfound.maxApplicationsPerDay,
    minDelayMs: wellfound.minDelayMs,
    maxDelayMs: wellfound.maxDelayMs,
  };
}
