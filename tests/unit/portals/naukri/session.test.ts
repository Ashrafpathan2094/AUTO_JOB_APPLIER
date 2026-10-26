import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Page } from 'playwright';
import { beforeEach, describe, expect, it } from 'vitest';
import { createLogger, type Logger } from '../../../../src/core/logger';
import { AccessDeniedError } from '../../../../src/portals/naukri/page-state';
import { NAUKRI_URLS } from '../../../../src/portals/naukri/selectors';
import { ensureLoggedIn, isLoggedIn, launchNaukri, naukriLaunchOptions, probeSession } from '../../../../src/portals/naukri/session';
import { accessDeniedDocument } from '../../../helpers/access-denied';
import { hasFixture, keepOffline, loadFixture, useBrowser } from '../../../helpers/browser';
import { useLoginServer } from '../../../helpers/login-server';

const getPage = useBrowser();
const getLoginUrl = useLoginServer();
const silent = createLogger('error', { debug() {}, info() {}, warn() {}, error() {} });

const FORM_TARGET = 'https://www.naukri.com/mnjuser/homepage';
const html = (body: string): string => `<!doctype html><html><body>${body}</body></html>`;

// This markup must follow the login selectors in selectors.ts. Update it when the spike changes them.
const LOGIN_PAGE = html(`<form action="${FORM_TARGET}" method="get">
  <input id="usernameField">
  <input id="passwordField" type="password">
  <button type="submit">Login</button>
</form>`);

/** Serves the login page and `landing` at the form target. Other naukri.com paths get a 404; other hosts are aborted. */
async function serveLoginFlow(page: Page, landing: string, loginPage = LOGIN_PAGE): Promise<void> {
  // Playwright runs the most recently registered route first, so the naukri.com handler sees its requests before the abort.
  await page.route('**/*', (route) => route.abort());
  await page.route('https://www.naukri.com/**', (route) => {
    const url = new URL(route.request().url());
    const target = `${url.origin}${url.pathname}`;
    if (target === NAUKRI_URLS.login) return route.fulfill({ contentType: 'text/html', body: loginPage });
    if (target === FORM_TARGET) return route.fulfill({ contentType: 'text/html', body: landing });
    return route.fulfill({ status: 404, contentType: 'text/html', body: html('<p>not found</p>') });
  });
}

/** A logger that keeps what it is given, so a test can check the warnings and every logged line. */
function captureLogger(): { log: Logger; warnings: string[]; lines: string[] } {
  const warnings: string[] = [];
  const lines: string[] = [];
  const sink = (into?: string[]) => (...args: unknown[]) => {
    const text = args.map(String).join(' ');
    lines.push(text);
    into?.push(text);
  };
  return {
    log: createLogger('debug', { debug: sink(), info: sink(), warn: sink(warnings), error: sink() }),
    warnings,
    lines,
  };
}

