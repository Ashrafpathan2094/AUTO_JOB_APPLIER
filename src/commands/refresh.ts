import { open } from 'node:fs/promises';
import { join } from 'node:path';
import type { CommandContext } from '../cli';
import { loadConfig, type Config } from '../config/env';
import { describeFailure } from '../core/failure-text';
import { createLogger, type Logger } from '../core/logger';
import { stripTerminalControls } from '../core/terminal-text';
import type { PortalId } from '../core/types';
import { SessionLostError as IndeedSessionLostError } from '../portals/indeed/page-state';
import { refreshIndeedProfile } from '../portals/indeed/profile-refresh';
import { recordNaukriPerformance } from '../portals/naukri/history';
import { AccessDeniedError, SessionLostError as NaukriSessionLostError } from '../portals/naukri/page-state';
import { refreshNaukriProfile } from '../portals/naukri/profile-refresh';
import { launchNaukri } from '../portals/naukri/session';
import { browserProfileDir, indiaDay, siteInfo } from '../portals/sites';
import { refreshWellfoundProfile } from '../portals/wellfound/profile-refresh';
import { stepPace } from '../runner/delays';
import { isFresh, readHeartbeat, runStatePath } from '../runner/heartbeat';
import { PerformanceStore } from '../storage/performance-store';
import { createProfileRefreshStore, type ProfileRefreshRecord } from '../storage/profile-refresh-store';
import { warnIfHeadless } from './headless-warning';

/**
 * A launch that fails because the saved browser profile is open in another Chrome (a run, a sync, or `npm run browser`). Seen
 * on Windows on 2026-11-15: "Opening in existing browser session. This usually means that the profile is already in use by
 * another instance of Chromium." The whole message is tested, not only its first line.
 */
const PROFILE_IN_USE = /already in use|existing browser session|ProcessSingleton|SingletonLock|profile.*in use/i;

/**
 * True when a Chrome holds the saved profile. On Windows, Chrome keeps the profile's `lockfile` open with no sharing while it
 * runs: opening it fails with EBUSY then, and the file is gone once Chrome closes (both seen 2026-11-15). Elsewhere Chrome
 * keeps no such file, and the launch's own error says so instead.
 */
async function profileInUse(userDataDir: string): Promise<boolean> {
  try {
    const handle = await open(join(userDataDir, 'lockfile'), 'r+');
    await handle.close();
    return false;
  } catch (err) {
    const code = (err as NodeJS.ErrnoException).code;
    return code === 'EBUSY' || code === 'EPERM' || code === 'EACCES';
  }
}

/** What a refresh needs from outside, so the command's own wiring is the only place that reaches the real browser and clock. */
export interface RefreshDeps {
  config: Config;
  log: Logger;
  now?: () => Date;
  launch?: typeof launchNaukri;
}

/** The record of a site that was never opened. */
function notOpened(site: PortalId, result: ProfileRefreshRecord['result'], detail: string, now: () => Date): ProfileRefreshRecord {
  return { at: now().toISOString(), site, result, detail };
}

/** Records a Naukri profile-performance snapshot unless one was recorded already today, India time. */
async function performanceOncePerDay(page: Parameters<typeof recordNaukriPerformance>[0], deps: RefreshDeps, now: () => Date): Promise<boolean> {
  const performance = new PerformanceStore(join(deps.config.run.dataDir, 'naukri-performance.jsonl'), deps.log);
  const latest = (await performance.readAll()).at(-1);
  if (latest && indiaDay(latest.syncedAt) === indiaDay(now().toISOString())) return false;
  return recordNaukriPerformance(page, { performance, log: deps.log, now });
}

/**
 * Refreshes one site's profile in its own saved browser, never waiting for a person: a site whose run is going is left as
 * `busy`, an expired login is `login_needed`, and a check is `check_shown`. The browser is always closed.
 */
export async function refreshSite(site: PortalId, deps: RefreshDeps): Promise<ProfileRefreshRecord> {
  const { config, log } = deps;
  const now = deps.now ?? (() => new Date());
  const name = siteInfo(site).name;
  const dataDir = config.run.dataDir;
  const beat = await readHeartbeat(runStatePath(dataDir, site));
  if (beat && isFresh(beat, now())) return notOpened(site, 'busy', `a ${name} run is going (${beat.runId}), so its browser is in use`, now);

  const userDataDir = browserProfileDir(dataDir, site);
  if (await profileInUse(userDataDir)) return notOpened(site, 'busy', `${name}'s saved browser is open elsewhere`, now);
  let opened: Awaited<ReturnType<typeof launchNaukri>>;
  try {
    opened = await (deps.launch ?? launchNaukri)({ userDataDir, headless: config.run.headless });
  } catch (err) {
    if (PROFILE_IN_USE.test(err instanceof Error ? err.message : String(err))) return notOpened(site, 'busy', `${name}'s saved browser is open elsewhere`, now);
    return notOpened(site, 'failed', `could not open the browser: ${describeFailure(err)}`, now);
  }
  const { context, page } = opened;
  const record = (fields: Omit<ProfileRefreshRecord, 'at' | 'site'>): ProfileRefreshRecord => ({ at: now().toISOString(), site, ...fields });
  try {
    switch (site) {
      case 'naukri': {
        const outcome = await refreshNaukriProfile(page, {
          changeHeadline: config.naukri.refreshHeadline,
          log,
          now,
          captureDir: join(dataDir, 'refresh-captures'),
          pace: stepPace(config.naukri),
        });
        if (outcome.result !== 'failed') {
          try {
            outcome.facts.performanceRecorded = await performanceOncePerDay(page, deps, now);
          } catch (err) {
            if (err instanceof NaukriSessionLostError || err instanceof AccessDeniedError) throw err;
            log.warn(`refresh: could not record Naukri's profile performance (${describeFailure(err)})`);
          }
        }
        return record({ result: outcome.result, ...(outcome.detail ? { detail: outcome.detail } : {}), naukri: outcome.facts });
      }
      case 'indeed': {
        const outcome = await refreshIndeedProfile(page, { domain: config.indeed.domain, log });
        return record({ result: outcome.result, ...(outcome.detail ? { detail: outcome.detail } : {}), indeed: outcome.facts });
      }
      case 'wellfound': {
        const outcome = await refreshWellfoundProfile(page, { log });
        return record({ result: outcome.result, ...(outcome.detail ? { detail: outcome.detail } : {}), wellfound: outcome.facts });
      }
      case 'linkedin':
        // Unreachable: `refresh` refuses LinkedIn before any site is opened.
        throw new Error(`${name} has no profile refresh.`);
      default: {
        const unbuilt: never = site;
        throw new Error(`no refresh is built for ${String(unbuilt)}`);
      }
    }
  } catch (err) {
    if (err instanceof NaukriSessionLostError) {
      return err.kind === 'captcha' ? record({ result: 'check_shown', detail: 'Naukri is showing a captcha' }) : record({ result: 'login_needed' });
    }
    if (err instanceof IndeedSessionLostError) return err.kind === 'check' ? record({ result: 'check_shown', detail: `${name} is showing a check` }) : record({ result: 'login_needed' });
    if (err instanceof AccessDeniedError) return record({ result: 'failed', detail: 'Naukri refused the browser (Access Denied); keep HEADLESS=false' });
    return record({ result: 'failed', detail: describeFailure(err) });
  } finally {
    await context.close().catch(() => undefined);
  }
}

