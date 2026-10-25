import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { ProviderStateStore } from '../ai/provider-state';
import { loadConfig, type Config } from '../config/env';
import { createLogger, type Logger } from '../core/logger';
import { createDashboardServer, type DashboardDeps } from '../dashboard/server';
import { ApplicationStore } from '../storage/application-store';
import { QaStore } from '../storage/qa-store';

// Builds the server's dependencies from the config. It opens no files and no sockets.
export function buildDashboardDeps(config: Config, log: Logger): DashboardDeps {
  const dataDir = config.run.dataDir;
  return {
    applications: new ApplicationStore(join(dataDir, 'applications.jsonl'), log),
    qaStore: new QaStore(join(dataDir, 'qa-log.jsonl'), log),
    providerState: new ProviderStateStore(join(dataDir, 'ai-state.json')),
    publicDir: join(fileURLToPath(new URL('.', import.meta.url)), '..', 'dashboard', 'public'),
    logger: log,
  };
}

export async function run(): Promise<void> {
  const config = loadConfig();
  const log = createLogger(config.run.logLevel);
  const server = createDashboardServer(buildDashboardDeps(config, log));

  // Loopback only: the dashboard has no login, so no other host may reach it.
  await new Promise<void>((resolve) => server.listen(config.dashboardPort, '127.0.0.1', resolve));
  console.log(`Dashboard: http://127.0.0.1:${config.dashboardPort}/  (Ctrl+C to stop)`);
  await new Promise<void>((resolve) => {
    process.once('SIGINT', () => server.close(() => resolve()));
  });
}
