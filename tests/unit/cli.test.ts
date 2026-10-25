import { describe, expect, it } from 'vitest';
import { spawnSync } from 'node:child_process';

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
    expect(result.stderr).toContain('Commands: apply, check-login, test-ai');
  });

  it('exits with the code a command returns: test-ai with AI_PROVIDERS=none prints one line and exits 1', () => {
    // No provider is configured, so nothing is called; the explicit AI_PROVIDERS wins over any .env file.
    const result = runCliWithEnv({ NAUKRI_KEYWORDS: 'dev', AI_PROVIDERS: 'none' }, 'test-ai');
    expect(result.status).toBe(1);
    expect(result.stdout.trim().split(/\r?\n/)).toEqual([expect.stringContaining('No AI providers are configured')]);
    expect(result.stderr).toBe('');
  });

  it('prints usage and exits with 2 for an unknown command', () => {
    const result = runCli('bogus');
    expect(result.status).toBe(2);
    expect(result.stderr).toContain('bogus');
  });

  it('prints usage and exits with 2 for an inherited property name', () => {
    const result = runCli('constructor');
    expect(result.status).toBe(2);
    expect(result.stderr).toContain('Usage');
    expect(result.stderr).toContain('constructor');
  });
});
