import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, sep } from 'node:path';
import type { BrowserContext, Page } from 'playwright';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { parseConfig, type Config } from '../../../../src/config/env';
import { createLogger, type Logger } from '../../../../src/core/logger';
import type { JobRef, QuestionAnswerer } from '../../../../src/core/types';
import type { ApplyOptions, applyToJob } from '../../../../src/portals/naukri/apply';
import { NaukriPortal } from '../../../../src/portals/naukri/naukri-portal';
import { AccessDeniedError, SessionLostError } from '../../../../src/portals/naukri/page-state';
import { buildSearchUrl } from '../../../../src/portals/naukri/search';
import { NAUKRI_URLS } from '../../../../src/portals/naukri/selectors';
import type { SessionOptions } from '../../../../src/portals/naukri/session';
import { FatalPortalError, type ApplyOutcome } from '../../../../src/portals/portal';
import { accessDeniedDocument } from '../../../helpers/access-denied';
import { keepOffline, useBrowser } from '../../../helpers/browser';
import { useLoginServer } from '../../../helpers/login-server';

const getPage = useBrowser();
const getLoginUrl = useLoginServer();
// ensureLoggedIn shows the home page before it asks for a login, so no page in this file may be left to reach the real site.
beforeEach(async () => {
  await keepOffline(getPage());
});
const silent = createLogger('error', { debug() {}, info() {}, warn() {}, error() {} });

let tempDir: string;
beforeAll(async () => {
  tempDir = await mkdtemp(join(tmpdir(), 'jaa-portal-'));
});
afterAll(async () => {
  await rm(tempDir, { recursive: true, force: true });
});

function configFor(dataDir: string, extra: Record<string, string> = {}): Config {
  return parseConfig({
    NAUKRI_KEYWORDS: 'dev',
    AI_PROVIDERS: 'groq',
    AI_GROQ_API_KEY: 'k',
    AI_GROQ_MODEL: 'm',
    DATA_DIR: dataDir,
    ...extra,
  });
}

// Only the paths are derived from this one, so nothing is ever written under ./data-test.
const config = configFor('./data-test');

const trustedJob: JobRef = { portal: 'naukri', id: '1', title: 'Dev', company: 'Co', url: 'https://www.naukri.com/job-listings-x-1' };
const unanswered: QuestionAnswerer = async () => ({ kind: 'unanswered' });
const appliedOutcome: ApplyOutcome = { status: 'applied', qa: [] };
const CAPTCHA_MESSAGE = 'Naukri is showing a captcha. Solve it in the browser window.';
const LOGIN_MESSAGE = 'Log in to Naukri in the browser window.';

/** A logger that keeps what it is given, so a test can check every line and the warnings. */
function captureLogger(): { log: Logger; lines: string[]; warnings: string[] } {
  const lines: string[] = [];
  const warnings: string[] = [];
  const sink = (into?: string[]) => (...args: unknown[]) => {
    const text = args.map(String).join(' ');
    lines.push(text);
    into?.push(text);
  };
  return {
    log: createLogger('debug', { debug: sink(), info: sink(), warn: sink(warnings), error: sink() }),
    lines,
    warnings,
  };
}

/** An applyJob stand-in that plays back `steps` in order: an outcome is returned, an error is thrown. */
function scriptedApply(steps: Array<ApplyOutcome | Error>): {
  applyJob: typeof applyToJob;
  calls: Array<{ job: JobRef; options: ApplyOptions }>;
} {
  const calls: Array<{ job: JobRef; options: ApplyOptions }> = [];
  const applyJob: typeof applyToJob = async (_page, job, options) => {
    calls.push({ job, options });
    const step = steps[calls.length - 1];
    if (step === undefined) throw new Error('applyJob was called more often than the test scripted');
    if (step instanceof Error) throw step;
    return step;
  };
  return { applyJob, calls };
}