describe('launchNaukri', () => {
  it('defines the __name helper tsx adds to named functions in every page of the context', async () => {
    const userDataDir = await mkdtemp(join(tmpdir(), 'jaa-profile-'));
    const { context, page } = await launchNaukri({ userDataDir, headless: true });
    try {
      await page.goto('data:text/html,<p>first</p>');
      expect(await page.evaluate('typeof globalThis.__name')).toBe('function');
      // tsx writes __name(fn, "name") around a named function and runs what the call returns.
      expect(await page.evaluate('globalThis.__name(() => 7, "seven")()')).toBe(7);

      const later = await context.newPage();
      await later.goto('data:text/html,<p>later</p>');
      expect(await later.evaluate('typeof globalThis.__name')).toBe('function');
    } finally {
      await context.close();
      await rm(userDataDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
    }
  });
});

describe('naukriLaunchOptions', () => {
  const base = { userDataDir: 'profile', headless: true };

  it('passes the headless flag and a fixed viewport', () => {
    expect(naukriLaunchOptions(base)).toMatchObject({ headless: true, viewport: { width: 1280, height: 900 } });
    expect(naukriLaunchOptions({ ...base, headless: false })).toMatchObject({ headless: false });
  });

  it.each([undefined, true])('leaves Playwright signal handling at its defaults when handleSignals is %s', (handleSignals) => {
    const options = naukriLaunchOptions({ ...base, handleSignals });
    expect(options.handleSIGINT).not.toBe(false);
    expect(options.handleSIGTERM).not.toBe(false);
    expect(options.handleSIGHUP).not.toBe(false);
  });

  it('turns Playwright SIGINT, SIGTERM and SIGHUP handling off when handleSignals is false', () => {
    expect(naukriLaunchOptions({ ...base, handleSignals: false })).toMatchObject({
      handleSIGINT: false,
      handleSIGTERM: false,
      handleSIGHUP: false,
    });
  });
});

describe('isLoggedIn', () => {
  it.skipIf(!hasFixture('home-logged-in.html'))('is true on the logged-in header', async () => {
    await loadFixture(getPage(), 'home-logged-in.html');
    expect(await isLoggedIn(getPage())).toBe(true);
  });

  it.skipIf(!hasFixture('home-logged-out.html'))('is false on the logged-out header', async () => {
    await loadFixture(getPage(), 'home-logged-out.html');
    expect(await isLoggedIn(getPage())).toBe(false);
  });

  it('is false on an empty page', async () => {
    await getPage().setContent('<html><body></body></html>');
    expect(await isLoggedIn(getPage())).toBe(false);
  });

  it('is true when a hidden logged-in marker comes before a visible one', async () => {
    await getPage().setContent(
      html('<div class="nI-gNb-drawer__icon" style="display:none">mobile menu</div><div class="nI-gNb-drawer__bars">menu</div>'),
    );
    expect(await isLoggedIn(getPage())).toBe(true);
  });

  it('is false when every logged-in marker is hidden', async () => {
    await getPage().setContent(html('<div class="nI-gNb-drawer__icon" style="display:none">mobile menu</div>'));
    expect(await isLoggedIn(getPage())).toBe(false);
  });
});

describe('ensureLoggedIn', () => {
  // ensureLoggedIn shows the home page before it asks for a login, so no page here may be left to reach the real site.
  beforeEach(async () => {
    await keepOffline(getPage());
  });

  it('returns at once when already logged in, without prompting', async () => {
    const page = getPage();
    const calls: string[] = [];
    await ensureLoggedIn(page, {
      waitForEnter: async (m) => {
        calls.push(m);
      },
      log: silent,
      probe: async () => true,
    });
    expect(calls).toEqual([]);
  });

  it('prompts until the probe reports a session', async () => {
    const page = getPage();
    const calls: string[] = [];
    let probes = 0;
    await ensureLoggedIn(page, {
      waitForEnter: async (m) => {
        calls.push(m);
      },
      log: silent,
      probe: async () => ++probes >= 3,
    });
    expect(calls).toHaveLength(2);
    expect(calls[0]).toContain('Log in to Naukri');
  });

  it('keeps asking when a session check fails with a navigation error', async () => {
    const { log, warnings } = captureLogger();
    const prompts: string[] = [];
    let probes = 0;
    await ensureLoggedIn(getPage(), {
      waitForEnter: async (m) => {
        prompts.push(m);
      },
      log,
      probe: async () => {
        probes += 1;
        if (probes === 2) throw new Error('net::ERR_ABORTED');
        return probes === 3;
      },
    });
    expect(prompts).toHaveLength(2);
    const failed = warnings.filter((w) => w.includes('could not check the session'));
    expect(failed).toHaveLength(1);
    expect(failed[0]).toContain('net::ERR_ABORTED');
  });

  it('logs only the first line of a failed session check, without its call log', async () => {
    const { log, warnings } = captureLogger();
    let probes = 0;
    await ensureLoggedIn(getPage(), {
      waitForEnter: async () => {},
      log,
      probe: async () => {
        probes += 1;
        if (probes === 1) {
          throw new Error(
            'page.goto: net::ERR_ABORTED at https://www.naukri.com/\nCall log:\n  - navigating to "https://www.naukri.com/", waiting until "domcontentloaded"',
          );
        }
        return true;
      },
    });
    const failed = warnings.filter((w) => w.includes('could not check the session'));
    expect(failed).toHaveLength(1);
    expect(failed[0]).toContain('net::ERR_ABORTED');
    expect(failed[0]).not.toContain('Call log');
    expect(failed[0]).not.toContain('\n');
  });

  it('rethrows a session-check failure once the page is closed', async () => {
    const page = getPage();
    await page.close();
    const prompts: string[] = [];
    await expect(
      ensureLoggedIn(page, {
        waitForEnter: async (m) => {
          prompts.push(m);
        },
        log: silent,
        probe: async () => {
          throw new Error('page closed during the check');
        },
      }),
    ).rejects.toThrow('page closed during the check');
    expect(prompts).toEqual([]);
  });

  it('counts a scripted login as done when the marker shows on the page it lands on', async () => {
    const page = getPage();
    await serveLoginFlow(page, html('<div class="nI-gNb-drawer__icon">menu</div>'));
    const prompts: string[] = [];
    let probes = 0;
    await ensureLoggedIn(page, {
      email: 'a@example.com',
      password: 'secret-pass-123',
      waitForEnter: async (m) => {
        prompts.push(m);
        throw new Error('no prompt expected');
      },
      log: silent,
      probe: async () => {
        probes += 1;
        return false;
      },
    });
    expect(prompts).toEqual([]);
    expect(probes).toBe(1);
  });

  it('counts a scripted login as done when a hidden marker comes before the visible one on the page it lands on', async () => {
    const page = getPage();
    await serveLoginFlow(page, html('<div class="nI-gNb-drawer__icon" style="display:none">m</div><div class="nI-gNb-drawer__bars">menu</div>'));
    const prompts: string[] = [];
    await ensureLoggedIn(page, {
      email: 'a@example.com',
      password: 'secret-pass-123',
      loginTimeoutMs: 1000,
      waitForEnter: async (m) => {
        prompts.push(m);
        throw new Error('no prompt expected');
      },
      log: silent,
      probe: async () => false,
    });
    expect(prompts).toEqual([]);
  });

  it('clicks the visible submit button of the login form when a hidden one comes first', async () => {
    const page = getPage();
    const withHiddenSubmit = html(`<form action="${FORM_TARGET}" method="get"><button type="submit" style="display:none">Search</button></form>
<form action="${FORM_TARGET}" method="get">
  <input id="usernameField">
  <input id="passwordField" type="password">
  <button type="submit">Login</button>
</form>`);
    await serveLoginFlow(page, html('<div class="nI-gNb-drawer__icon">menu</div>'), withHiddenSubmit);
    const prompts: string[] = [];
    await ensureLoggedIn(page, {
      email: 'a@example.com',
      password: 'secret-pass-123',
      loginTimeoutMs: 1000,
      waitForEnter: async (m) => {
        prompts.push(m);
        throw new Error('no prompt expected');
      },
      log: silent,
      probe: async () => false,
    });
    expect(prompts).toEqual([]);
  });

  it('hands over after a stalled scripted login and leaves the page where it stopped', async () => {
    const page = getPage();
    await serveLoginFlow(page, html('<p>Enter the OTP sent to your phone</p>'));
    const { log, warnings, lines } = captureLogger();
    const prompts: string[] = [];
    let probes = 0;
    await ensureLoggedIn(page, {
      email: 'a@example.com',
      password: 'secret-pass-123',
      loginTimeoutMs: 500,
      waitForEnter: async (m) => {
        prompts.push(m);
      },
      log,
      probe: async () => {
        probes += 1;
        return probes > 1;
      },
    });
    expect(prompts).toHaveLength(1);
    expect(warnings.join('\n')).toContain('scripted login stopped at "wait for login"');
    expect(lines.join('\n')).not.toContain('secret-pass-123');
    const url = new URL(page.url());
    expect(`${url.origin}${url.pathname}`).toBe(FORM_TARGET);
  });
});

describe('the session check when Naukri refuses the browser', () => {
  beforeEach(async () => {
    await keepOffline(getPage());
  });

  /** Every naukri.com request gets the Access Denied page, as it does for a browser Naukri refuses. */
  async function serveDenied(page: Page): Promise<void> {
    await page.route('https://www.naukri.com/**', (route) => route.fulfill({ status: 200, contentType: 'text/html', body: accessDeniedDocument() }));
  }

  it('makes probeSession throw AccessDeniedError', async () => {
    const page = getPage();
    await serveDenied(page);
    await expect(probeSession(page)).rejects.toBeInstanceOf(AccessDeniedError);
  });

  it('makes ensureLoggedIn rethrow it without prompting, even though the page is still open', async () => {
    const page = getPage();
    await serveDenied(page);
    const prompts: string[] = [];
    await expect(
      ensureLoggedIn(page, {
        waitForEnter: async (m) => {
          prompts.push(m);
        },
        log: silent,
      }),
    ).rejects.toBeInstanceOf(AccessDeniedError);
    expect(prompts).toEqual([]);
  });

  it('rethrows a fatal error from an injected check at once, without prompting or logging it as a failed check', async () => {
    const { log, warnings } = captureLogger();
    const denied = new AccessDeniedError();
    const prompts: string[] = [];
    await expect(
      ensureLoggedIn(getPage(), {
        waitForEnter: async (m) => {
          prompts.push(m);
        },
        log,
        probe: async () => {
          throw denied;
        },
      }),
    ).rejects.toBe(denied);
    expect(prompts).toEqual([]);
    expect(warnings).toEqual([]);
  });

  it('rethrows it too when it comes from the check that follows a prompt', async () => {
    const denied = new AccessDeniedError();
    const prompts: string[] = [];
    let probes = 0;
    await expect(
      ensureLoggedIn(getPage(), {
        waitForEnter: async (m) => {
          prompts.push(m);
        },
        log: silent,
        probe: async () => {
          probes += 1;
          if (probes === 2) throw denied;
          return false;
        },
      }),
    ).rejects.toBe(denied);
    expect(prompts).toHaveLength(1);
  });
});

/** What the routed probe site serves. Change a field between two checks to change what the second one finds. */
interface ProbeSite {
  /** The JSON the search API replies with. Undefined makes the API answer 404. */
  api?: unknown;
  /** Markup added to the probe page, such as the logged-in marker. */
  markup?: string;
  /** When set, the probe page redirects to this address instead of showing itself. */
  redirectTo?: string;
}

const LOGGED_IN_MARKER = '<div class="nI-gNb-drawer__icon">menu</div>';

/**
 * Serves Naukri's session probe page and its search API from memory. Every naukri.com page calls the API as soon as it
 * loads, the home page too, so a call from the page that was open can still be in flight when the next check starts. The
 * API replies with `site.api`. Every other host is aborted. Returns the addresses requested from naukri.com, in order.
 */
async function serveProbe(page: Page, site: ProbeSite): Promise<string[]> {
  const requested: string[] = [];
  await keepOffline(page);
  await page.route('https://www.naukri.com/**', (route) => {
    const url = route.request().url();
    requested.push(url);
    if (url.includes(NAUKRI_URLS.searchApiPath)) {
      if (site.api === undefined) return route.fulfill({ status: 404, contentType: 'text/plain', body: 'not found' });
      return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(site.api) });
    }
    const call = `<script>fetch('${NAUKRI_URLS.searchApiPath}')</script>`;
    if (url === NAUKRI_URLS.sessionProbe) {
      if (site.redirectTo) return route.fulfill({ status: 302, headers: { location: site.redirectTo } });
      return route.fulfill({ status: 200, contentType: 'text/html', body: html(call + (site.markup ?? '')) });
    }
    return route.fulfill({ status: 200, contentType: 'text/html', body: html(call) });
  });
  return requested;
}

