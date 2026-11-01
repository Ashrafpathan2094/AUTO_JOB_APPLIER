import { config as loadDotenv } from 'dotenv';
import { z } from 'zod';
import type { LogLevel } from '../core/logger';
import type { SearchFilters } from '../core/types';

export const KNOWN_PROVIDER_BASE_URLS: Readonly<Record<string, string>> = {
  groq: 'https://api.groq.com/openai/v1',
  gemini: 'https://generativelanguage.googleapis.com/v1beta/openai',
  openrouter: 'https://openrouter.ai/api/v1',
  cerebras: 'https://api.cerebras.ai/v1',
  mistral: 'https://api.mistral.ai/v1',
  github: 'https://models.github.ai/inference',
  huggingface: 'https://router.huggingface.co/v1',
  nvidia: 'https://integrate.api.nvidia.com/v1',
};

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
    email?: string;
    password?: string;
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
    dataDir: string;
    logLevel: LogLevel;
  };
  ai: {
    providers: AiProviderConfig[];
    minConfidence: number;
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
  /** False for a command that does not search (check-login): NAUKRI_KEYWORDS may be missing. Defaults to true. */
  requireKeywords?: boolean;
}

function createEnvSchema(requirements: { keywords: boolean; aiProviders: boolean }) {
  return z.object({
    NAUKRI_KEYWORDS: requirements.keywords ? csv.refine((v) => v.length > 0, 'must list at least one keyword') : csv,
    NAUKRI_LOCATIONS: csv,
    NAUKRI_EXPERIENCE_YEARS: optionalInt(),
    NAUKRI_SALARY_MIN_LPA: optionalNumber(),
    NAUKRI_JOB_AGE_DAYS: optionalInt(),
    NAUKRI_MAX_PAGES: intOr(3),
    NAUKRI_EXCLUDE_TITLE_KEYWORDS: csv,
    NAUKRI_REQUIRE_TITLE_KEYWORDS: csv,
    NAUKRI_EXCLUDE_COMPANIES: csv,
    NAUKRI_MAX_APPLICATIONS_PER_DAY: intOr(50),
    NAUKRI_EMAIL: optionalString(),
    NAUKRI_PASSWORD: optionalString(),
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
    DATA_DIR: stringOr('./data'),
    LOG_LEVEL: z.preprocess(blankToUndefined, z.enum(['debug', 'info', 'warn', 'error']).default('info')),
    AI_PROVIDERS: z.preprocess(blankToUndefined, z.string().default(DEFAULT_AI_PROVIDERS)).refine(
      (value) => !requirements.aiProviders || isNoProviders(value) || parseProviderNames(value).length > 0,
      'must list at least one provider, or be "none" to turn the AI tier off',
    ),
    AI_MIN_CONFIDENCE: z.preprocess(blankToUndefined, z.coerce.number().min(0).max(1).default(0.6)),
    AI_TIMEOUT_MS: intOr(30000),
    AI_MAX_TOKENS: intOr(1024, 64),
    AI_BASE_COOLDOWN_SECONDS: intOr(60),
    AI_MAX_COOLDOWN_SECONDS: intOr(86400),
    PROFILE_PATH: stringOr('./profile/profile.yaml'),
    RESUME_PATH: stringOr('./profile/resume.txt'),
    DASHBOARD_PORT: intOr(3000),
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
    const apiKey = env[`AI_${key}_API_KEY`]?.trim();
    const model = env[`AI_${key}_MODEL`]?.trim();
    const baseUrl =
      env[`AI_${key}_BASE_URL`]?.trim() ||
      (Object.hasOwn(KNOWN_PROVIDER_BASE_URLS, name) ? KNOWN_PROVIDER_BASE_URLS[name] : undefined);
    if (!apiKey) problems.push(`AI_${key}_API_KEY is required because "${name}" is listed in AI_PROVIDERS`);
    if (!model) problems.push(`AI_${key}_MODEL is required because "${name}" is listed in AI_PROVIDERS`);
    if (!apiKey || !model) missingKeyOrModel = true;
    if (!baseUrl) problems.push(`AI_${key}_BASE_URL is required because "${name}" is not a known provider`);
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

export function parseConfig(env: NodeJS.ProcessEnv, options: ConfigOptions = {}): Config {
  const requireAi = options.requireAi ?? true;
  const requireKeywords = options.requireKeywords ?? true;
  const problems: string[] = [];
  const parsed = createEnvSchema({ keywords: requireKeywords, aiProviders: requireAi }).safeParse(env);
  if (!parsed.success) {
    for (const issue of parsed.error.issues) {
      problems.push(`${issue.path.join('.') || '(root)'}: ${issue.message}`);
    }
  }

  // A command that does not use the AI tier is not held to provider settings it never reads.
  const { providers, missingKeyOrModel } = requireAi
    ? expandProviders(env, requestedProviderNames(env.AI_PROVIDERS), problems)
    : { providers: [], missingKeyOrModel: false };

  if (parsed.success && parsed.data.MIN_DELAY_MS > parsed.data.MAX_DELAY_MS) {
    problems.push('MIN_DELAY_MS must not exceed MAX_DELAY_MS');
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
      email: e.NAUKRI_EMAIL,
      password: e.NAUKRI_PASSWORD,
    },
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
      dataDir: e.DATA_DIR,
      logLevel: e.LOG_LEVEL,
    },
    ai: {
      providers,
      minConfidence: e.AI_MIN_CONFIDENCE,
      timeoutMs: e.AI_TIMEOUT_MS,
      maxTokens: e.AI_MAX_TOKENS,
      baseCooldownSeconds: e.AI_BASE_COOLDOWN_SECONDS,
      maxCooldownSeconds: e.AI_MAX_COOLDOWN_SECONDS,
    },
    profilePath: e.PROFILE_PATH,
    resumePath: e.RESUME_PATH,
    dashboardPort: e.DASHBOARD_PORT,
  };
}

export function loadConfig(options: ConfigOptions = {}, env: NodeJS.ProcessEnv = process.env): Config {
  loadDotenv({ quiet: true });
  return parseConfig(env, options);
}