interface BuildOptions {
  config?: Config;
  log?: Logger;
  applyJob?: typeof applyToJob;
  /** What each session check reports, in order. Checks past the end report a session. */
  probeResults?: boolean[];
  /** Replaces probeResults when the answer depends on the test's state. */
  probe?: () => Promise<boolean>;
  waitForEnter?: (message: string) => Promise<void>;
}

/** A portal whose browser, session check, and prompt are all stand-ins, plus what they recorded. */
function build(page: Page, options: BuildOptions = {}) {
  const waits: string[] = [];
  const launches: SessionOptions[] = [];
  let probes = 0;
  let closes = 0;
  const probeResults = options.probeResults ?? [];
  const portal = new NaukriPortal({
    config: options.config ?? configFor(tempDir),
    log: options.log ?? silent,
    waitForEnter: async (message) => {
      waits.push(message);
      await options.waitForEnter?.(message);
    },
    launch: async (launchOptions) => {
      launches.push(launchOptions);
      return { context: { close: async () => void (closes += 1) } as unknown as BrowserContext, page };
    },
    probe: async () => {
      const index = probes;
      probes += 1;
      return options.probe ? options.probe() : (probeResults[index] ?? true);
    },
    applyJob: options.applyJob,
  });
  return { portal, waits, launches, probes: () => probes, closes: () => closes };
}

describe('NaukriPortal', () => {
  it('refuses to search or apply before ensureLoggedIn', async () => {
    const portal = new NaukriPortal({ config, log: silent, waitForEnter: async () => {} });
    await expect(async () => {
      for await (const _ of portal.search(config.naukri.filters)) break;
    }).rejects.toThrowError(/ensureLoggedIn/);
    await expect(portal.apply(trustedJob, async () => ({ kind: 'unanswered' }), { runId: 'r' })).rejects.toThrowError(/ensureLoggedIn/);
  });

  it('derives the browser profile and screenshot paths from the data dir', () => {
    const portal = new NaukriPortal({ config, log: silent, waitForEnter: async () => {} });
    expect(portal.paths.userDataDir.split(sep).join('/')).toMatch(/data-test\/browser-profile$/);
    expect(portal.paths.screenshotDir.split(sep).join('/')).toMatch(/data-test\/screenshots$/);
  });

  it('closes quietly when never launched', async () => {
    const portal = new NaukriPortal({ config, log: silent, waitForEnter: async () => {} });
    await expect(portal.close()).resolves.toBeUndefined();
  });

  it('launches once with the profile folder and headless flag, and checks the session on every call', async () => {
    const h = build(getPage(), { config: configFor(tempDir, { HEADLESS: 'true' }) });
    await h.portal.ensureLoggedIn();
    await h.portal.ensureLoggedIn();
    // The apply command has its own SIGINT handler, so the portal's browser must not close itself on Ctrl+C.
    expect(h.launches).toEqual([{ userDataDir: h.portal.paths.userDataDir, headless: true, handleSignals: false }]);
    expect(h.probes()).toBe(2);
  });

  it('closes the browser context once, then refuses to work until it is logged in again', async () => {
    const h = build(getPage());
    await h.portal.ensureLoggedIn();
    await h.portal.close();
    await h.portal.close();
    expect(h.closes()).toBe(1);
    await expect(h.portal.apply(trustedJob, unanswered, { runId: 'r' })).rejects.toThrowError(/ensureLoggedIn/);
  });

  it('gives applyJob the run settings, the answerer, and the screenshot folder', async () => {
    const { log } = captureLogger();
    const script = scriptedApply([appliedOutcome]);
    const h = build(getPage(), { config: configFor(tempDir, { DRY_RUN: 'true' }), log, applyJob: script.applyJob });
    await h.portal.ensureLoggedIn();
    expect(await h.portal.apply(trustedJob, unanswered, { runId: 'run-9' })).toEqual(appliedOutcome);
    expect(script.calls).toHaveLength(1);
    expect(script.calls[0]?.job).toBe(trustedJob);
    expect(script.calls[0]?.options).toMatchObject({
      answer: unanswered,
      dryRun: true,
      screenshotDir: h.portal.paths.screenshotDir,
      runId: 'run-9',
      log,
      // A job link checked before the navigation can still redirect elsewhere, so the landing page is checked too.
      requireTrustedLanding: true,
    });
  });
});

