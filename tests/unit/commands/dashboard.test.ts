import { existsSync, statSync } from 'node:fs';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import type { Server } from 'node:http';
import { createServer as createNetServer, type AddressInfo, type Server as NetServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  buildDashboardDeps,
  DASHBOARD_CONFIG_OPTIONS,
  DASHBOARD_HOST,
  listenOnLoopback,
} from '../../../src/commands/dashboard';
import { ConfigError, parseConfig } from '../../../src/config/env';
import { createLogger, type LogSink } from '../../../src/core/logger';
import { createDashboardServer } from '../../../src/dashboard/server';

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

function closeServer(server: Server | NetServer): Promise<void> {
  // close() reports an error for a server that never started listening. The callers only need it to be closed.
  return new Promise<void>((resolve) => server.close(() => resolve()));
}

// Takes a loopback port so that the dashboard cannot bind it.
async function occupyLoopbackPort(): Promise<{ port: number; release: () => Promise<void> }> {
  const blocker = createNetServer();
  await new Promise<void>((resolve, reject) => {
    blocker.once('error', reject);
    blocker.listen(0, '127.0.0.1', () => resolve());
  });
  return { port: (blocker.address() as AddressInfo).port, release: () => closeServer(blocker) };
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

describe('dashboard settings', () => {
  it('binds to the loopback address only', () => {
    expect(DASHBOARD_HOST).toBe('127.0.0.1');
  });

  it('starts with no AI settings and no search keywords', () => {
    const config = parseConfig({ DATA_DIR: dir }, DASHBOARD_CONFIG_OPTIONS);
    expect(config.ai.providers).toEqual([]);
    expect(config.naukri.filters.keywords).toEqual([]);
  });

  it('does not check the AI provider names it is given', () => {
    const config = parseConfig({ DATA_DIR: dir, AI_PROVIDERS: 'groq' }, DASHBOARD_CONFIG_OPTIONS);
    expect(config.ai.providers).toEqual([]);
  });

  it('still requires AI settings and keywords from a command that does not set the options', () => {
    expect(() => parseConfig({ DATA_DIR: dir })).toThrow(ConfigError);
  });
});

describe('listenOnLoopback', () => {
  it('binds the loopback address and resolves with the port it actually got', async () => {
    const server = createDashboardServer(buildDashboardDeps(configFor(dir), createLogger('error', silent)));
    try {
      const port = await listenOnLoopback(server, 0);
      expect(port).toBeGreaterThan(0);
      expect(server.address()).toEqual(expect.objectContaining({ address: '127.0.0.1', port }));
    } finally {
      await closeServer(server);
    }
  });

  it('rejects with one clear line when the port is already in use', async () => {
    const busy = await occupyLoopbackPort();
    const server = createDashboardServer(buildDashboardDeps(configFor(dir), createLogger('error', silent)));
    try {
      const error = await listenOnLoopback(server, busy.port).then(
        () => undefined,
        (err: unknown) => err,
      );
      expect(error).toBeInstanceOf(Error);
      expect((error as Error).message).toBe(
        `Port ${busy.port} is already in use. Stop the other program or set DASHBOARD_PORT.`,
      );
    } finally {
      await closeServer(server);
      await busy.release();
    }
  });
});
