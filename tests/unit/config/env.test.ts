import { describe, expect, it } from 'vitest';
import { ConfigError, parseConfig } from '../../../src/config/env';

const base = {
  NAUKRI_KEYWORDS: 'react developer',
  AI_PROVIDERS: 'groq',
  AI_GROQ_API_KEY: 'test-key',
  AI_GROQ_MODEL: 'test-model',
};

function problemsOf(env: NodeJS.ProcessEnv): string[] {
  try {
    parseConfig(env);
  } catch (err) {
    if (err instanceof ConfigError) return err.problems;
    throw err;
  }
  throw new Error('expected a ConfigError');
}

describe('parseConfig', () => {
  it('applies defaults', () => {
    const c = parseConfig(base);
    expect(c.run.maxApplicationsPerRun).toBe(20);
    expect(c.run.headless).toBe(false);
    expect(c.run.dryRun).toBe(false);
    expect(c.run.pauseOnUnknownQuestion).toBe(true);
    expect(c.run.minDelayMs).toBe(4000);
    expect(c.run.maxDelayMs).toBe(12000);
    expect(c.run.maxConsecutiveFailures).toBe(5);
    expect(c.run.dataDir).toBe('./data');
    expect(c.run.logLevel).toBe('info');
    expect(c.naukri.filters.maxPages).toBe(3);
    expect(c.ai.minConfidence).toBe(0.6);
    expect(c.ai.timeoutMs).toBe(30000);
    expect(c.ai.baseCooldownSeconds).toBe(60);
    expect(c.ai.maxCooldownSeconds).toBe(86400);
    expect(c.profilePath).toBe('./profile/profile.yaml');
    expect(c.resumePath).toBeUndefined();
    expect(c.dashboardPort).toBe(3000);
  });

  it('rejects a fractional number of experience years', () => {
    expect(problemsOf({ ...base, NAUKRI_EXPERIENCE_YEARS: '1.5' })).toEqual([
      expect.stringContaining('NAUKRI_EXPERIENCE_YEARS'),
    ]);
  });

  it('rejects a negative job age filter', () => {
    expect(problemsOf({ ...base, NAUKRI_JOB_AGE_DAYS: '-1' })).toEqual([expect.stringContaining('NAUKRI_JOB_AGE_DAYS')]);
  });

  it('rejects a minimum confidence outside the range 0 to 1', () => {
    expect(problemsOf({ ...base, AI_MIN_CONFIDENCE: '60' })).toEqual([expect.stringContaining('AI_MIN_CONFIDENCE')]);
  });

  it('splits comma-separated lists and trims entries', () => {
    const c = parseConfig({ ...base, NAUKRI_KEYWORDS: ' react , node ,', NAUKRI_LOCATIONS: 'Bengaluru, Remote' });
    expect(c.naukri.filters.keywords).toEqual(['react', 'node']);
    expect(c.naukri.filters.locations).toEqual(['Bengaluru', 'Remote']);
  });

  it('parses numbers and booleans', () => {
    const c = parseConfig({ ...base, NAUKRI_EXPERIENCE_YEARS: '2', NAUKRI_SALARY_MIN_LPA: '6.5', HEADLESS: 'true', DRY_RUN: 'true' });
    expect(c.naukri.filters.experienceYears).toBe(2);
    expect(c.naukri.filters.salaryMinLpa).toBe(6.5);
    expect(c.run.headless).toBe(true);
    expect(c.run.dryRun).toBe(true);
  });

  it('treats blank values as unset', () => {
    const c = parseConfig({ ...base, NAUKRI_EXPERIENCE_YEARS: '', HEADLESS: '', NAUKRI_EMAIL: '  ' });
    expect(c.naukri.filters.experienceYears).toBeUndefined();
    expect(c.run.headless).toBe(false);
    expect(c.naukri.email).toBeUndefined();
  });

  it('expands providers in order with known base urls', () => {
    const c = parseConfig({ ...base, AI_PROVIDERS: 'groq, Gemini', AI_GEMINI_API_KEY: 'g-key', AI_GEMINI_MODEL: 'gemini-x' });
    expect(c.ai.providers).toEqual([
      { name: 'groq', apiKey: 'test-key', model: 'test-model', baseUrl: 'https://api.groq.com/openai/v1' },
      { name: 'gemini', apiKey: 'g-key', model: 'gemini-x', baseUrl: 'https://generativelanguage.googleapis.com/v1beta/openai' },
    ]);
  });

  it('accepts an unknown provider when its base url is given', () => {
    const c = parseConfig({
      ...base,
      AI_PROVIDERS: 'my-proxy',
      AI_MY_PROXY_API_KEY: 'k',
      AI_MY_PROXY_MODEL: 'm',
      AI_MY_PROXY_BASE_URL: 'http://localhost:8080/v1',
    });
    expect(c.ai.providers).toEqual([{ name: 'my-proxy', apiKey: 'k', model: 'm', baseUrl: 'http://localhost:8080/v1' }]);
  });

  it('reports every problem at once', () => {
    const problems = problemsOf({ NAUKRI_KEYWORDS: '', AI_PROVIDERS: 'groq,custom', MAX_APPLICATIONS_PER_RUN: 'ten' });
    expect(problems).toEqual(
      expect.arrayContaining([
        expect.stringContaining('NAUKRI_KEYWORDS'),
        expect.stringContaining('MAX_APPLICATIONS_PER_RUN'),
        expect.stringContaining('AI_GROQ_API_KEY'),
        expect.stringContaining('AI_GROQ_MODEL'),
        expect.stringContaining('AI_CUSTOM_BASE_URL'),
      ]),
    );
  });

  it('rejects a minimum delay above the maximum', () => {
    expect(problemsOf({ ...base, MIN_DELAY_MS: '5000', MAX_DELAY_MS: '1000' })).toEqual([
      expect.stringContaining('MIN_DELAY_MS'),
    ]);
  });

  it('rejects an empty provider list', () => {
    expect(problemsOf({ ...base, AI_PROVIDERS: ' , ' })).toEqual([expect.stringContaining('AI_PROVIDERS')]);
  });

  it('treats a blank provider list as the default list', () => {
    const problems = problemsOf({ NAUKRI_KEYWORDS: 'dev', AI_PROVIDERS: '   ' });
    expect(problems).toEqual(expect.arrayContaining([expect.stringContaining('AI_GROQ_API_KEY')]));
  });

  it('does not treat inherited object keys as known providers', () => {
    const problems = problemsOf({
      NAUKRI_KEYWORDS: 'dev',
      AI_PROVIDERS: 'constructor',
      AI_CONSTRUCTOR_API_KEY: 'k',
      AI_CONSTRUCTOR_MODEL: 'm',
    });
    expect(problems).toEqual(expect.arrayContaining([expect.stringContaining('AI_CONSTRUCTOR_BASE_URL')]));
  });

  it('puts every problem into the error message', () => {
    expect(() => parseConfig({ ...base, LOG_LEVEL: 'loud' })).toThrowError(/LOG_LEVEL/);
  });
});