describe('NaukriPortal job links', () => {
  it('skips a job whose link is not on naukri.com before the browser is used, even before login', async () => {
    const { log, warnings } = captureLogger();
    const script = scriptedApply([appliedOutcome]);
    const h = build(getPage(), { log, applyJob: script.applyJob });
    const elsewhere: JobRef = { ...trustedJob, id: '77', url: 'https://evil.example/job' };
    expect(await h.portal.apply(elsewhere, unanswered, { runId: 'r' })).toEqual({
      status: 'skipped',
      reason: 'untrusted_job_url',
      qa: [],
    });
    expect(script.calls).toHaveLength(0);
    expect(h.launches).toHaveLength(0);
    expect(warnings.join('\n')).toContain('77');
    expect(warnings.join('\n')).not.toContain('evil.example');
  });

  it('drops search results whose link is not an https naukri.com address', async () => {
    const page = getPage();
    const { log, lines } = captureLogger();
    const cfg = configFor(tempDir, { NAUKRI_MAX_PAGES: '1' });
    const searchPath = new URL(buildSearchUrl('dev', cfg.naukri.filters, 1)).pathname;
    const results = {
      jobDetails: [
        { jobId: 1, title: 'On naukri', companyName: 'Acme', jdURL: '/job-listings-on-naukri-1' },
        { jobId: 2, title: 'Elsewhere', companyName: 'Acme', jdURL: 'https://evil.example/job-listings-elsewhere-2' },
        { jobId: 3, title: 'Plain http', companyName: 'Acme', jdURL: 'http://www.naukri.com/job-listings-plain-http-3' },
      ],
    };
    await page.route('https://www.naukri.com/**', (route) => {
      const request = route.request();
      if (request.resourceType() === 'document' && new URL(request.url()).pathname === searchPath) {
        const call = `<script>fetch('https://www.naukri.com${NAUKRI_URLS.searchApiPath}?page=1')</script>`;
        return route.fulfill({ status: 200, contentType: 'text/html', body: `<!doctype html><html><body>${call}</body></html>` });
      }
      if (request.url().includes(NAUKRI_URLS.searchApiPath)) {
        return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(results) });
      }
      return route.fulfill({ status: 404, contentType: 'text/plain', body: 'not found' });
    });
    const h = build(page, { config: cfg, log });
    await h.portal.ensureLoggedIn();
    const ids: string[] = [];
    for await (const job of h.portal.search(cfg.naukri.filters)) ids.push(job.id);
    expect(ids).toEqual(['1']);
    expect(lines.some((line) => line.includes('dropped job 2'))).toBe(true);
    expect(lines.some((line) => line.includes('dropped job 3'))).toBe(true);
    expect(lines.join('\n')).not.toContain('evil.example');
  });
});