/** The addresses of pages, leaving out the search API calls the pages make. */
const pagesOnly = (requested: string[]): string[] => requested.filter((url) => !url.includes(NAUKRI_URLS.searchApiPath));

describe('probeSession', () => {
  it('reports a session when the search reply says isLoggedIn is true, though the page has no marker', async () => {
    const page = getPage();
    await serveProbe(page, { api: { isLoggedIn: true, jobDetails: [] } });
    expect(await probeSession(page)).toBe(true);
  });

  it('reports no session when the search reply says isLoggedIn is false, though the logged-in marker is on the page', async () => {
    const page = getPage();
    await serveProbe(page, { api: { isLoggedIn: false }, markup: LOGGED_IN_MARKER });
    expect(await probeSession(page)).toBe(false);
  });

  it('opens the probe page rather than the home page', async () => {
    const page = getPage();
    const requested = await serveProbe(page, { api: { isLoggedIn: true } });
    await probeSession(page);
    expect(pagesOnly(requested)).toEqual([NAUKRI_URLS.sessionProbe]);
    expect(page.url()).toBe(NAUKRI_URLS.sessionProbe);
  });

  it('follows a new reply on the next check', async () => {
    const page = getPage();
    const site: ProbeSite = { api: { isLoggedIn: false } };
    await serveProbe(page, site);
    expect(await probeSession(page)).toBe(false);
    site.api = { isLoggedIn: true };
    expect(await probeSession(page)).toBe(true);
  });

  it('falls back to the header marker when the search api never answers with a 200', async () => {
    const page = getPage();
    const site: ProbeSite = {};
    await serveProbe(page, site);
    expect(await probeSession(page, { probeTimeoutMs: 300 })).toBe(false);
    site.markup = LOGGED_IN_MARKER;
    expect(await probeSession(page, { probeTimeoutMs: 300 })).toBe(true);
  });

  it('falls back to the header marker when the reply has no isLoggedIn flag', async () => {
    const page = getPage();
    await serveProbe(page, { api: { jobDetails: [] }, markup: LOGGED_IN_MARKER });
    expect(await probeSession(page, { probeTimeoutMs: 300 })).toBe(true);
  });

  it('falls back to the header marker, within the timeout, when the reply body never finishes arriving', async () => {
    // The body of a reply from a page that has gone is never delivered. A real browser cannot be made to do that on cue, so
    // the page is a stand-in whose reply never finishes.
    const neverFinishes = { json: () => new Promise<never>(() => {}) };
    const standIn = {
      goto: async () => null,
      waitForResponse: async () => neverFinishes,
      evaluate: async () => false,
      url: () => NAUKRI_URLS.sessionProbe,
      waitForTimeout: async () => {},
      locator: () => ({ filter: () => ({ count: async () => 1 }) }),
    } as unknown as Page;
    const started = Date.now();
    expect(await probeSession(standIn, { probeTimeoutMs: 200 })).toBe(true);
    expect(Date.now() - started).toBeLessThan(5000);
  });

  it('is not held up by a search call still in flight from the page that was open before', async () => {
    const page = getPage();
    await serveProbe(page, { api: { isLoggedIn: true } });
    // The home page calls the API as it loads, and the check starts straight after, while that call may still be in flight.
    await page.goto(NAUKRI_URLS.home, { waitUntil: 'domcontentloaded' });
    const started = Date.now();
    expect(await probeSession(page)).toBe(true);
    expect(Date.now() - started).toBeLessThan(5000);
  });

  it('falls back to the header marker, not to the truthiness of a flag that is not a boolean', async () => {
    const page = getPage();
    const site: ProbeSite = { api: { isLoggedIn: 1 } };
    await serveProbe(page, site);
    // A truthy value that is not true is no session on its own...
    expect(await probeSession(page, { probeTimeoutMs: 300 })).toBe(false);
    // ...and a falsy one that is not false is no loss of session.
    site.api = { isLoggedIn: 0 };
    site.markup = LOGGED_IN_MARKER;
    expect(await probeSession(page, { probeTimeoutMs: 300 })).toBe(true);
  });
});

