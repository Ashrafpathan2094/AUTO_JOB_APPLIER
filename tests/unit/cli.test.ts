import { describe, expect, it } from 'vitest';
import { spawnSync } from 'node:child_process';
import { createServer, type AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

function runCli(...args: string[]) {
  return spawnSync(process.execPath, ['--import', 'tsx', 'src/cli.ts', ...args], {
    encoding: 'utf8',
  });
}

function runCliWithEnv(env: NodeJS.ProcessEnv, ...args: string[]) {
  return spawnSync(process.execPath, ['--import', 'tsx', 'src/cli.ts', ...args], {
    encoding: 'utf8',
    env: { ...process.env, ...env },
  });
}

// Runs the CLI with only the variables a child process needs to start, plus the settings given. Nothing else from this
// machine's environment reaches it. A setting given as '' stays set, so a .env file cannot fill it in: dotenv never
// replaces a variable that is already set.
function runCliIsolated(settings: Record<string, string>, ...args: string[]) {
  const system: NodeJS.ProcessEnv = {};
  for (const name of ['PATH', 'SystemRoot', 'TEMP', 'TMP', 'TMPDIR']) {
    const value = process.env[name];
    if (value !== undefined) system[name] = value;
  }
  return spawnSync(process.execPath, ['--import', 'tsx', 'src/cli.ts', ...args], {
    encoding: 'utf8',
    env: { ...system, ...settings },
  });
}

describe('cli', () => {
  it('prints usage and exits with 2 when no command is given', () => {
    const result = runCli();
    expect(result.status).toBe(2);
    expect(result.stderr).toContain('Usage');
  });

  it('lists every registered command in its usage', () => {
    const result = runCli();
    expect(result.stderr).toContain('Commands: apply, check-login, dashboard, test-ai');
  });

  it('exits with the code a command returns: test-ai with AI_PROVIDERS=none prints one line and exits 1', () => {
    // No provider is configured, so nothing is called. test-ai does not search, so it needs no keywords: they are given
    // as an empty value, which no .env file can replace.
    const result = runCliWithEnv({ NAUKRI_KEYWORDS: '', AI_PROVIDERS: 'none' }, 'test-ai');
    expect(result.status).toBe(1);
    expect(result.stderr).not.toContain('NAUKRI_KEYWORDS');
    expect(result.stdout.trim().split(/\r?\n/)).toEqual([expect.stringContaining('No AI providers are configured')]);
    expect(result.stderr).toBe('');
  });

  it('test-ai still needs the settings of a provider it is asked to use, but no search keywords', () => {
    const result = runCliWithEnv({ NAUKRI_KEYWORDS: '', AI_PROVIDERS: 'groq', AI_GROQ_API_KEY: '', AI_GROQ_MODEL: '' }, 'test-ai');
    expect(result.status).toBe(1);
    expect(result.stderr).toContain('AI_GROQ_API_KEY is required');
    expect(result.stderr).not.toContain('NAUKRI_KEYWORDS');
  });

  describe('apply start-up', () => {
    // PROFILE_PATH points at a file that does not exist, so apply stops at loading the profile: nothing is launched or
    // opened, whatever a .env file holds.
    const noProfile = join(tmpdir(), 'jaa-no-such-folder', 'profile.yaml');
    const settings = { NAUKRI_KEYWORDS: 'dev', AI_PROVIDERS: 'none', PROFILE_PATH: noProfile };

    it('warns first that Naukri refuses a headless browser', () => {
      const result = runCliWithEnv({ ...settings, HEADLESS: 'true' }, 'apply');
      expect(result.status).toBe(1);
      expect(result.stderr).toContain('HEADLESS=true: Naukri refuses headless browsers (Access Denied)');
      expect(result.stderr).toContain('Set HEADLESS=false.');
      expect(result.stderr.indexOf('HEADLESS=true')).toBeLessThan(result.stderr.indexOf('cannot read profile'));
    });

    it('does not warn when the browser is visible', () => {
      const result = runCliWithEnv({ ...settings, HEADLESS: 'false' }, 'apply');
      expect(result.status).toBe(1);
      expect(result.stderr).toContain('cannot read profile');
      expect(result.stderr).not.toContain('HEADLESS=true');
    });
  });

  it('prints usage and exits with 2 for an unknown command', () => {
    const result = runCli('bogus');
    expect(result.status).toBe(2);
    expect(result.stderr).toContain('bogus');
  });

  describe('dashboard start-up', () => {
    // No search keywords, and a listed AI provider with no key. The dashboard must start anyway: a command that asked for
    // either would stop with a configuration error instead of the port message below. The settings are set, and empty
    // where "missing" is meant, so no .env file on this machine can supply them.
    const noAiOrSearchSettings = { NAUKRI_KEYWORDS: '', AI_PROVIDERS: 'groq', AI_GROQ_API_KEY: '', AI_GROQ_MODEL: '' };

    it('prints one line and exits 1 when its port is already in use, with no AI or search settings', async () => {
      const busy = createServer();
      await new Promise<void>((resolve) => busy.listen(0, '127.0.0.1', () => resolve()));
      const port = (busy.address() as AddressInfo).port;
      try {
        const result = runCliIsolated({ ...noAiOrSearchSettings, DASHBOARD_PORT: String(port) }, 'dashboard');
        expect(result.status).toBe(1);
        expect(result.stderr.trim().split(/\r?\n/)).toEqual([
          `Port ${port} is already in use. Stop the other program or set DASHBOARD_PORT.`,
        ]);
      } finally {
        await new Promise<void>((resolve) => busy.close(() => resolve()));
      }
    });
  });

  it('prints usage and exits with 2 for an inherited property name', () => {
    const result = runCli('constructor');
    expect(result.status).toBe(2);
    expect(result.stderr).toContain('Usage');
    expect(result.stderr).toContain('constructor');
  });
});