describe('NaukriPortal session loss during apply', () => {
  it('waits for the captcha to be solved, then retries the job once', async () => {
    const { log, lines } = captureLogger();
    const script = scriptedApply([new SessionLostError('captcha'), appliedOutcome]);
    const cfg = configFor(tempDir, { NAUKRI_EMAIL: 'me@example.com', NAUKRI_PASSWORD: 'secret-pass-123' });
    const h = build(getPage(), { config: cfg, log, applyJob: script.applyJob });
    await h.portal.ensureLoggedIn();
    expect(await h.portal.apply(trustedJob, unanswered, { runId: 'r' })).toEqual(appliedOutcome);
    expect(script.calls).toHaveLength(2);
    expect(h.waits).toEqual([CAPTCHA_MESSAGE]);
    // A captcha is not a login: the only session check is the one at start-up.
    expect(h.probes()).toBe(1);
    expect(lines.join('\n')).not.toContain('secret-pass-123');
  });

  it('logs in again after a login redirect, then retries the job once', async () => {
    const script = scriptedApply([new SessionLostError('login'), appliedOutcome]);
    // Start-up finds a session, the check after the loss finds none and asks you, and the check after your answer finds one.
    const h = build(getPage(), { applyJob: script.applyJob, probeResults: [true, false, true] });
    await h.portal.ensureLoggedIn();
    expect(await h.portal.apply(trustedJob, unanswered, { runId: 'r' })).toEqual(appliedOutcome);
    expect(script.calls).toHaveLength(2);
    expect(h.probes()).toBe(3);
    expect(h.waits).toEqual([LOGIN_MESSAGE]);
  });

  it('returns a session_lost failure when the retry loses the session again', async () => {
    const script = scriptedApply([new SessionLostError('captcha'), new SessionLostError('captcha')]);
    const h = build(getPage(), { applyJob: script.applyJob });
    await h.portal.ensureLoggedIn();
    expect(await h.portal.apply(trustedJob, unanswered, { runId: 'r' })).toEqual({ status: 'failed', reason: 'session_lost', qa: [] });
    expect(script.calls).toHaveLength(2);
    expect(h.waits).toEqual([CAPTCHA_MESSAGE]);
  });

  it('asks the runner to stop when the person cannot be asked for help', async () => {
    const { log, warnings } = captureLogger();
    const script = scriptedApply([new SessionLostError('captcha'), appliedOutcome]);
    const h = build(getPage(), {
      log,
      applyJob: script.applyJob,
      waitForEnter: async () => {
        throw new Error('interrupted');
      },
    });
    await h.portal.ensureLoggedIn();
    expect(await h.portal.apply(trustedJob, unanswered, { runId: 'r' })).toEqual({
      status: 'failed',
      reason: 'session_lost',
      qa: [],
      stopRequested: true,
    });
    expect(script.calls).toHaveLength(1);
    expect(warnings.join('\n')).toContain('interrupted');
  });

  it('lets an error that is not a lost session propagate, from the first attempt or the retry', async () => {
    const first = scriptedApply([new Error('first boom')]);
    const a = build(getPage(), { applyJob: first.applyJob });
    await a.portal.ensureLoggedIn();
    await expect(a.portal.apply(trustedJob, unanswered, { runId: 'r' })).rejects.toThrow('first boom');

    const retry = scriptedApply([new SessionLostError('captcha'), new Error('retry boom')]);
    const b = build(getPage(), { applyJob: retry.applyJob });
    await b.portal.ensureLoggedIn();
    await expect(b.portal.apply(trustedJob, unanswered, { runId: 'r' })).rejects.toThrow('retry boom');
  });
});

describe('NaukriPortal submit attempts across a session loss', () => {
  const lostAfterClick = (kind: 'login' | 'captcha') => new SessionLostError(kind, { submitAttempted: true });

  it('marks the session_lost failure as a submit attempt when the first loss came after the Apply click', async () => {
    const script = scriptedApply([lostAfterClick('captcha'), new SessionLostError('captcha')]);
    const h = build(getPage(), { applyJob: script.applyJob });
    await h.portal.ensureLoggedIn();
    expect(await h.portal.apply(trustedJob, unanswered, { runId: 'r' })).toEqual({
      status: 'failed',
      reason: 'session_lost',
      qa: [],
      submitAttempted: true,
    });
  });

  it('marks the session_lost failure as a submit attempt when the retry lost the session after its own click', async () => {
    const script = scriptedApply([new SessionLostError('captcha'), lostAfterClick('captcha')]);
    const h = build(getPage(), { applyJob: script.applyJob });
    await h.portal.ensureLoggedIn();
    expect(await h.portal.apply(trustedJob, unanswered, { runId: 'r' })).toMatchObject({ reason: 'session_lost', submitAttempted: true });
  });

  it('carries a submit attempt from the first try into the outcome of the retry', async () => {
    const script = scriptedApply([lostAfterClick('login'), { status: 'failed', reason: 'error: net::ERR_FAILED', qa: [] }]);
    const h = build(getPage(), { applyJob: script.applyJob, probeResults: [true, false, true] });
    await h.portal.ensureLoggedIn();
    expect(await h.portal.apply(trustedJob, unanswered, { runId: 'r' })).toEqual({
      status: 'failed',
      reason: 'error: net::ERR_FAILED',
      qa: [],
      submitAttempted: true,
    });
  });

  it('marks the stop-requested failure as a submit attempt when the loss came after the Apply click', async () => {
    const script = scriptedApply([lostAfterClick('captcha')]);
    const h = build(getPage(), {
      applyJob: script.applyJob,
      waitForEnter: async () => {
        throw new Error('interrupted');
      },
    });
    await h.portal.ensureLoggedIn();
    expect(await h.portal.apply(trustedJob, unanswered, { runId: 'r' })).toEqual({
      status: 'failed',
      reason: 'session_lost',
      qa: [],
      stopRequested: true,
      submitAttempted: true,
    });
  });
});

