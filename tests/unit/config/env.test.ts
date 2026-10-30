import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { parse as parseDotenv } from 'dotenv';
import { describe, expect, it } from 'vitest';
import { ConfigError, parseConfig, type ConfigOptions } from '../../../src/config/env';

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
    expect(c.ai.maxTokens).toBe(1024);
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

describe('parseConfig AI_MAX_TOKENS', () => {
  it('gives reasoning models room to think before they answer by default', () => {
    expect(parseConfig(base).ai.maxTokens).toBe(1024);
  });

  it('reads the setting', () => {
    expect(parseConfig({ ...base, AI_MAX_TOKENS: '4096' }).ai.maxTokens).toBe(4096);
  });

  it('takes a blank value as the default', () => {
    expect(parseConfig({ ...base, AI_MAX_TOKENS: '  ' }).ai.maxTokens).toBe(1024);
  });

  it('accepts the lowest budget, 64', () => {
    expect(parseConfig({ ...base, AI_MAX_TOKENS: '64' }).ai.maxTokens).toBe(64);
  });

  it.each(['63', '0', '-1'])('rejects %j, which is below 64', (value) => {
    expect(problemsOf({ ...base, AI_MAX_TOKENS: value })).toEqual([expect.stringContaining('AI_MAX_TOKENS')]);
  });

  it.each(['100.5', 'lots', '1,024'])('rejects %j, which is not a whole number', (value) => {
    expect(problemsOf({ ...base, AI_MAX_TOKENS: value })).toEqual([expect.stringContaining('AI_MAX_TOKENS')]);
  });

  it('is read when the AI settings are not required, so a bad value is still reported', () => {
    expect(parseConfig({ NAUKRI_KEYWORDS: 'dev', AI_MAX_TOKENS: '2048' }, { requireAi: false }).ai.maxTokens).toBe(2048);
    expect(() => parseConfig({ NAUKRI_KEYWORDS: 'dev', AI_MAX_TOKENS: '10' }, { requireAi: false })).toThrowError(/AI_MAX_TOKENS/);
  });
});

describe('parseConfig with AI_PROVIDERS=none', () => {
  it.each(['none', 'NONE', ' none '])('treats %j as no providers and asks for no keys', (value) => {
    const c = parseConfig({ NAUKRI_KEYWORDS: 'dev', AI_PROVIDERS: value });
    expect(c.ai.providers).toEqual([]);
  });

  it('still reads the other AI settings', () => {
    const c = parseConfig({ NAUKRI_KEYWORDS: 'dev', AI_PROVIDERS: 'none', AI_MIN_CONFIDENCE: '0.8' });
    expect(c.ai.minConfidence).toBe(0.8);
  });

  it('keeps rejecting a list without names, and a blank value still means the default list', () => {
    expect(problemsOf({ NAUKRI_KEYWORDS: 'dev', AI_PROVIDERS: ' , ' })).toEqual([expect.stringContaining('AI_PROVIDERS')]);
    expect(problemsOf({ NAUKRI_KEYWORDS: 'dev', AI_PROVIDERS: '' })).toEqual(
      expect.arrayContaining([expect.stringContaining('AI_GROQ_API_KEY')]),
    );
  });
});

describe('parseConfig without AI settings', () => {
  it('parses a config with only NAUKRI_KEYWORDS and has no providers when requireAi is false', () => {
    const c = parseConfig({ NAUKRI_KEYWORDS: 'dev' }, { requireAi: false });
    expect(c.ai.providers).toEqual([]);
    expect(c.naukri.filters.keywords).toEqual(['dev']);
  });

  it('still reports the missing AI settings by default', () => {
    expect(problemsOf({ NAUKRI_KEYWORDS: 'dev' })).toEqual(
      expect.arrayContaining([expect.stringContaining('AI_GROQ_API_KEY'), expect.stringContaining('AI_GROQ_MODEL')]),
    );
  });

  it('ignores listed providers when requireAi is false, complete or not', () => {
    expect(parseConfig({ NAUKRI_KEYWORDS: 'dev', AI_PROVIDERS: 'groq,custom' }, { requireAi: false }).ai.providers).toEqual([]);
    expect(parseConfig(base, { requireAi: false }).ai.providers).toEqual([]);
  });

  it('does not ask for a provider list either when requireAi is false', () => {
    expect(parseConfig({ NAUKRI_KEYWORDS: 'dev', AI_PROVIDERS: ' , ' }, { requireAi: false }).ai.providers).toEqual([]);
  });
});

describe('parseConfig without search settings', () => {
  it('needs neither keywords nor AI settings when both requirements are relaxed', () => {
    const c = parseConfig({}, { requireAi: false, requireKeywords: false });
    expect(c.naukri.filters.keywords).toEqual([]);
    expect(c.ai.providers).toEqual([]);
    expect(c.run.dataDir).toBe('./data');
  });

  it('still needs NAUKRI_KEYWORDS when only requireAi is false', () => {
    expect(() => parseConfig({}, { requireAi: false })).toThrowError(/NAUKRI_KEYWORDS/);
  });

  it('still needs AI settings when only requireKeywords is false', () => {
    const problems: string[] = [];
    try {
      parseConfig({}, { requireKeywords: false });
    } catch (err) {
      if (err instanceof ConfigError) problems.push(...err.problems);
    }
    expect(problems).toEqual(expect.arrayContaining([expect.stringContaining('AI_GROQ_API_KEY')]));
    expect(problems).not.toEqual(expect.arrayContaining([expect.stringContaining('NAUKRI_KEYWORDS')]));
  });

  it('still reports malformed values when the requirements are relaxed', () => {
    expect(() => parseConfig({ MAX_APPLICATIONS_PER_RUN: 'ten' }, { requireAi: false, requireKeywords: false })).toThrowError(
      /MAX_APPLICATIONS_PER_RUN/,
    );
  });
});