describe('probeSession logging, redirects and refusals', () => {
  it('logs at debug which source answered, when it is given a logger', async () => {
    const page = getPage();
    const site: ProbeSite = { api: { isLoggedIn: true } };
    await serveProbe(page, site);
    const fromReply = captureLogger();
    await probeSession(page, { log: fromReply.log });
    expect(fromReply.lines.join('\n')).toContain('search reply');
    expect(fromReply.lines.join('\n')).not.toContain('header marker');

    delete site.api;
    const fromMarker = captureLogger();
    await probeSession(page, { probeTimeoutMs: 300, log: fromMarker.log });
    expect(fromMarker.lines.join('\n')).toContain('header marker');
    expect(fromMarker.warnings).toEqual([]);
  });

  it('reports no session at once when the probe page redirects to the login page', async () => {
    const page = getPage();
    await serveProbe(page, { api: { isLoggedIn: true }, redirectTo: getLoginUrl() });
    const started = Date.now();
    // No probeTimeoutMs: waiting out the default 15 seconds for a reply that cannot come would take far longer than this.
    expect(await probeSession(page)).toBe(false);
    expect(Date.now() - started).toBeLessThan(5000);
    expect(page.url()).toBe(getLoginUrl());
  });

  it('throws AccessDeniedError on the denied page without waiting for a reply', async () => {
    const page = getPage();
    await keepOffline(page);
    await page.route('https://www.naukri.com/**', (route) => route.fulfill({ status: 200, contentType: 'text/html', body: accessDeniedDocument() }));
    const started = Date.now();
    await expect(probeSession(page)).rejects.toBeInstanceOf(AccessDeniedError);
    expect(Date.now() - started).toBeLessThan(5000);
  });
});

