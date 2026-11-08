import { existsSync } from 'node:fs';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import type { BrowserContextOptions, LaunchOptions } from 'playwright';

/** The Playwright build package.json installs under the name `playwright` (see BROWSER_LAUNCH_OPTIONS). */
export const STEALTH_PLAYWRIGHT_BUILD = 'rebrowser-playwright';

/** The name of the package installed as `playwright`, or `unknown` when it cannot be read. */
export function playwrightBuild(): string {
  try {
    const manifest: unknown = createRequire(import.meta.url)('playwright/package.json');
    return typeof manifest === 'object' && manifest !== null && 'name' in manifest && typeof manifest.name === 'string' ? manifest.name : 'unknown';
  } catch {
    return 'unknown';
  }
}

/** Where Google Chrome is installed, looked for where Playwright's "chrome" channel looks. Undefined when it is not there. */
export function findChrome(): string | undefined {
  if (process.platform === 'win32') {
    const roots = [process.env.LOCALAPPDATA, process.env.PROGRAMFILES, process.env['PROGRAMFILES(X86)']];
    return roots
      .filter((root): root is string => Boolean(root))
      .map((root) => join(root, 'Google', 'Chrome', 'Application', 'chrome.exe'))
      .find((path) => existsSync(path));
  }
  if (process.platform === 'darwin') {
    const path = '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
    return existsSync(path) ? path : undefined;
  }
  return ['/opt/google/chrome/chrome', '/usr/bin/google-chrome', '/usr/bin/google-chrome-stable'].find((path) => existsSync(path));
}

/**
 * The languages every Chrome the project opens offers sites: Indian English first. Chrome's own switches do it, not
 * Playwright's locale, which reaches the page but not its workers and sends a bare `en-IN` as Accept-Language, both of
 * which sites read as automation. With the switches the page, its workers, and the header agree (`en-IN,en;q=0.9`), as in
 * any Chrome set to Indian English. `--lang` puts Chrome's menus in its nearest English, en-GB, which pages also get for
 * dates and numbers they format themselves: day-first dates, and 100,000 rather than India's 1,00,000. A profile that has
 * languages of its own shows them again on a later start without the switches (seen with the saved profiles' en-US,en).
 */
export const BROWSER_LANGUAGE_ARGS = ['--lang=en-IN', '--accept-lang=en-IN,en'] as const;

/**
 * How every driven browser is launched: the Google Chrome installed on the computer, not Playwright's own Chromium, in a
 * maximized window, keeping the main signs of the program that drives it out of the sites' sight. Every launch starts from
 * these, so the browser opens the same way everywhere. The `playwright` package is the rebrowser build (see package.json,
 * STEALTH_PLAYWRIGHT_BUILD), which drives Chrome without the DevTools calls pages can notice; these options do the rest:
 * - `--disable-blink-features=AutomationControlled`: navigator.webdriver reads false, as in any Chrome, not true. Chrome
 *   answers the switch with an "unsupported command-line flag" bar on the tab it starts with, so launchNaukri works in a
 *   tab of its own and closes that one. (`--test-type` would hide the bar too, but it also stops Chrome's background
 *   component extensions, Google's speech voices among them, which pages can count.)
 * - ignoreDefaultArgs: Playwright's own switches that pages can notice and an everyday Chrome does not have. Without them
 *   popups opened without a click are blocked, history updates are rate-limited, and extensions and Chrome's components
 *   load as usual. `--disable-default-apps` stays: without it a new profile installs Chrome's default apps and shows an
 *   "Action required" button beside the menu.
 * Playwright's other defaults stay. Most keep the runs steady with the window in the background (timers not throttled,
 * background tabs not paused), which a page can only notice by timing itself; the rest barely show (the back-forward cache
 * is off, colours are drawn as sRGB).
 */
export const BROWSER_LAUNCH_OPTIONS = {
  channel: 'chrome',
  args: ['--start-maximized', '--disable-blink-features=AutomationControlled', ...BROWSER_LANGUAGE_ARGS],
  ignoreDefaultArgs: [
    '--disable-popup-blocking',
    '--disable-ipc-flooding-protection',
    '--disable-extensions',
    '--disable-component-extensions-with-background-pages',
    '--disable-component-update',
  ],
  // Playwright turns Chrome's sandbox off unless told otherwise, and Chrome then draws a warning bar across the top of every
  // window ("unsupported command-line flag: --no-sandbox"). With the sandbox on, the window looks like any other Chrome.
  chromiumSandbox: true,
} satisfies LaunchOptions;

/**
 * What every page sees: the window's real size, India time, and the light theme (the language comes from
 * BROWSER_LANGUAGE_ARGS). The null viewport is what gives the real size, and Playwright refuses deviceScaleFactor alongside
 * it, so the screen's own scale applies.
 */
export const BROWSER_CONTEXT_OPTIONS = {
  viewport: null,
  timezoneId: 'Asia/Kolkata',
  colorScheme: 'light',
} satisfies BrowserContextOptions;