describe('parseConfig advice on provider settings', () => {
  const ADVICE = 'List in AI_PROVIDERS only the providers whose keys you have, or set AI_PROVIDERS=none.';

  function messageOf(env: NodeJS.ProcessEnv, options: ConfigOptions = {}): string {
    try {
      parseConfig(env, options);
    } catch (err) {
      if (err instanceof ConfigError) return err.message;
      throw err;
    }
    throw new Error('expected a ConfigError');
  }
  const linesOf = (message: string) => message.split('\n');

  it('ends the error with the advice when a listed provider has no key', () => {
    const message = messageOf({ ...base, AI_PROVIDERS: 'groq,cerebras' });
    expect(message).toContain('AI_CEREBRAS_API_KEY is required because "cerebras" is listed in AI_PROVIDERS');
    expect(linesOf(message).at(-1)).toBe(ADVICE);
  });

  it('ends the error with the advice when a listed provider has no model', () => {
    const message = messageOf({ ...base, AI_PROVIDERS: 'groq,gemini', AI_GEMINI_API_KEY: 'g-key' });
    expect(message).toContain('AI_GEMINI_MODEL is required because "gemini" is listed in AI_PROVIDERS');
    expect(linesOf(message).at(-1)).toBe(ADVICE);
  });

  it('gives the advice once, however many providers lack their settings', () => {
    const message = messageOf({ NAUKRI_KEYWORDS: 'dev', AI_PROVIDERS: 'groq,gemini,openrouter,cerebras' });
    expect(linesOf(message).filter((line) => line === ADVICE)).toHaveLength(1);
    expect(message.split(ADVICE)).toHaveLength(2);
  });

  it('puts the advice after every problem, the ones about other settings included', () => {
    const message = messageOf({ NAUKRI_KEYWORDS: '', AI_PROVIDERS: 'cerebras', MAX_APPLICATIONS_PER_RUN: 'ten' });
    const lines = linesOf(message);
    expect(lines[0]).toBe('Invalid configuration:');
    expect(lines.at(-1)).toBe(ADVICE);
    const problemLines = lines.slice(1, -1);
    expect(problemLines.every((line) => line.startsWith('- '))).toBe(true);
    expect(problemLines).toEqual(
      expect.arrayContaining([
        expect.stringContaining('NAUKRI_KEYWORDS'),
        expect.stringContaining('MAX_APPLICATIONS_PER_RUN'),
        expect.stringContaining('AI_CEREBRAS_API_KEY'),
        expect.stringContaining('AI_CEREBRAS_MODEL'),
      ]),
    );
  });

  it('keeps the advice out of the list of problems', () => {
    expect(problemsOf({ ...base, AI_PROVIDERS: 'groq,cerebras' })).toEqual([
      'AI_CEREBRAS_API_KEY is required because "cerebras" is listed in AI_PROVIDERS',
      'AI_CEREBRAS_MODEL is required because "cerebras" is listed in AI_PROVIDERS',
    ]);
  });

  it('is left out when only a base url is missing', () => {
    const message = messageOf({ ...base, AI_PROVIDERS: 'my-proxy', AI_MY_PROXY_API_KEY: 'k', AI_MY_PROXY_MODEL: 'm' });
    expect(message).toContain('AI_MY_PROXY_BASE_URL');
    expect(message).not.toContain(ADVICE);
  });

  it('is left out when the provider settings are complete', () => {
    const message = messageOf({ ...base, LOG_LEVEL: 'loud' });
    expect(message).toContain('LOG_LEVEL');
    expect(message).not.toContain(ADVICE);
  });

  it('is left out of the error about a provider list with no names', () => {
    const message = messageOf({ ...base, AI_PROVIDERS: ' , ' });
    expect(message).toContain('AI_PROVIDERS');
    expect(message).not.toContain(ADVICE);
  });

  it('is left out when the AI settings are not required, whatever else is wrong', () => {
    const message = messageOf({ AI_PROVIDERS: 'groq' }, { requireAi: false });
    expect(message).toContain('NAUKRI_KEYWORDS');
    expect(message).not.toContain(ADVICE);
  });
});

describe('the example settings file', () => {
  const example = parseDotenv(readFileSync(join(process.cwd(), '.env.example')));

  it('lists only groq, with a model Groq gave an account, so a new account starts with one provider', () => {
    expect(example.AI_PROVIDERS).toBe('groq');
    expect(example.AI_GROQ_MODEL).toBe('openai/gpt-oss-120b');
  });

  it('works once the Groq key is filled in', () => {
    const config = parseConfig({ ...example, AI_GROQ_API_KEY: 'test-key' });
    expect(config.ai.providers).toEqual([
      { name: 'groq', apiKey: 'test-key', model: 'openai/gpt-oss-120b', baseUrl: 'https://api.groq.com/openai/v1' },
    ]);
    expect(config.ai.maxTokens).toBe(1024);
  });

  it('asks for the Groq key, and says what to do, while it is empty', () => {
    expect(example.AI_GROQ_API_KEY).toBe('');
    expect(() => parseConfig(example)).toThrowError(/AI_GROQ_API_KEY is required[\s\S]*\nList in AI_PROVIDERS only the providers whose keys you have, or set AI_PROVIDERS=none\.$/);
  });

  it('keeps a model for every other provider it names, so one can be added by filling in its key', () => {
    for (const name of ['GEMINI', 'OPENROUTER', 'CEREBRAS']) {
      expect(example[`AI_${name}_MODEL`], name).toBeTruthy();
      expect(example[`AI_${name}_API_KEY`], name).toBe('');
    }
  });
});
