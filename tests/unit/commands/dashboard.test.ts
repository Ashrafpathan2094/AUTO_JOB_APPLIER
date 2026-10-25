import { existsSync, statSync } from 'node:fs';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { buildDashboardDeps } from '../../../src/commands/dashboard';
import { parseConfig } from '../../../src/config/env';
import { createLogger, type LogSink } from '../../../src/core/logger';

const silent: LogSink = { debug() {}, info() {}, warn() {}, error() {} };

let dir: string;
beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), 'jaa-dashboard-'));
});
afterEach(async () => {
  await rm(dir, { recursive: true, force: true });
});

function configFor(dataDir: string) {
  return parseConfig({
    NAUKRI_KEYWORDS: 'react developer',
    AI_PROVIDERS: 'groq',
    AI_GROQ_API_KEY: 'test-key',
    AI_GROQ_MODEL: 'test-model',
    DATA_DIR: dataDir,
  });
}

describe('buildDashboardDeps', () => {
  it('passes the logger it is given', () => {
    const log = createLogger('info', silent);
    expect(buildDashboardDeps(configFor(dir), log).logger).toBe(log);
  });

  it('reads applications, Q&A, and provider state from the data directory', async () => {
    await writeFile(join(dir, 'applications.jsonl'), '{"marker":"applications"}\n');
    await writeFile(join(dir, 'qa-log.jsonl'), '{"marker":"qa"}\n');
    await writeFile(join(dir, 'ai-state.json'), '{"providers":{"marker":{}}}');
    const deps = buildDashboardDeps(configFor(dir), createLogger('error', silent));
    expect(await deps.applications.readAll()).toEqual([{ marker: 'applications' }]);
    expect(await deps.qaStore.readAll()).toEqual([{ marker: 'qa' }]);
    expect(Object.keys((await deps.providerState.load()).providers)).toEqual(['marker']);
  });

  it('points publicDir at a folder that contains index.html', () => {
    const { publicDir } = buildDashboardDeps(configFor(dir), createLogger('error', silent));
    expect(statSync(publicDir).isDirectory()).toBe(true);
    expect(existsSync(join(publicDir, 'index.html'))).toBe(true);
  });
});
