import type { CommandContext } from '../cli';
import { loadConfig, type Config } from '../config/env';
import { createLogger, type Logger } from '../core/logger';
import { naukriPaths } from '../portals/naukri/naukri-portal';
import { ensureLoggedIn, launchNaukri, probeSession } from '../portals/naukri/session';
import { siteInfo } from '../portals/sites';
import { createTerminalPrompt, waitForEnter } from '../runner/pause';
import { warnIfHeadless } from './headless-warning';

export interface CheckLoginDeps {
  config: Config;
  log: Logger;
  waitForEnter: (message: string) => Promise<void>;
  out: (line: string) => void;
  /** Opens the browser. Defaults to launchNaukri; tests replace it. */
  launch?: typeof launchNaukri;
}

/** Opens the saved browser profile and checks the Naukri session, asking for a login when there is none. The browser is always closed. */
export async function checkLogin(deps: CheckLoginDeps): Promise<void> {
  const { config, log, out } = deps;
  warnIfHeadless(config.run.headless, log);
  const launch = deps.launch ?? launchNaukri;
  const { context, page } = await launch({ userDataDir: naukriPaths(config.run.dataDir).userDataDir, headless: config.run.headless });
  try {
    if (await probeSession(page, { log })) {
      out('Naukri session is valid.');
      return;
    }
    out('No Naukri session yet.');
    await ensureLoggedIn(page, {
      email: config.naukri.email,
      password: config.naukri.password,
      waitForEnter: deps.waitForEnter,
      log,
    });
    out('Logged in. The session is saved in the browser profile for future runs.');
  } finally {
    await context.close();
  }
}

/** check-login only needs the login and path settings, so search keywords and AI settings are not required of it. */
export function loadCheckLoginConfig(env: NodeJS.ProcessEnv = process.env): Config {
  return loadConfig({ requireAi: false, requireKeywords: false }, env);
}

export async function run(context: CommandContext): Promise<void> {
  // Only Naukri's login can be checked until Indeed's portal is built.
  if (context.portal !== 'naukri') throw new Error(`${siteInfo(context.portal).name} is not built yet.`);
  const config = loadCheckLoginConfig();
  const log = createLogger(config.run.logLevel);
  const prompt = createTerminalPrompt();
  await checkLogin({
    config,
    log,
    waitForEnter: (message) => waitForEnter(message, prompt),
    out: (line) => console.log(line),
  });
}
