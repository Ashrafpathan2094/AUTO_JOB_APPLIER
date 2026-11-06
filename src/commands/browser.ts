import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { resolve } from 'node:path';
import { loadConfig, type Config } from '../config/env';
import { findChrome } from '../core/browser';
import { naukriPaths } from '../portals/naukri/naukri-portal';
import { NAUKRI_URLS } from '../portals/naukri/selectors';

/** A Chrome that ends sooner than this handed its page to a Chrome already open on the profile and went away. */
const HANDED_OFF_MS = 3000;

export interface BrowserDeps {
  config: Config;
  out: (line: string) => void;
}

/**
 * Opens the saved browser profile in Chrome itself, as a normal browser that nothing drives, on Naukri's home page, and
 * waits until the window is closed. Playwright is kept out on purpose: a browser it drives says so to every page, and
 * Google, for one, refuses to sign in to such a browser. Whatever is logged in to here is kept for the runs, which open
 * the same profile.
 */
export async function openBrowser(deps: BrowserDeps): Promise<number> {
  const chrome = findChrome();
  if (!chrome) {
    deps.out('Google Chrome was not found. Install it from google.com/chrome and run this again.');
    return 1;
  }
  const userDataDir = resolve(naukriPaths(deps.config.run.dataDir).userDataDir);
  const child = spawn(
    chrome,
    [`--user-data-dir=${userDataDir}`, '--start-maximized', '--no-first-run', '--no-default-browser-check', NAUKRI_URLS.home],
    { stdio: 'ignore' },
  );
  await once(child, 'spawn');
  const started = Date.now();
  deps.out('Chrome is open on the saved profile, as a normal browser. Whatever you log in to there is kept for the runs. Close the window to finish.');
  const [code] = (await once(child, 'exit')) as [number | null, NodeJS.Signals | null];
  if (Date.now() - started < HANDED_OFF_MS) {
    deps.out(
      'Chrome closed at once. When the saved browser is already open, from a run, a sync, or another window, it takes the page instead. Close that one first and run this again.',
    );
    return 1;
  }
  return code ?? 0;
}

export async function run(): Promise<number> {
  // Only the path settings are needed: no search keywords and no AI keys.
  const config = loadConfig({ requireAi: false, requireKeywords: false });
  return openBrowser({ config, out: (line) => console.log(line) });
}
