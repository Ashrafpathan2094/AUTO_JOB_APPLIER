import type { CommandContext } from '../cli';
import { loadConfig, type Config } from '../config/env';
import { createLogger, type Logger } from '../core/logger';
import type { PortalId } from '../core/types';
import { LINKEDIN_PROFILE_DIR } from '../portals/linkedin/selectors';
import { ensureLoggedIn as ensureLinkedInLogin, probeSession as probeLinkedIn } from '../portals/linkedin/session';
import { indeedPaths } from '../portals/indeed/indeed-portal';
import { checkSession, ensureLoggedIn as ensureIndeedLogin, type CheckCounter } from '../portals/indeed/session';
import { naukriPaths } from '../portals/naukri/naukri-portal';
import { ensureLoggedIn, launchNaukri, probeSession } from '../portals/naukri/session';
import { browserProfileDir, siteInfo } from '../portals/sites';
import { checkSession as checkWellfoundSession, ensureLoggedIn as ensureWellfoundLogin } from '../portals/wellfound/session';
import { createTerminalPrompt, waitForEnter } from '../runner/pause';
import { warnIfHeadless } from './headless-warning';

export interface CheckLoginDeps {
  config: Config;
  log: Logger;
  waitForEnter: (message: string) => Promise<void>;
  out: (line: string) => void;
  /** Which site's saved login to check. Defaults to Naukri. */
  site?: PortalId;
  /** Set to `linkedin` to check LinkedIn's saved login instead of a site's: it is decided before any site is looked at. */
  source?: 'linkedin';
  /** Replaces LinkedIn's session check; checks use it, the tool leaves it undefined. */
  linkedinProbe?: () => Promise<boolean>;
  /** Opens the browser. Defaults to launchNaukri (the one launcher every site uses); tests replace it. */
  launch?: typeof launchNaukri;
}

const LOGGED_IN_LINE = 'Logged in. The session is saved in the browser profile for future runs.';

/**
 * Opens the site's saved browser profile and checks its session, asking for a login when there is none. The browser is
 * always closed. Naukri's login can be scripted from NAUKRI_EMAIL and NAUKRI_PASSWORD; Indeed's and Wellfound's are always the person's.
 */
export async function checkLogin(deps: CheckLoginDeps): Promise<void> {
  const { config, log, out } = deps;
  if (deps.source === 'linkedin') return checkLinkedInLogin(deps);
  const site = deps.site ?? 'naukri';
  const name = siteInfo(site).name;
  warnIfHeadless(config.run.headless, log);
  const launch = deps.launch ?? launchNaukri;
  const userDataDir =
    site === 'indeed'
      ? indeedPaths(config.run.dataDir).userDataDir
      : site === 'wellfound'
        ? browserProfileDir(config.run.dataDir, 'wellfound')
        : naukriPaths(config.run.dataDir).userDataDir;
  const { context, page } = await launch({ userDataDir, headless: config.run.headless });
  try {
    if (site === 'wellfound') {
      // Wellfound's login is always the person's, as Indeed's is.
      const options = { waitForEnter: deps.waitForEnter, log, checks: { seen: 0 } };
      if (await checkWellfoundSession(page, options)) {
        out(`${name} session is valid.`);
        return;
      }
      out(`No ${name} session yet.`);
      await ensureWellfoundLogin(page, options);
      out(LOGGED_IN_LINE);
      return;
    }
    if (site === 'indeed') {
      const checks: CheckCounter = { seen: 0 };
      const options = { domain: config.indeed.domain, waitForEnter: deps.waitForEnter, log, checks };
      if (await checkSession(page, options)) {
        out(`${name} session is valid.`);
        return;
      }
      out(`No ${name} session yet.`);
      await ensureIndeedLogin(page, options);
      out(LOGGED_IN_LINE);
      return;
    }
    if (await probeSession(page, { log })) {
      out(`${name} session is valid.`);
      return;
    }
    out(`No ${name} session yet.`);
    await ensureLoggedIn(page, {
      email: config.naukri.email,
      password: config.naukri.password,
      waitForEnter: deps.waitForEnter,
      log,
    });
    out(LOGGED_IN_LINE);
  } finally {
    await context.close();
  }
}

/**
 * LinkedIn's own check, apart from every site's: the folder is LinkedIn's, the login is always the person's, and nothing of
 * Naukri's is opened or asked.
 */
async function checkLinkedInLogin(deps: CheckLoginDeps): Promise<void> {
  const { config, log, out } = deps;
  warnIfHeadless(config.run.headless, log);
  const launch = deps.launch ?? launchNaukri;
  const { context, page } = await launch({ userDataDir: LINKEDIN_PROFILE_DIR(config.run.dataDir), headless: config.run.headless });
  try {
    const probe = deps.linkedinProbe ?? (() => probeLinkedIn(page, { log }));
    if (await probe()) {
      out('LinkedIn session is valid.');
      return;
    }
    out('No LinkedIn session yet.');
    await ensureLinkedInLogin(page, { waitForEnter: deps.waitForEnter, log, probe });
    out(LOGGED_IN_LINE);
  } finally {
    await context.close();
  }
}

/** check-login only needs the login and path settings, so search keywords and AI settings are not required of it. */
export function loadCheckLoginConfig(env: NodeJS.ProcessEnv = process.env): Config {
  return loadConfig({ requireAi: false, requireKeywords: false }, env);
}

export async function run(context: CommandContext): Promise<void> {
  const config = loadCheckLoginConfig();
  const log = createLogger(config.run.logLevel);
  const prompt = createTerminalPrompt();
  await checkLogin({
    config,
    log,
    site: context.portal,
    ...(context.source === undefined ? {} : { source: context.source }),
    waitForEnter: (message) => waitForEnter(message, prompt),
    out: (line) => console.log(line),
  });
}
