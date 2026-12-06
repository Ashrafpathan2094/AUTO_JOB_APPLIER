import type { CommandContext } from '../cli';
import { loadConfig, type Config } from '../config/env';
import { createLogger, type Logger } from '../core/logger';
import { stripTerminalControls } from '../core/terminal-text';
import type { PortalId } from '../core/types';
import { indeedPaths, indeedSyncDeps } from '../portals/indeed/indeed-portal';
import { ensureLoggedIn as ensureIndeedLogin, type CheckCounter } from '../portals/indeed/session';
import { syncIndeed } from '../portals/indeed/status-sync';
import { syncNaukri } from '../portals/naukri/history';
import { naukriPaths, naukriSyncStores } from '../portals/naukri/naukri-portal';
import { ensureLoggedIn, launchNaukri } from '../portals/naukri/session';
import type { SyncSummary } from '../portals/portal';
import { browserProfileDir, siteInfo } from '../portals/sites';
import { ensureLoggedIn as ensureWellfoundLogin } from '../portals/wellfound/session';
import { syncWellfound } from '../portals/wellfound/status-sync';
import { wellfoundPaths, wellfoundSyncDeps } from '../portals/wellfound/wellfound-portal';
import { createTerminalPrompt, waitForEnter } from '../runner/pause';
import { warnIfHeadless } from './headless-warning';

export interface RunSyncOptions {
  /**
   * What the sync does when the saved login has expired, or a check is showing, and a person has to act: it is called with
   * the message to show, and the sync goes on when it resolves. The sync command's own is a prompt at the terminal that waits
   * for Enter. The dashboard passes one that rejects, so a sync it started never waits for a key press that nobody may be
   * there to give.
   */
  waitForEnter?: (message: string) => Promise<void>;
}

/**
 * Opens the site's saved browser, makes sure it is logged in (asking, by default at the terminal, when it is not), and pulls
 * the site's own status for every application: Naukri's from its account API, with how the profile is doing; Indeed's from
 * its My jobs page; Wellfound's from its applications page. The browser is always closed. A window opens for as long as the
 * sync takes.
 */
export async function runSync(config: Config, log: Logger, site: PortalId = 'naukri', options: RunSyncOptions = {}): Promise<SyncSummary> {
  if (!siteInfo(site).syncs) throw new Error(`${siteInfo(site).name} has no sync.`);
  warnIfHeadless(config.run.headless, log);
  const dataDir = config.run.dataDir;
  const { context, page } = await launchNaukri({ userDataDir: syncProfileDir(site, dataDir), headless: config.run.headless });
  try {
    let ask = options.waitForEnter;
    if (ask === undefined) {
      const prompt = createTerminalPrompt();
      ask = (message) => waitForEnter(message, prompt);
    }
    // One branch per site, and no fallback: a site added later does not compile here until its own sync is written.
    switch (site) {
      case 'naukri':
        await ensureLoggedIn(page, { email: config.naukri.email, password: config.naukri.password, waitForEnter: ask, log });
        return await syncNaukri(page, { ...naukriSyncStores(dataDir, log), log });
      case 'indeed': {
        const checks: CheckCounter = { seen: 0 };
        await ensureIndeedLogin(page, { domain: config.indeed.domain, waitForEnter: ask, log, checks });
        return await syncIndeed(page, indeedSyncDeps(dataDir, log), { domain: config.indeed.domain, checks, waitForEnter: ask });
      }
      case 'wellfound': {
        const checks: CheckCounter = { seen: 0 };
        await ensureWellfoundLogin(page, { waitForEnter: ask, log, checks });
        return await syncWellfound(page, wellfoundSyncDeps(dataDir, log), { checks, waitForEnter: ask });
      }
      case 'linkedin':
        // Unreachable: the check at the top of this function refuses a site whose `syncs` is false.
        throw new Error(`${siteInfo(site).name} has no sync.`);
      default: {
        const unbuilt: never = site;
        throw new Error(`no sync is built for ${String(unbuilt)}`);
      }
    }
  } finally {
    await context.close();
  }
}

/** The saved browser profile a site's sync opens, the one its runs use. */
function syncProfileDir(site: PortalId, dataDir: string): string {
  switch (site) {
    case 'naukri':
      return naukriPaths(dataDir).userDataDir;
    case 'indeed':
      return indeedPaths(dataDir).userDataDir;
    case 'wellfound':
      return wellfoundPaths(dataDir).userDataDir;
    case 'linkedin':
      return browserProfileDir(dataDir, 'linkedin');
  }
}

/** Text from a site on one line, with terminal controls removed, so it cannot move the cursor or break the layout. */
function oneLine(text: string | undefined): string {
  return stripTerminalControls(text ?? 'none').replace(/\s+/g, ' ').trim();
}

/**
 * What a sync found, as lines to show: the counts, then one line for each application whose status changed since the
 * last sync, then, for Naukri, whether the profile's performance was recorded (Indeed has no such figures).
 */
export function syncSummaryLines(summary: SyncSummary, site: PortalId = 'naukri'): string[] {
  const { applications, recruiterActions, changed } = summary;
  const head =
    `${siteInfo(site).name} knows ${applications} application${applications === 1 ? '' : 's'}; recruiter actions on ${recruiterActions}; ` +
    `${changed.length} status change${changed.length === 1 ? '' : 's'} since the last sync`;
  const lines = [changed.length > 0 ? `${head}:` : head];
  for (const change of changed) {
    lines.push(`  ${oneLine(change.title)} at ${oneLine(change.company)}: ${oneLine(change.from)} -> ${oneLine(change.to)}`);
  }
  if (site === 'naukri') {
    lines.push(summary.performance ? 'Profile performance recorded.' : 'Profile performance not recorded (see the warnings above).');
  }
  return lines;
}

/**
 * The sync reads the saved login and the data folder only, so search keywords and AI settings are not required of it. A site with
 * no sync (LinkedIn) ends with one line saying so, before any setting is read or any browser opened.
 */
export async function run(context: CommandContext): Promise<number> {
  if (!siteInfo(context.portal).syncs) {
    console.log(`${siteInfo(context.portal).name} has no status sync.`);
    return 0;
  }
  const config = loadConfig({ requireAi: false, requireKeywords: false });
  const log = createLogger(config.run.logLevel);
  const summary = await runSync(config, log, context.portal);
  console.log('');
  for (const line of syncSummaryLines(summary, context.portal)) console.log(line);
  return 0;
}