describe('NaukriPortal with the real apply and search flows', () => {
  // This markup must follow the job page selectors in selectors.ts. Update it when the spike changes them.
  const applyingButton = `<button id="apply-button">Apply</button>
<script>
  document.getElementById('apply-button').addEventListener('click', () => {
    const message = document.createElement('div');
    message.className = 'apply-message';
    message.textContent = 'You have successfully applied';
    document.body.appendChild(message);
  });
</script>`;
  const html = (body: string): string => `<!doctype html><html><body>${body}</body></html>`;
  const notFound = { status: 404, contentType: 'text/plain', body: 'not found' };

  it('pauses for a captcha on the job page, then applies once it is solved', async () => {
    const page = getPage();
    let captchaShown = true;
    await page.route('https://www.naukri.com/**', (route) => {
      if (route.request().url() !== trustedJob.url) return route.fulfill(notFound);
      const body = captchaShown ? '<div id="captcha-box">verify you are human</div>' : applyingButton;
      return route.fulfill({ status: 200, contentType: 'text/html', body: html(body) });
    });
    const h = build(page, {
      waitForEnter: async () => {
        captchaShown = false;
      },
    });
    await h.portal.ensureLoggedIn();
    const outcome = await h.portal.apply(trustedJob, unanswered, { runId: 'r' });
    expect(outcome.status).toBe('applied');
    expect(h.waits).toEqual([CAPTCHA_MESSAGE]);
  });

  it('logs in again after the job redirects to login, then applies', async () => {
    const page = getPage();
    let loggedIn = true;
    // The redirect goes to the local login page: a redirect target is not routed, so naukri.com would be reached for real.
    await page.route('https://www.naukri.com/**', (route) => {
      if (route.request().url() !== trustedJob.url) return route.fulfill(notFound);
      if (!loggedIn) return route.fulfill({ status: 302, headers: { location: getLoginUrl() } });
      return route.fulfill({ status: 200, contentType: 'text/html', body: html(applyingButton) });
    });
    const h = build(page, {
      probe: async () => loggedIn,
      waitForEnter: async () => {
        loggedIn = true;
      },
    });
    await h.portal.ensureLoggedIn();
    loggedIn = false;
    const outcome = await h.portal.apply(trustedJob, unanswered, { runId: 'r' });
    expect(outcome.status).toBe('applied');
    expect(h.waits).toEqual([LOGIN_MESSAGE]);
  });

  it('logs in again when the search is redirected to login, then carries on with the same page', async () => {
    const page = getPage();
    const cfg = configFor(tempDir, { NAUKRI_MAX_PAGES: '1' });
    const searchPath = new URL(buildSearchUrl('dev', cfg.naukri.filters, 1)).pathname;
    let loggedIn = true;
    await page.route('https://www.naukri.com/**', (route) => {
      const request = route.request();
      if (request.resourceType() === 'document' && new URL(request.url()).pathname === searchPath) {
        if (!loggedIn) return route.fulfill({ status: 302, headers: { location: getLoginUrl() } });
        const call = `<script>fetch('https://www.naukri.com${NAUKRI_URLS.searchApiPath}?page=1')</script>`;
        return route.fulfill({ status: 200, contentType: 'text/html', body: html(call) });
      }
      if (request.url().includes(NAUKRI_URLS.searchApiPath)) {
        const jobs = [{ jobId: 5, title: 'Dev', companyName: 'Acme', jdURL: '/job-listings-dev-5' }];
        return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ jobDetails: jobs }) });
      }
      return route.fulfill(notFound);
    });
    const h = build(page, {
      config: cfg,
      probe: async () => loggedIn,
      waitForEnter: async () => {
        loggedIn = true;
      },
    });
    await h.portal.ensureLoggedIn();
    loggedIn = false;
    const ids: string[] = [];
    for await (const job of h.portal.search(cfg.naukri.filters)) ids.push(job.id);
    expect(ids).toEqual(['5']);
    expect(h.waits).toEqual([LOGIN_MESSAGE]);
  });

  it('pauses for a captcha on the search page, then carries on with the same page', async () => {
    const page = getPage();
    const cfg = configFor(tempDir, { NAUKRI_MAX_PAGES: '1' });
    const searchPath = new URL(buildSearchUrl('dev', cfg.naukri.filters, 1)).pathname;
    let captchaShown = true;
    await page.route('https://www.naukri.com/**', (route) => {
      const request = route.request();
      if (request.resourceType() === 'document' && new URL(request.url()).pathname === searchPath) {
        const call = `<script>fetch('https://www.naukri.com${NAUKRI_URLS.searchApiPath}?page=1')</script>`;
        const body = captchaShown ? '<div id="captcha-box">verify you are human</div>' : call;
        return route.fulfill({ status: 200, contentType: 'text/html', body: html(body) });
      }
      if (request.url().includes(NAUKRI_URLS.searchApiPath)) {
        const jobs = [{ jobId: 5, title: 'Dev', companyName: 'Acme', jdURL: '/job-listings-dev-5' }];
        return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ jobDetails: jobs }) });
      }
      return route.fulfill(notFound);
    });
    const h = build(page, {
      config: cfg,
      waitForEnter: async () => {
        captchaShown = false;
      },
    });
    await h.portal.ensureLoggedIn();
    const ids: string[] = [];
    for await (const job of h.portal.search(cfg.naukri.filters)) ids.push(job.id);
    expect(ids).toEqual(['5']);
    expect(h.waits).toEqual([CAPTCHA_MESSAGE]);
    // A captcha is not a login: the only session check is the one at start-up.
    expect(h.probes()).toBe(1);
  });
});