describe('ensureLoggedIn before the first prompt', () => {
  it('shows the home page, where the Login link is, before it asks, though the session check left the window elsewhere', async () => {
    const page = getPage();
    const site: ProbeSite = { api: { isLoggedIn: false } };
    await serveProbe(page, site);
    const seen: string[] = [];
    await ensureLoggedIn(page, {
      waitForEnter: async () => {
        seen.push(page.url());
        // The person logged in, so the next check finds a session.
        site.api = { isLoggedIn: true };
      },
      log: silent,
    });
    expect(seen).toEqual([NAUKRI_URLS.home]);
  });

  it('shows it once, and not again before each later prompt', async () => {
    const page = getPage();
    const site: ProbeSite = { api: { isLoggedIn: false } };
    const requested = await serveProbe(page, site);
    let prompts = 0;
    await ensureLoggedIn(page, {
      waitForEnter: async () => {
        prompts += 1;
        if (prompts === 2) site.api = { isLoggedIn: true };
      },
      log: silent,
    });
    expect(prompts).toBe(2);
    expect(pagesOnly(requested).filter((url) => url === NAUKRI_URLS.home)).toHaveLength(1);
  });

  it('still asks when the home page cannot be opened', async () => {
    const page = getPage();
    await keepOffline(page);
    // Registered last, so it runs first.
    await page.route(NAUKRI_URLS.home, (route) => route.abort());
    const prompts: string[] = [];
    let probes = 0;
    await ensureLoggedIn(page, {
      waitForEnter: async (m) => {
        prompts.push(m);
      },
      log: silent,
      probe: async () => (probes += 1) > 1,
    });
    expect(prompts).toHaveLength(1);
  });

  it('does not open the home page at all when the session check finds a session', async () => {
    const page = getPage();
    const requested = await serveProbe(page, { api: { isLoggedIn: true } });
    await ensureLoggedIn(page, {
      waitForEnter: async () => {
        throw new Error('no prompt expected');
      },
      log: silent,
    });
    expect(pagesOnly(requested)).toEqual([NAUKRI_URLS.sessionProbe]);
  });
});
