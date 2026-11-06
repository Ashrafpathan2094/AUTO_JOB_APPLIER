import type { BrowserContextOptions, LaunchOptions } from 'playwright';

/**
 * How every browser this project opens is launched: the Google Chrome installed on the computer, not Playwright's own
 * Chromium, in a maximized window. Every launch starts from these, so the browser opens the same way everywhere.
 */
export const BROWSER_LAUNCH_OPTIONS = {
  channel: 'chrome',
  args: ['--start-maximized'],
  // Playwright turns Chrome's sandbox off unless told otherwise, and Chrome then draws a warning bar across the top of every
  // window ("unsupported command-line flag: --no-sandbox"). With the sandbox on, the window looks like any other Chrome.
  chromiumSandbox: true,
} satisfies LaunchOptions;

/**
 * What every page sees: the window's real size, Indian English, India time, and the light theme. The null viewport is what
 * gives the real size, and Playwright refuses deviceScaleFactor alongside it, so the screen's own scale applies.
 */
export const BROWSER_CONTEXT_OPTIONS = {
  viewport: null,
  locale: 'en-IN',
  timezoneId: 'Asia/Kolkata',
  colorScheme: 'light',
} satisfies BrowserContextOptions;
