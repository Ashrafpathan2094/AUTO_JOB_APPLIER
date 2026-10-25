import { loadConfig, type Config } from '../config/env';
import { createLogger, type Logger } from '../core/logger';
import { naukriPaths } from '../portals/naukri/naukri-portal';
import { NAUKRI_URLS } from '../portals/naukri/selectors';
import { ensureLoggedIn, isLoggedIn, launchNaukri } from '../portals/naukri/session';
import { createTerminalPrompt, waitForEnter } from '../runner/pause';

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
  if (config.run.headless) {
    log.warn('HEADLESS=true: you cannot log in manually in a headless browser. Set HEADLESS=false for the first login.');
  }
  const launch = deps.launch ?? launchNaukri;
  const { context, page } = await launch({ userDataDir: naukriPaths(config.run.dataDir).userDataDir, headless: config.run.headless });
  try {
    await page.goto(NAUKRI_URLS.home, { waitUntil: 'domcontentloaded' });
    await page.waitForTimeout(1500);
    if (await isLoggedIn(page)) {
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

export async function run(): Promise<void> {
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