/** The command that puts a site's login right, for a record that needs one. */
function loginCommand(site: PortalId): string {
  return site === 'naukri' ? 'npm run check-login' : `npm run check-login:${site}`;
}

/** An ISO time as India's clock shows it, `YYYY-MM-DD HH:MM IST`, the way Naukri's own times read. */
function indiaTime(iso: string): string {
  const ms = Date.parse(iso);
  if (Number.isNaN(ms)) return iso;
  return `${new Date(ms + (5 * 60 + 30) * 60 * 1000).toISOString().slice(0, 16).replace('T', ' ')} IST`;
}

/** One line for the terminal and the refresh log, without personal values. */
export function refreshLine(record: ProfileRefreshRecord): string {
  const name = siteInfo(record.site).name;
  const parts: string[] = [];
  if (record.naukri) {
    const { modifiedAfter, modifiedBefore, headline, searchAppearances, performanceRecorded, profileLayout } = record.naukri;
    // Naukri serves two layouts of the profile page; the line says which one the refresh met, so a failure on one can be told apart.
    if (profileLayout) parts.push(`on Naukri's ${profileLayout === 'new' ? 'new' : 'old'} profile page`);
    if (headline && headline !== 'not_changed') parts.push(`headline ${headline.replace(/_/g, ' ')}`);
    if (modifiedAfter ?? modifiedBefore) parts.push(`profile last changed ${modifiedAfter ?? modifiedBefore}`);
    if (searchAppearances !== undefined) parts.push(`${searchAppearances} search appearances shown`);
    if (performanceRecorded) parts.push("today's search figures recorded");
  }
  if (record.indeed?.sourcingStatus) parts.push(`sourcing status: ${record.indeed.sourcingStatus}`);
  if (record.wellfound) {
    const { status, lastActive, pendingProfileSteps } = record.wellfound;
    if (status) parts.push(`status: ${status}`);
    if (lastActive) parts.push(`Wellfound last recorded you active at ${indiaTime(lastActive)}`);
    if (pendingProfileSteps) parts.push(`${pendingProfileSteps} profile step${pendingProfileSteps === 1 ? '' : 's'} pending`);
  }
  if (record.detail) parts.push(record.detail);
  if (record.result === 'login_needed') parts.push(`log in with ${loginCommand(record.site)}`);
  return stripTerminalControls(`${name}: ${record.result.replace(/_/g, ' ')}${parts.length > 0 ? ` (${parts.join('; ')})` : ''}`);
}

/**
 * `npm run refresh` covers the sites in REFRESH_SITES (Naukri, Indeed, and Wellfound by default; LinkedIn has no refresh), one after
 * the other; `--portal <site>` covers one, and `--portal linkedin` is refused with one line and exit code 2. It needs no AI and no
 * search keywords. It exits 1 when any site needs the owner or failed, so a scheduled task shows it.
 */
export async function run(context: CommandContext): Promise<number> {
  if (context.portalGiven && context.portal === 'linkedin') {
    console.error('LinkedIn has no profile refresh. Sites: naukri, indeed, wellfound.');
    return 2;
  }
  const config = loadConfig({ requireAi: false, requireKeywords: false });
  const log = createLogger(config.run.logLevel);
  warnIfHeadless(config.run.headless, log);
  const sites = context.portalGiven ? [context.portal] : config.refresh.sites;
  const store = createProfileRefreshStore(config.run.dataDir, log);
  console.log(`Profile refresh ${new Date().toISOString()}: ${sites.map((site) => siteInfo(site).name).join(', ')}`);
  let needsYou = 0;
  for (const site of sites) {
    const record = await refreshSite(site, { config, log });
    try {
      await store.append(record);
    } catch (err) {
      log.warn(`refresh: could not write ${record.site}'s record (${describeFailure(err)})`);
    }
    console.log(refreshLine(record));
    if (!['refreshed', 'visited', 'busy'].includes(record.result)) needsYou += 1;
  }
  return needsYou > 0 ? 1 : 0;
}
