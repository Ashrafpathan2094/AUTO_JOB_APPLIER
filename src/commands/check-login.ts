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
import { waitUntilLinked, WHATSAPP_PROFILE_DIR } from '../portals/whatsapp/session';
import { createTerminalPrompt, waitForEnter } from '../runner/pause';
import { warnIfHeadless } from './headless-warning';

export interface CheckLoginDeps {
  config: Config;
  log: Logger;
  waitForEnter: (message: string) => Promise<void>;
  out: (line: string) => void;
  /** Which site's saved login to check. Defaults to Naukri. */
  site?: PortalId;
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
  const site = deps.site ?? 'naukri';
  if (site === 'linkedin') return checkLinkedInLogin(deps);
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
 * LinkedIn's own check, apart from the other sites': the folder is LinkedIn's (the one the posts run and the apply run share), the
 * login is always the person's, and nothing of Naukri's is opened or asked.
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

/** How long `npm run check-login:whatsapp` waits for the owner to link WhatsApp Web. */
const WHATSAPP_LINK_WAIT_MS = 10 * 60_000;

/**
 * WhatsApp Web's own check: the folder is WhatsApp's, linking is the owner's (scan the code with the phone), and nothing of a
 * job site is opened or asked. True when it is linked, false when it was not linked in ten minutes.
 */
export async function checkWhatsAppLogin(deps: CheckLoginDeps): Promise<boolean> {
  const { config, log, out } = deps;
  warnIfHeadless(config.run.headless, log);
  const launch = deps.launch ?? launchNaukri;
  const { context, page } = await launch({ userDataDir: WHATSAPP_PROFILE_DIR(config.run.dataDir), headless: config.run.headless });
  try {
    out('Opening WhatsApp Web.');
    const linked = await waitUntilLinked(page, {
      timeoutMs: WHATSAPP_LINK_WAIT_MS,
      onWaiting: (message) => out(`WhatsApp is not linked yet. ${message} Waiting up to ten minutes.`),
    });
    out(linked ? 'WhatsApp is linked. The link is saved in the browser profile for the messages.' : 'WhatsApp was not linked in ten minutes.');
    return linked;
  } finally {
    await context.close();
  }
}

/** check-login only needs the login and path settings, so search keywords and AI settings are not required of it. */
export function loadCheckLoginConfig(env: NodeJS.ProcessEnv = process.env): Config {
  return loadConfig({ requireAi: false, requireKeywords: false }, env);
}

export async function run(context: CommandContext): Promise<number | void> {
  const config = loadCheckLoginConfig();
  const log = createLogger(config.run.logLevel);
  if (context.whatsapp === true) {
    const linked = await checkWhatsAppLogin({
      config,
      log,
      waitForEnter: () => Promise.resolve(),
      out: (line) => console.log(line),
    });
    return linked ? 0 : 1;
  }
  const prompt = createTerminalPrompt();
  await checkLogin({
    config,
    log,
    site: context.portal,
    waitForEnter: (message) => waitForEnter(message, prompt),
    out: (line) => console.log(line),
  });
}
