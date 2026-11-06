import type { CommandContext } from '../cli';
import { loadConfig, type Config } from '../config/env';
import { createLogger, type Logger } from '../core/logger';
import { stripTerminalControls } from '../core/terminal-text';
import { syncNaukri } from '../portals/naukri/history';
import { naukriPaths, naukriSyncStores } from '../portals/naukri/naukri-portal';
import { ensureLoggedIn, launchNaukri } from '../portals/naukri/session';
import type { SyncSummary } from '../portals/portal';
import { siteInfo } from '../portals/sites';
import { createTerminalPrompt, waitForEnter } from '../runner/pause';
import { warnIfHeadless } from './headless-warning';

export interface RunSyncOptions {
  /**
   * What the sync does when the saved login has expired and a person has to log in: it is called with the message to show, and
   * the sync goes on when it resolves. The sync command's own is a prompt at the terminal that waits for Enter. The dashboard
   * passes one that rejects, so a sync it started never waits for a key press that nobody may be there to give.
   */
  waitForEnter?: (message: string) => Promise<void>;
}

/**
 * Opens the saved browser, makes sure it is logged in to Naukri (asking, by default at the terminal, when it is not), and
 * pulls Naukri's own status for every application and how the profile is doing. The browser is always closed. Naukri refuses
 * headless browsers, so a window opens for as long as the sync takes.
 */
export async function runSync(config: Config, log: Logger, options: RunSyncOptions = {}): Promise<SyncSummary> {
  warnIfHeadless(config.run.headless, log);
  const { context, page } = await launchNaukri({
    userDataDir: naukriPaths(config.run.dataDir).userDataDir,
    headless: config.run.headless,
  });
  try {
    let ask = options.waitForEnter;
    if (ask === undefined) {
      const prompt = createTerminalPrompt();
      ask = (message) => waitForEnter(message, prompt);
    }
    await ensureLoggedIn(page, { email: config.naukri.email, password: config.naukri.password, waitForEnter: ask, log });
    return await syncNaukri(page, { ...naukriSyncStores(config.run.dataDir, log), log });
  } finally {
    await context.close();
  }
}

/** Text from Naukri on one line, with terminal controls removed, so it cannot move the cursor or break the layout. */
function oneLine(text: string | undefined): string {
  return stripTerminalControls(text ?? 'none').replace(/\s+/g, ' ').trim();
}

/**
 * What a sync found, as lines to show: the counts, then one line for each application whose status changed since the
 * last sync, then whether the profile's performance was recorded.
 */
export function syncSummaryLines(summary: SyncSummary): string[] {
  const { applications, recruiterActions, changed } = summary;
  const head =
    `Naukri knows ${applications} application${applications === 1 ? '' : 's'}; recruiter actions on ${recruiterActions}; ` +
    `${changed.length} status change${changed.length === 1 ? '' : 's'} since the last sync`;
  const lines = [changed.length > 0 ? `${head}:` : head];
  for (const change of changed) {
    lines.push(`  ${oneLine(change.title)} at ${oneLine(change.company)}: ${oneLine(change.from)} -> ${oneLine(change.to)}`);
  }
  lines.push(summary.performance ? 'Profile performance recorded.' : 'Profile performance not recorded (see the warnings above).');
  return lines;
}

/** The sync reads the saved login and the data folder only, so search keywords and AI settings are not required of it. */
export async function run(context: CommandContext): Promise<number> {
  // Only Naukri has statuses to pull until Indeed's own sync is built.
  if (context.portal !== 'naukri') throw new Error(`${siteInfo(context.portal).name} is not built yet.`);
  const config = loadConfig({ requireAi: false, requireKeywords: false });
  const log = createLogger(config.run.logLevel);
  const summary = await runSync(config, log);
  console.log('');
  for (const line of syncSummaryLines(summary)) console.log(line);
  return 0;
}
