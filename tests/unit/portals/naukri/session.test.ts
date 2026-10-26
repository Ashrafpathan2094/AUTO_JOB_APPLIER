import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Page } from 'playwright';
import { describe, expect, it } from 'vitest';
import { createLogger, type Logger } from '../../../../src/core/logger';
import { AccessDeniedError } from '../../../../src/portals/naukri/page-state';
import { NAUKRI_URLS } from '../../../../src/portals/naukri/selectors';
import { ensureLoggedIn, isLoggedIn, launchNaukri, naukriLaunchOptions, probeSession } from '../../../../src/portals/naukri/session';
import { accessDeniedDocument } from '../../../helpers/access-denied';
import { hasFixture, loadFixture, useBrowser } from '../../../helpers/browser';

const getPage = useBrowser();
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
