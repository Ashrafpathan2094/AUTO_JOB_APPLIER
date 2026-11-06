import { loadConfig, type Config } from '../config/env';
import { describeFailure } from '../core/failure-text';
import { createLogger, type Logger } from '../core/logger';
import { naukriPaths } from '../portals/naukri/naukri-portal';
import { NAUKRI_URLS } from '../portals/naukri/selectors';
import { launchNaukri } from '../portals/naukri/session';
import { createTerminalPrompt, type PromptFn } from '../runner/pause';

export interface BrowserDeps {
  config: Config;
  log: Logger;
  prompt: PromptFn;
  out: (line: string) => void;
  /** Opens the browser. Defaults to launchNaukri. */
  launch?: typeof launchNaukri;
}

/**
 * Resolves when Enter is pressed, or Ctrl+C at the prompt. Never resolves when there is no terminal input to read, so
 * the window alone decides then.
 */
async function waitForEnter(prompt: PromptFn): Promise<void> {
  try {
    await prompt('Press Enter to finish... ');
  } catch (error) {
    if (error instanceof Error && error.message === 'input closed') return new Promise<never>(() => {});
    if (error instanceof Error && error.message === 'interrupted') return;
    throw error;
  }
}

/**
 * Opens the saved browser profile on Naukri's home page, for use by hand, and keeps it open until the window is closed or
 * Enter is pressed in the terminal. The window is always visible, whatever HEADLESS says: a hidden one is of no use here.
 */
export async function openBrowser(deps: BrowserDeps): Promise<void> {
  const { config, log, out } = deps;
  const launch = deps.launch ?? launchNaukri;
  const { context, page } = await launch({ userDataDir: naukriPaths(config.run.dataDir).userDataDir, headless: false });
  const windowClosed = new Promise<void>((resolve) => context.once('close', () => resolve()));
  try {
    try {
      await page.goto(NAUKRI_URLS.home, { waitUntil: 'domcontentloaded' });
    } catch (error) {
      if (page.isClosed()) return;
      log.warn(`naukri: could not open the home page (${describeFailure(error)}); the window is open all the same`);
    }
    out('Chrome is open with your saved Naukri login. Close the window, or press Enter here, to finish.');
    await Promise.race([windowClosed, waitForEnter(deps.prompt)]);
  } finally {
    await context.close().catch(() => undefined);
  }
}

export async function run(): Promise<void> {
  // Only the path settings are needed: no search keywords and no AI keys.
  const config = loadConfig({ requireAi: false, requireKeywords: false });
  const log = createLogger(config.run.logLevel);
  await openBrowser({ config, log, prompt: createTerminalPrompt(), out: (line) => console.log(line) });
}
