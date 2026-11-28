import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { resolve } from 'node:path';
import type { CommandContext } from '../cli';
import { loadConfig, type Config } from '../config/env';
import { BROWSER_LANGUAGE_ARGS, findChrome } from '../core/browser';
import { stripTerminalControls } from '../core/terminal-text';
import { LINKEDIN_PROFILE_DIR, LINKEDIN_URLS } from '../portals/linkedin/selectors';
import { NAUKRI_URLS } from '../portals/naukri/selectors';
import { browserProfileDir } from '../portals/sites';
import { sleep } from '../runner/delays';

/** A Chrome that ends sooner than this handed its page to a Chrome already open on the profile and went away. */
const HANDED_OFF_MS = 3000;

/** The sites the command can open: the name shown, where each keeps its saved profile, and the page it starts on. */
const SITES = {
  naukri: { label: 'Naukri', profile: (dataDir: string) => browserProfileDir(dataDir, 'naukri'), home: NAUKRI_URLS.home },
  // Indeed's own profile, so that a Naukri run and an Indeed run can be open at the same time.
  indeed: { label: 'Indeed', profile: (dataDir: string) => browserProfileDir(dataDir, 'indeed'), home: 'https://in.indeed.com/' },
  wellfound: { label: 'Wellfound', profile: (dataDir: string) => browserProfileDir(dataDir, 'wellfound'), home: 'https://wellfound.com/jobs' },
  // LinkedIn's own profile, for its posts: a source of addresses and links, not a site the tool applies on.
  linkedin: { label: 'LinkedIn', profile: LINKEDIN_PROFILE_DIR, home: LINKEDIN_URLS.home },
} as const;
export type BrowserSite = keyof typeof SITES;

export interface BrowserDeps {
  config: Config;
  site: BrowserSite;
  out: (line: string) => void;
}

/**
 * Opens a site's saved browser profile in Chrome itself, as a normal browser that nothing drives, on the site's home page,
 * and waits until the window is closed. Playwright is kept out on purpose: the runs hide the signs that a program drives
 * them, but a site can still refuse a driven browser (Google's sign-in refused the runs' window before they hid them), and
 * nothing drives this one. Whatever is logged in to here is kept for the runs, which open the same profile. It offers
 * sites the same languages as the runs do, so the account looks the same from both.
 */
export async function openBrowser(deps: BrowserDeps): Promise<number> {
  const chrome = findChrome();
  if (!chrome) {
    deps.out('Google Chrome was not found. Install it from google.com/chrome and run this again.');
    return 1;
  }
  const site = SITES[deps.site];
  const userDataDir = resolve(site.profile(deps.config.run.dataDir));
  const child = spawn(
    chrome,
    [`--user-data-dir=${userDataDir}`, '--start-maximized', '--no-first-run', '--no-default-browser-check', ...BROWSER_LANGUAGE_ARGS, site.home],
    { stdio: 'ignore' },
  );
  await once(child, 'spawn');
  const exited = once(child, 'exit') as Promise<[number | null, NodeJS.Signals | null]>;
  // Only a Chrome still open after the hand-off window is reported open: one that handed its page to a Chrome already open
  // on the profile ends within it, and saying "open" first would contradict the next line.
  const handedOff = await Promise.race([exited.then(() => true), sleep(HANDED_OFF_MS).then(() => false)]);
  if (handedOff) {
    deps.out(
      'Chrome closed at once. When the saved browser is already open, from a run, a sync, or another window, it takes the page instead. Close that one first and run this again.',
    );
    return 1;
  }
  deps.out(
    `Chrome is open on the saved ${site.label} profile, as a normal browser. Whatever you log in to there is kept for the runs. Close the window to finish.`,
  );
  const [code] = await exited;
  return code ?? 0;
}

/**
 * `npm run browser` opens Naukri's profile; `npm run browser:indeed`, `browser:wellfound`, and `browser:linkedin` (or
 * `-- --portal <site>`) open theirs.
 */
export async function run(context: CommandContext): Promise<number> {
  const site = context.source ?? context.portal;
  if (!Object.hasOwn(SITES, site)) {
    console.error(`${stripTerminalControls(site)} has no saved browser profile yet. Sites: ${Object.keys(SITES).join(', ')}.`);
    return 2;
  }
  // Only the path settings are needed: no search keywords and no AI keys.
  const config = loadConfig({ requireAi: false, requireKeywords: false });
  return openBrowser({ config, site: site as BrowserSite, out: (line) => console.log(line) });
}