describe('NaukriPortal when Naukri refuses the browser', () => {
  const notFound = { status: 404, contentType: 'text/plain', body: 'not found' };

  it('lets the error from applyJob propagate, from the first attempt or the retry, without asking for a login', async () => {
    const denied = new AccessDeniedError();
    const first = scriptedApply([denied]);
    const a = build(getPage(), { applyJob: first.applyJob });
    await a.portal.ensureLoggedIn();
    await expect(a.portal.apply(trustedJob, unanswered, { runId: 'r' })).rejects.toBe(denied);
    expect(first.calls).toHaveLength(1);
    expect(a.waits).toEqual([]);

    const retry = scriptedApply([new SessionLostError('captcha'), denied]);
    const b = build(getPage(), { applyJob: retry.applyJob });
    await b.portal.ensureLoggedIn();
    await expect(b.portal.apply(trustedJob, unanswered, { runId: 'r' })).rejects.toBe(denied);
    expect(retry.calls).toHaveLength(2);
    expect(b.waits).toEqual([CAPTCHA_MESSAGE]);
  });

  it('ends the run with the error when Naukri refuses the browser while the session is restored', async () => {
    const denied = new AccessDeniedError();
    const { log, warnings } = captureLogger();
    const script = scriptedApply([new SessionLostError('login'), appliedOutcome]);
    let checks = 0;
    const h = build(getPage(), {
      log,
      applyJob: script.applyJob,
      // Start-up finds a session. The check made to restore it after the loss is refused.
      probe: async () => {
        checks += 1;
        if (checks > 1) throw denied;
        return true;
      },
    });
    await h.portal.ensureLoggedIn();
    await expect(h.portal.apply(trustedJob, unanswered, { runId: 'r' })).rejects.toBe(denied);
    // The job was not tried again, nobody was asked to log in, and nothing was reported as a failed session.
    expect(script.calls).toHaveLength(1);
    expect(h.waits).toEqual([]);
    expect(warnings.join('\n')).not.toContain('could not restore the session');
  });

  it('ends the run with any fatal portal error raised while the session is restored', async () => {
    const fatal = new FatalPortalError('no login or retry can fix this');
    const script = scriptedApply([new SessionLostError('captcha'), appliedOutcome]);
    const h = build(getPage(), {
      applyJob: script.applyJob,
      waitForEnter: async () => {
        throw fatal;
      },
    });
    await h.portal.ensureLoggedIn();
    await expect(h.portal.apply(trustedJob, unanswered, { runId: 'r' })).rejects.toBe(fatal);
    expect(script.calls).toHaveLength(1);
  });

  it('stops on a denied job page with the error, without asking for a login', async () => {
    const page = getPage();
    await page.route('https://www.naukri.com/**', (route) => {
      if (route.request().url() !== trustedJob.url) return route.fulfill(notFound);
      return route.fulfill({ status: 200, contentType: 'text/html', body: accessDeniedDocument() });
    });
    const h = build(page);
    await h.portal.ensureLoggedIn();
    await expect(h.portal.apply(trustedJob, unanswered, { runId: 'r' })).rejects.toBeInstanceOf(AccessDeniedError);
    expect(h.waits).toEqual([]);
  });

  it('ends a search on a denied results page with the error, without asking for a login', async () => {
    const page = getPage();
    const cfg = configFor(tempDir, { NAUKRI_MAX_PAGES: '1' });
    const searchPath = new URL(buildSearchUrl('dev', cfg.naukri.filters, 1)).pathname;
    await page.route('https://www.naukri.com/**', (route) => {
      const request = route.request();
      if (request.resourceType() === 'document' && new URL(request.url()).pathname === searchPath) {
        return route.fulfill({ status: 200, contentType: 'text/html', body: accessDeniedDocument() });
      }
      return route.fulfill(notFound);
    });
    const h = build(page, { config: cfg });
    await h.portal.ensureLoggedIn();
    const search = async () => {
      for await (const _job of h.portal.search(cfg.naukri.filters)) break;
    };
    await expect(search()).rejects.toBeInstanceOf(AccessDeniedError);
    expect(h.waits).toEqual([]);
    // Only the start-up check: the error did not send the portal back to the login.
    expect(h.probes()).toBe(1);
  });
});

