import type { BrowserContext, Page } from 'playwright';
import { describe, expect, it } from 'vitest';
import { checkLogin, loadCheckLoginConfig } from '../../../src/commands/check-login';
import { HEADLESS_WARNING } from '../../../src/commands/headless-warning';
import { parseConfig } from '../../../src/config/env';
import { createLogger } from '../../../src/core/logger';
import { NaukriPortal } from '../../../src/portals/naukri/naukri-portal';
import { AccessDeniedError } from '../../../src/portals/naukri/page-state';
import { NAUKRI_URLS } from '../../../src/portals/naukri/selectors';
import type { SessionOptions } from '../../../src/portals/naukri/session';
import { accessDeniedDocument } from '../../helpers/access-denied';
import { useBrowser } from '../../helpers/browser';

const getPage = useBrowser();

function configFor(extra: Record<string, string> = {}) {
  return parseConfig({
    NAUKRI_KEYWORDS: 'dev',
    AI_PROVIDERS: 'groq',
    AI_GROQ_API_KEY: 'k',
    AI_GROQ_MODEL: 'm',
    DATA_DIR: './data-test',
    ...extra,
  });
}

/**
 * Runs checkLogin against a site whose search API reports a logged-in browser only while `state.loggedIn` is true, or whose
 * every page is Naukri's Access Denied page when `denied` is set. Every naukri.com request is fulfilled, so nothing reaches
 * the network. The prompt is a stand-in that can log in. `requested` lists the pages (not the API calls) that were opened.
 */
async function runCheckLogin(
  page: Page,
  options: { loggedIn: boolean; denied?: boolean; headless?: boolean; onPrompt?: (state: { loggedIn: boolean }) => void | Promise<void> },
) {
  const state = { loggedIn: options.loggedIn };
  const requested: string[] = [];
  await page.route('https://www.naukri.com/**', (route) => {
    const url = route.request().url();
    if (options.denied) return route.fulfill({ status: 200, contentType: 'text/html', body: accessDeniedDocument() });
    // The session probe page calls the search API, whose reply carries the flag that says whether the browser is logged in.
    if (url.includes(NAUKRI_URLS.searchApiPath)) {
      return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ isLoggedIn: state.loggedIn }) });
    }
    requested.push(url);
    const call = `<script>fetch('${NAUKRI_URLS.searchApiPath}')</script>`;
    return route.fulfill({ status: 200, contentType: 'text/html', body: `<html><body>${call}</body></html>` });
  });
  const config = configFor(options.headless ? { HEADLESS: 'true' } : {});
  const out: string[] = [];
  const warnings: string[] = [];
  const prompts: string[] = [];
  const launches: SessionOptions[] = [];
  let closes = 0;
  const warn = (...args: unknown[]) => void warnings.push(args.map(String).join(' '));
  const outcome = checkLogin({
    config,
    log: createLogger('debug', { debug() {}, info() {}, warn, error() {} }),
    waitForEnter: async (message) => {
      prompts.push(message);
      await options.onPrompt?.(state);
    },
    out: (line) => void out.push(line),
    launch: async (launchOptions) => {
      launches.push(launchOptions);
      return { context: { close: async () => void (closes += 1) } as unknown as BrowserContext, page };
    },
  });
  return { outcome, out, warnings, prompts, launches, requested, closes: () => closes, config };
}

describe('checkLogin', () => {
  it('reports a valid session, uses the same profile folder as apply, and closes the browser', async () => {
    const run = await runCheckLogin(getPage(), { loggedIn: true, headless: true });
    await run.outcome;
    expect(run.out).toEqual(['Naukri session is valid.']);
    expect(run.prompts).toEqual([]);
    expect(run.closes()).toBe(1);
    // The session was read from the probe page's search reply, with no home page opened.
    expect(run.requested).toEqual([NAUKRI_URLS.sessionProbe]);
    const applyPaths = new NaukriPortal({ config: run.config, log: createLogger('error'), waitForEnter: async () => {} }).paths;
    // No handleSignals here: check-login has no Ctrl+C handler of its own, so Playwright closing the browser is right.
    expect(run.launches).toEqual([{ userDataDir: applyPaths.userDataDir, headless: true }]);
    expect(run.warnings.some((line) => line.includes(HEADLESS_WARNING))).toBe(true);
  });

  it('asks you to log in when there is no session, reports success after you do, and closes the browser', async () => {
    const run = await runCheckLogin(getPage(), {
      loggedIn: false,
      onPrompt: (state) => {
        state.loggedIn = true;
      },
    });
    await run.outcome;
    expect(run.out).toEqual(['No Naukri session yet.', 'Logged in. The session is saved in the browser profile for future runs.']);
    expect(run.prompts).toHaveLength(1);
    expect(run.prompts[0]).toContain('Log in to Naukri');
    expect(run.closes()).toBe(1);
    // The check opens the probe page, and the window is moved to the home page before it asks.
    expect(run.requested[0]).toBe(NAUKRI_URLS.sessionProbe);
    expect(run.requested).toContain(NAUKRI_URLS.home);
  });

  it('closes the browser when the prompt is interrupted', async () => {
    const run = await runCheckLogin(getPage(), {
      loggedIn: false,
      onPrompt: () => {
        throw new Error('interrupted');
      },
    });
    await expect(run.outcome).rejects.toThrow('interrupted');
    expect(run.out).toEqual(['No Naukri session yet.']);
    expect(run.closes()).toBe(1);
  });

  it('stops with the Access Denied error when Naukri refuses the browser, prints nothing, and closes the browser', async () => {
    const run = await runCheckLogin(getPage(), { loggedIn: false, denied: true, headless: true });
    await expect(run.outcome).rejects.toBeInstanceOf(AccessDeniedError);
    expect(run.out).toEqual([]);
    expect(run.prompts).toEqual([]);
    expect(run.closes()).toBe(1);
    // A headless run is warned about before the browser opens, so the warning still comes first.
    expect(run.warnings.some((line) => line.includes(HEADLESS_WARNING))).toBe(true);
  });
});

describe('loadCheckLoginConfig', () => {
  it('needs neither search keywords nor AI settings', () => {
    const config = loadCheckLoginConfig({});
    expect(config.naukri.filters.keywords).toEqual([]);
    expect(config.ai.providers).toEqual([]);
  });

  it('still reads the login and path settings', () => {
    const config = loadCheckLoginConfig({ NAUKRI_EMAIL: 'me@example.com', DATA_DIR: './elsewhere', HEADLESS: 'true' });
    expect(config.naukri.email).toBe('me@example.com');
    expect(config.run.dataDir).toBe('./elsewhere');
    expect(config.run.headless).toBe(true);
  });
});
