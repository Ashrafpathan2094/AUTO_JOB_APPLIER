import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { ProviderStateStore } from '../ai/provider-state';
import { loadConfig, type Config, type ConfigOptions } from '../config/env';
import { createLogger, type Logger } from '../core/logger';
import { createDashboardServer, type DashboardDeps } from '../dashboard/server';
import { AnnotationStore } from '../storage/annotation-store';
import { ApplicationStore } from '../storage/application-store';
import { NaukriStatusStore } from '../storage/naukri-status-store';
import { QaStore } from '../storage/qa-store';
import { RunStore } from '../storage/run-store';

/** The dashboard only reads the data folder, so it starts with no AI settings and no search keywords. */
export const DASHBOARD_CONFIG_OPTIONS: ConfigOptions = { requireAi: false, requireKeywords: false };

/** Loopback only: the dashboard has no login, so no other host may reach it. */
export const DASHBOARD_HOST = '127.0.0.1';

// Builds the server's dependencies from the config. It opens no files and no sockets. The file names are the ones the apply
// command and the sync write (see naukriSyncStores, which is not imported here: it would load the browser library).
export function buildDashboardDeps(config: Config, log: Logger): DashboardDeps {
  const dataDir = config.run.dataDir;
  return {
    applications: new ApplicationStore(join(dataDir, 'applications.jsonl'), log),
    qaStore: new QaStore(join(dataDir, 'qa-log.jsonl'), log),
    statuses: new NaukriStatusStore(join(dataDir, 'naukri-status.jsonl'), log),
    runs: new RunStore(join(dataDir, 'runs.jsonl'), log),
    annotations: new AnnotationStore(join(dataDir, 'annotations.jsonl'), log),
    providerState: new ProviderStateStore(join(dataDir, 'ai-state.json')),
    publicDir: join(fileURLToPath(new URL('.', import.meta.url)), '..', 'dashboard', 'public'),
    dataDir,
    logger: log,
  };
}

/**
 * Listens on the loopback address and resolves with the port the system bound, which differs from `port` when that is 0.
 * A port that is already in use rejects with one line that says what to do.
 */
export function listenOnLoopback(server: Server, port: number): Promise<number> {
  return new Promise<number>((resolve, reject) => {
    const onError = (err: Error) => {
      const busy = (err as NodeJS.ErrnoException).code === 'EADDRINUSE';
      reject(busy ? new Error(`Port ${port} is already in use. Stop the other program or set DASHBOARD_PORT.`) : err);
    };
    server.once('error', onError);
    server.once('listening', () => {
      server.off('error', onError);
      resolve((server.address() as AddressInfo).port);
    });
    server.listen(port, DASHBOARD_HOST);
  });
}

export async function run(): Promise<void> {
  const config = loadConfig(DASHBOARD_CONFIG_OPTIONS);
  const log = createLogger(config.run.logLevel);
  const server = createDashboardServer(buildDashboardDeps(config, log));

  const port = await listenOnLoopback(server, config.dashboardPort);
  console.log(`Dashboard: http://${DASHBOARD_HOST}:${port}/  (Ctrl+C to stop)`);
  await new Promise<void>((resolve) => {
    process.once('SIGINT', () => server.close(() => resolve()));
  });
}
