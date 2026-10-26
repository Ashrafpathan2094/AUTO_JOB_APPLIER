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
    // No provider is configured, so nothing is called; the explicit AI_PROVIDERS wins over any .env file.
    const result = runCliWithEnv({ NAUKRI_KEYWORDS: 'dev', AI_PROVIDERS: 'none' }, 'test-ai');
    expect(result.status).toBe(1);
    expect(result.stdout.trim().split(/\r?\n/)).toEqual([expect.stringContaining('No AI providers are configured')]);
    expect(result.stderr).toBe('');
  });

  describe('apply start-up', () => {
    // PROFILE_PATH points at a file that does not exist, so apply stops at loading the profile: nothing is launched or
    // opened, whatever a .env file holds.
    const noProfile = join(tmpdir(), 'jaa-no-such-folder', 'profile.yaml');
    const settings = { NAUKRI_KEYWORDS: 'dev', AI_PROVIDERS: 'none', PROFILE_PATH: noProfile };

    it('warns first that a headless run cannot deal with a captcha or a login', () => {
      const result = runCliWithEnv({ ...settings, HEADLESS: 'true' }, 'apply');
      expect(result.status).toBe(1);
      expect(result.stderr).toContain('HEADLESS=true');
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
    it('prints one line and exits 1 when its port is already in use, with no AI or search settings', async () => {
      const busy = createServer();
      await new Promise<void>((resolve) => busy.listen(0, '127.0.0.1', () => resolve()));
      const port = (busy.address() as AddressInfo).port;
      try {
        const result = runCliWithEnv({ DASHBOARD_PORT: String(port) }, 'dashboard');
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