describe('NaukriPortal session check', () => {
  it('reads the session from the probe page search reply when no check is injected, and asks once when it says logged out', async () => {
    const page = getPage();
    let loggedIn = false;
    const pages: string[] = [];
    await page.route('https://www.naukri.com/**', (route) => {
      const url = route.request().url();
      if (url.includes(NAUKRI_URLS.searchApiPath)) {
        return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ isLoggedIn: loggedIn }) });
      }
      pages.push(url);
      const call = `<script>fetch('${NAUKRI_URLS.searchApiPath}')</script>`;
      return route.fulfill({ status: 200, contentType: 'text/html', body: `<!doctype html><html><body>${call}</body></html>` });
    });
    const waits: string[] = [];
    const portal = new NaukriPortal({
      config: configFor(tempDir),
      log: silent,
      waitForEnter: async (message) => {
        waits.push(message);
        loggedIn = true;
      },
      launch: async () => ({ context: { close: async () => {} } as unknown as BrowserContext, page }),
    });
    await portal.ensureLoggedIn();
    expect(waits).toEqual([LOGIN_MESSAGE]);
    // The probe page, the home page the person logs in from, then the probe page again once they say they have.
    expect(pages).toEqual([NAUKRI_URLS.sessionProbe, NAUKRI_URLS.home, NAUKRI_URLS.sessionProbe]);
    await portal.close();
  });
});
