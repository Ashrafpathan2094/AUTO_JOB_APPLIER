import { mkdtemp, readdir, rm } from 'node:fs/promises';
import { createServer as createHttpServer, type Server as HttpServer } from 'node:http';
import { createServer, type AddressInfo, type Socket } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { describeFailure as sharedDescribeFailure } from '../../../../src/core/failure-text';
import type { QuestionAnswerer } from '../../../../src/core/types';
import {
  applyToJob,
  captureScreenshot,
  describeFailure,
  outcomeFromQuestionnaire,
  SessionLostError,
} from '../../../../src/portals/naukri/apply';
import { AccessDeniedError } from '../../../../src/portals/naukri/page-state';
import { DRY_RUN_REASON } from '../../../../src/portals/portal';
import { accessDeniedDocument } from '../../../helpers/access-denied';
import { fixtureFileUrl, hasFixture, useBrowser } from '../../../helpers/browser';
import { useLoginServer } from '../../../helpers/login-server';

const getPage = useBrowser();
const getLoginUrl = useLoginServer();
const answer: QuestionAnswerer = async () => ({ kind: 'unanswered' });
let dir: string;
beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), 'jaa-shots-'));
});
afterEach(async () => {
  await rm(dir, { recursive: true, force: true });
});

const qa = [{ question: { key: 'k', text: 'Q?', type: 'text' as const, required: true }, answer: { text: 'A', source: 'rule' as const } }];
const captchaUrl = 'data:text/html,<div id="captcha-box">verify you are human</div>';

/** Resolves with the reason a promise rejects with, and fails the test if the promise resolves. */
async function rejectionOf(promise: Promise<unknown>): Promise<unknown> {
  try {
    await promise;
  } catch (err) {
    return err;
  }
  throw new Error('expected the promise to reject');
}

/** A data: address for a whole html document. The html is percent-encoded so the # in a selector cannot cut the url short. */
function documentUrl(html: string): string {
  return `data:text/html;charset=utf-8,${encodeURIComponent(html)}`;
}

/**
 * Job pages for the click tests. The markup follows the selector hypotheses in selectors.ts (#apply-button and
 * .apply-message), so it must change with them.
 */
function jobPage(body: string): string {
  return documentUrl(`<html><body>${body}</body></html>`);
}

const clickSpyButton = `<button id="apply-button">Apply</button>
<script>
  document.getElementById('apply-button').addEventListener('click', () => window.recordClick());
</script>`;

const applyingButton = `<button id="apply-button">Apply</button>
<script>
  document.getElementById('apply-button').addEventListener('click', () => {
    const message = document.createElement('div');
    message.className = 'apply-message';
    message.textContent = 'You have successfully applied';
    document.body.appendChild(message);
  });
</script>`;

describe('outcomeFromQuestionnaire', () => {
  it('maps every questionnaire end to an outcome', () => {
    expect(outcomeFromQuestionnaire({ end: 'success', qa })).toEqual({ status: 'applied', qa });
    expect(outcomeFromQuestionnaire({ end: 'dry_run', qa })).toEqual({ status: 'skipped', reason: 'dry_run', qa });
    expect(outcomeFromQuestionnaire({ end: 'skip_job', qa })).toEqual({ status: 'skipped', reason: 'skipped_by_user', qa });
    expect(outcomeFromQuestionnaire({ end: 'stop_run', qa })).toEqual({ status: 'skipped', reason: 'stopped_by_user', qa, stopRequested: true });
    expect(outcomeFromQuestionnaire({ end: 'unanswered', qa })).toEqual({ status: 'failed', reason: 'unanswered_question', qa });
    expect(outcomeFromQuestionnaire({ end: 'fill_not_accepted', qa })).toEqual({ status: 'failed', reason: 'fill_not_accepted', qa });
    expect(outcomeFromQuestionnaire({ end: 'drawer_closed', qa })).toEqual({ status: 'failed', reason: 'no_outcome', qa });
    expect(outcomeFromQuestionnaire({ end: 'timeout', qa })).toEqual({ status: 'failed', reason: 'no_outcome', qa });
  });
});

describe('describeFailure', () => {
  it('is the shared helper from core, re-exported rather than copied', () => {
    expect(describeFailure).toBe(sharedDescribeFailure);
  });

  it('keeps the first line, drops the call log that echoes typed values, and strips terminal controls', () => {
    const error = new Error('\u001b[31mlocator.fill: Timeout 30000ms exceeded.\u001b[0m\nCall log:\n  - fill("secret-answer-42")');
    const text = describeFailure(error);
    expect(text).toContain('Timeout 30000ms exceeded');
    expect(text).not.toContain('secret-answer-42');
    expect(text).not.toContain('\n');
    expect(text).not.toContain('\u001b');
  });

  it('caps the text at 200 characters and accepts values that are not errors', () => {
    expect(describeFailure(new Error('x'.repeat(500)))).toHaveLength(200);
    expect(describeFailure('plain text')).toBe('plain text');
  });
});

describe('captureScreenshot', () => {
  it('writes a png and returns the relative path', async () => {
    const page = getPage();
    await page.setContent('<html><body><h1>hi</h1></body></html>');
    const rel = await captureScreenshot(page, dir, 'run-1.png');
    expect(rel).toBe('screenshots/run-1.png');
    expect(await readdir(dir)).toEqual(['run-1.png']);
  });
});

describe('applyToJob', () => {
  it('skips a page without an apply button and resets the tab', async () => {
    const page = getPage();
    await page.setContent('<html><body><p>nothing</p></body></html>');
    const dataUrl = 'data:text/html,<html><body><p>no button here</p></body></html>';
    const job = { portal: 'naukri' as const, id: '7', title: 'Dev', company: 'Co', url: dataUrl };
    const outcome = await applyToJob(page, job, { answer, dryRun: false, screenshotDir: dir, runId: 'r', stepTimeoutMs: 500 });
    expect(outcome).toEqual({ status: 'skipped', reason: 'no_apply_button', qa: [] });
    expect(page.url()).toBe('about:blank');
  });

  it.skipIf(!hasFixture('job-external.html'))('skips an external apply', async () => {
    const job = { portal: 'naukri' as const, id: '8', title: 'Dev', company: 'Co', url: fixtureFileUrl('job-external.html') };
    const outcome = await applyToJob(getPage(), job, { answer, dryRun: false, screenshotDir: dir, runId: 'r', stepTimeoutMs: 500 });
    expect(outcome).toMatchObject({ status: 'skipped', reason: 'external_apply' });
  });

  it.skipIf(!hasFixture('job-already-applied.html'))('skips an already applied job', async () => {
    const job = { portal: 'naukri' as const, id: '9', title: 'Dev', company: 'Co', url: fixtureFileUrl('job-already-applied.html') };
    const outcome = await applyToJob(getPage(), job, { answer, dryRun: false, screenshotDir: dir, runId: 'r', stepTimeoutMs: 500 });
    expect(outcome).toMatchObject({ status: 'skipped', reason: 'already_applied' });
  });

  it('records a failure with a screenshot when navigation fails', async () => {
    const job = { portal: 'naukri' as const, id: '10', title: 'Dev', company: 'Co', url: 'http://127.0.0.1:1/unreachable' };
    const outcome = await applyToJob(getPage(), job, { answer, dryRun: false, screenshotDir: dir, runId: 'r', stepTimeoutMs: 500 });
    expect(outcome.status).toBe('failed');
    expect(outcome.reason).toMatch(/^error:/);
    expect(outcome.screenshot).toBe('screenshots/r-10.png');
  });

  it('keeps the screenshot file name to letters, digits, underscores and hyphens', async () => {
    const job = { portal: 'naukri' as const, id: '../14', title: 'Dev', company: 'Co', url: 'http://127.0.0.1:1/unreachable' };
    const outcome = await applyToJob(getPage(), job, { answer, dryRun: false, screenshotDir: dir, runId: 'run 1/x', stepTimeoutMs: 500 });
    expect(outcome.screenshot).toBe('screenshots/run_1_x-___14.png');
    expect(await readdir(dir)).toEqual(['run_1_x-___14.png']);
  });

  it('bounds a job page that never answers and leaves the tab on about:blank', async () => {
    const sockets = new Set<Socket>();
    const server = createServer((socket) => {
      sockets.add(socket);
      socket.on('close', () => sockets.delete(socket));
    });
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()));
    try {
      const { port } = server.address() as AddressInfo;
      const page = getPage();
      const job = { portal: 'naukri' as const, id: '13', title: 'Dev', company: 'Co', url: `http://127.0.0.1:${port}/job` };
      const started = Date.now();
      const outcome = await applyToJob(page, job, {
        answer,
        dryRun: false,
        screenshotDir: dir,
        runId: 'r',
        navigationTimeoutMs: 1000,
        stepTimeoutMs: 500,
      });
      expect(outcome.status).toBe('failed');
      expect(outcome.reason).toMatch(/Timeout/);
      expect(Date.now() - started).toBeLessThan(10000);
      expect(page.url()).toBe('about:blank');
    } finally {
      for (const socket of sockets) socket.destroy();
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  });

  it('throws a captcha SessionLostError and keeps the captcha page open', async () => {
    const page = getPage();
    const job = { portal: 'naukri' as const, id: '11', title: 'Dev', company: 'Co', url: captchaUrl };
    const error = await rejectionOf(applyToJob(page, job, { answer, dryRun: false, screenshotDir: dir, runId: 'r', stepTimeoutMs: 500 }));
    expect(error).toBeInstanceOf(SessionLostError);
    // The captcha showed before the Apply click, so nothing can have been submitted.
    expect(error).toMatchObject({ kind: 'captcha', submitAttempted: false });
    expect(page.url()).toBe(captchaUrl);
  });

  it('throws a login SessionLostError and keeps the login page open when the job redirects to login', async () => {
    const page = getPage();
    // The redirect goes to the local login page: a redirect target is not routed, so naukri.com would be reached for real.
    await page.route('https://www.naukri.com/**', (route) => {
      if (route.request().url() === 'https://www.naukri.com/job-listings-x-9') {
        return route.fulfill({ status: 302, headers: { location: getLoginUrl() } });
      }
      return route.fulfill({ status: 404, contentType: 'text/plain', body: 'not found' });
    });
    const job = { portal: 'naukri' as const, id: '9', title: 'Dev', company: 'Co', url: 'https://www.naukri.com/job-listings-x-9' };
    const error = await rejectionOf(applyToJob(page, job, { answer, dryRun: false, screenshotDir: dir, runId: 'r', stepTimeoutMs: 500 }));
    expect(error).toBeInstanceOf(SessionLostError);
    expect(error).toMatchObject({ kind: 'login' });
    expect(page.url()).toBe(getLoginUrl());
  });
});

describe('applyToJob click branches', () => {
  it('does not click Apply on a dry run', async () => {
    const page = getPage();
    let clicks = 0;
    await page.exposeFunction('recordClick', () => {
      clicks += 1;
    });
    const job = { portal: 'naukri' as const, id: '16', title: 'Dev', company: 'Co', url: jobPage(clickSpyButton) };
    const outcome = await applyToJob(page, job, { answer, dryRun: true, screenshotDir: dir, runId: 'r', stepTimeoutMs: 500 });
    expect(outcome).toEqual({ status: 'skipped', reason: DRY_RUN_REASON, qa: [] });
    expect(clicks).toBe(0);
  });

  it('reports applied when the click shows the success message', async () => {
    const job = { portal: 'naukri' as const, id: '17', title: 'Dev', company: 'Co', url: jobPage(applyingButton) };
    const outcome = await applyToJob(getPage(), job, { answer, dryRun: false, screenshotDir: dir, runId: 'r', stepTimeoutMs: 500 });
    expect(outcome.status).toBe('applied');
    expect(outcome.submitAttempted).toBe(true);
  });

  it('fails with no_outcome and a screenshot when the click does nothing', async () => {
    const page = getPage();
    let clicks = 0;
    await page.exposeFunction('recordClick', () => {
      clicks += 1;
    });
    const job = { portal: 'naukri' as const, id: '12', title: 'Dev', company: 'Co', url: jobPage(clickSpyButton) };
    const outcome = await applyToJob(page, job, { answer, dryRun: false, screenshotDir: dir, runId: 'r', stepTimeoutMs: 500 });
    // The click happened, so the job may have been submitted even though no success marker was seen.
    expect(outcome).toMatchObject({ status: 'failed', reason: 'no_outcome', screenshot: 'screenshots/r-12.png', submitAttempted: true });
    expect(clicks).toBe(1);
    expect(await readdir(dir)).toEqual(['r-12.png']);
  });
});

describe('applyToJob with a hidden twin or a blocked button', () => {
  it('clicks the visible apply button when a hidden one comes first', async () => {
    const body = `<button id="apply-button" style="display:none">Apply</button>
<button class="apply-button">Apply</button>
<script>
  document.querySelector('button.apply-button').addEventListener('click', () => {
    const message = document.createElement('div');
    message.className = 'apply-message';
    message.textContent = 'You have successfully applied';
    document.body.appendChild(message);
  });
</script>`;
    const job = { portal: 'naukri' as const, id: '40', title: 'Dev', company: 'Co', url: jobPage(body) };
    const started = Date.now();
    const outcome = await applyToJob(getPage(), job, { answer, dryRun: false, screenshotDir: dir, runId: 'r', stepTimeoutMs: 1000 });
    expect(outcome).toMatchObject({ status: 'applied', submitAttempted: true });
    expect(Date.now() - started).toBeLessThan(10000);
  });

  it('gives up on an Apply click that cannot land within the step timeout, and does not count it as an attempt', async () => {
    // A transparent overlay takes the click, so Playwright keeps waiting for the button to receive it.
    const body = '<button id="apply-button">Apply</button><div style="position:fixed;inset:0"></div>';
    const job = { portal: 'naukri' as const, id: '41', title: 'Dev', company: 'Co', url: jobPage(body) };
    const started = Date.now();
    const outcome = await applyToJob(getPage(), job, { answer, dryRun: false, screenshotDir: dir, runId: 'r', stepTimeoutMs: 500 });
    expect(outcome.status).toBe('failed');
    expect(outcome.reason).toMatch(/^error: .*Timeout 500ms exceeded/);
    expect(outcome.submitAttempted).toBeUndefined();
    expect(Date.now() - started).toBeLessThan(10000);
  });
});

/**
 * A local page with an apply button, standing in for a site off naukri.com that a job link redirects to. page.route does
 * not see the target of a redirect, so the target has to be served for real.
 */
function useOffSitePage(html: string): () => string {
  let server: HttpServer | undefined;
  let url: string | undefined;
  beforeAll(async () => {
    const created = createHttpServer((_request, response) => {
      response.writeHead(200, { 'content-type': 'text/html' });
      response.end(html);
    });
    server = created;
    await new Promise<void>((resolve) => created.listen(0, '127.0.0.1', () => resolve()));
    url = `http://127.0.0.1:${(created.address() as AddressInfo).port}/elsewhere`;
  });
  afterAll(async () => {
    const closing = server;
    if (!closing) return;
    closing.closeAllConnections();
    await new Promise<void>((resolve) => closing.close(() => resolve()));
  });
  return () => {
    if (!url) throw new Error('the off-site page is only available inside a test');
    return url;
  };
}

describe('applyToJob landing check', () => {
  const getOffSiteUrl = useOffSitePage(`<html><body>${clickSpyButton}</body></html>`);
  const jobUrl = 'https://www.naukri.com/job-listings-x-21';
  const job = { portal: 'naukri' as const, id: '21', title: 'Dev', company: 'Co', url: jobUrl };

  /** Redirects the job link to the off-site page and counts clicks on its apply button. */
  async function redirectOffSite() {
    const page = getPage();
    const clicks = { count: 0 };
    await page.exposeFunction('recordClick', () => {
      clicks.count += 1;
    });
    await page.route('https://www.naukri.com/**', (route) => {
      if (route.request().url() === jobUrl) return route.fulfill({ status: 302, headers: { location: getOffSiteUrl() } });
      return route.fulfill({ status: 404, contentType: 'text/plain', body: 'not found' });
    });
    return { page, clicks };
  }

  it('skips a job whose page lands off naukri.com before clicking anything, when a trusted landing is required', async () => {
    const { page, clicks } = await redirectOffSite();
    const outcome = await applyToJob(page, job, {
      answer,
      dryRun: false,
      screenshotDir: dir,
      runId: 'r',
      stepTimeoutMs: 500,
      requireTrustedLanding: true,
    });
    expect(outcome).toEqual({ status: 'skipped', reason: 'redirected_off_site', qa: [] });
    expect(clicks.count).toBe(0);
    expect(page.url()).toBe('about:blank');
  });

  it('follows the redirect when no trusted landing is required, as tests with local pages need', async () => {
    const { page, clicks } = await redirectOffSite();
    const outcome = await applyToJob(page, job, { answer, dryRun: false, screenshotDir: dir, runId: 'r', stepTimeoutMs: 500 });
    expect(outcome).toMatchObject({ status: 'failed', reason: 'no_outcome' });
    expect(clicks.count).toBe(1);
  });
});

describe('applyToJob submit attempts', () => {
  const base = { portal: 'naukri' as const, title: 'Dev', company: 'Co' };

  it('leaves submitAttempted off every outcome reached before the Apply click', async () => {
    const page = getPage();
    const options = { answer, screenshotDir: dir, runId: 'r', stepTimeoutMs: 500 };
    const noButton = await applyToJob(page, { ...base, id: '30', url: jobPage('<p>no button here</p>') }, { ...options, dryRun: false });
    const dryRun = await applyToJob(page, { ...base, id: '31', url: jobPage(applyingButton) }, { ...options, dryRun: true });
    // A loopback that drops instead of refusing would wait out the 30 second default, past the 20 second test timeout.
    const unreachable = await applyToJob(
      page,
      { ...base, id: '32', url: 'http://127.0.0.1:1/unreachable' },
      { ...options, dryRun: false, navigationTimeoutMs: 5000 },
    );
    expect([noButton, dryRun, unreachable].map((o) => [o.status, o.reason?.split(':')[0], o.submitAttempted])).toEqual([
      ['skipped', 'no_apply_button', undefined],
      ['skipped', DRY_RUN_REASON, undefined],
      ['failed', 'error', undefined],
    ]);
  });

  it('marks an error thrown after the Apply click as a submit attempt', async () => {
    const opensDrawer = `<button id="apply-button">Apply</button>
<script>
  document.getElementById('apply-button').addEventListener('click', () => {
    document.body.insertAdjacentHTML('beforeend',
      '<div class="chatbot_Drawer"><div class="botMsg">Your name?</div><div class="textArea" contenteditable="true" style="min-height:24px"></div></div>');
  });
</script>`;
    const broken: QuestionAnswerer = async () => {
      throw new Error('the answerer broke');
    };
    const job = { ...base, id: '33', url: jobPage(opensDrawer) };
    const outcome = await applyToJob(getPage(), job, { answer: broken, dryRun: false, screenshotDir: dir, runId: 'r', stepTimeoutMs: 2000 });
    expect(outcome).toMatchObject({ status: 'failed', reason: 'error: the answerer broke', submitAttempted: true });
  });

  it('marks a session lost after the Apply click as a submit attempt', async () => {
    const showsCaptcha = `<button id="apply-button">Apply</button>
<script>
  document.getElementById('apply-button').addEventListener('click', () => {
    document.body.insertAdjacentHTML('beforeend', '<div id="captcha-box">verify you are human</div>');
  });
</script>`;
    const job = { ...base, id: '34', url: jobPage(showsCaptcha) };
    const error = await rejectionOf(applyToJob(getPage(), job, { answer, dryRun: false, screenshotDir: dir, runId: 'r', stepTimeoutMs: 500 }));
    expect(error).toBeInstanceOf(SessionLostError);
    expect(error).toMatchObject({ kind: 'captcha', submitAttempted: true });
  });
});

describe('applyToJob job page markers', () => {
  it.each([
    ['an external apply', '<button id="company-site-button">Apply on company site</button>', 'external_apply'],
    ['an already applied', '<div id="already-applied">Applied</div>', 'already_applied'],
  ])('classifies %s page without waiting for the apply button', async (_label, body, reason) => {
    const job = { portal: 'naukri' as const, id: '15', title: 'Dev', company: 'Co', url: jobPage(body) };
    const started = Date.now();
    const outcome = await applyToJob(getPage(), job, { answer, dryRun: false, screenshotDir: dir, runId: 'r' });
    expect(outcome).toEqual({ status: 'skipped', reason, qa: [] });
    expect(Date.now() - started).toBeLessThan(5000);
  });
});

describe('applyToJob when Naukri refuses the browser', () => {
  // The page carries an Apply button, so a click on it would show up in the count.
  const deniedJob = { portal: 'naukri' as const, id: '50', title: 'Dev', company: 'Co', url: documentUrl(accessDeniedDocument(clickSpyButton)) };

  it.each([false, true])('throws AccessDeniedError without a click or a screenshot, and leaves the denied page open (dry run: %s)', async (dryRun) => {
    const page = getPage();
    let clicks = 0;
    await page.exposeFunction('recordClick', () => {
      clicks += 1;
    });
    const error = await rejectionOf(applyToJob(page, deniedJob, { answer, dryRun, screenshotDir: dir, runId: 'r', stepTimeoutMs: 500 }));
    expect(error).toBeInstanceOf(AccessDeniedError);
    expect(clicks).toBe(0);
    // Nothing was clicked, so nothing can have been submitted.
    expect(error).not.toHaveProperty('submitAttempted');
    expect(page.url()).toBe(deniedJob.url);
    // The run ends with this error and no record is written, so a screenshot would have nothing to belong to.
    expect(await readdir(dir)).toEqual([]);
  });

  it('throws for a denied page on naukri.com when a trusted landing is required, as the portal requires', async () => {
    const page = getPage();
    const url = 'https://www.naukri.com/job-listings-x-52';
    await page.route('https://www.naukri.com/**', (route) =>
      route.fulfill({ status: 200, contentType: 'text/html', body: accessDeniedDocument(clickSpyButton) }),
    );
    let clicks = 0;
    await page.exposeFunction('recordClick', () => {
      clicks += 1;
    });
    const job = { ...deniedJob, id: '52', url };
    const options = { answer, dryRun: false, screenshotDir: dir, runId: 'r', stepTimeoutMs: 500, requireTrustedLanding: true };
    await expect(applyToJob(page, job, options)).rejects.toBeInstanceOf(AccessDeniedError);
    expect(clicks).toBe(0);
  });
});

describe('applyToJob landing on another site that refuses the browser', () => {
  const getOffSiteUrl = useOffSitePage(accessDeniedDocument());

  it('skips the job as redirected_off_site: another site refusing the browser is not Naukri refusing it', async () => {
    const page = getPage();
    const jobUrl = 'https://www.naukri.com/job-listings-x-51';
    await page.route('https://www.naukri.com/**', (route) => {
      if (route.request().url() === jobUrl) return route.fulfill({ status: 302, headers: { location: getOffSiteUrl() } });
      return route.fulfill({ status: 404, contentType: 'text/plain', body: 'not found' });
    });
    const job = { portal: 'naukri' as const, id: '51', title: 'Dev', company: 'Co', url: jobUrl };
    const outcome = await applyToJob(page, job, {
      answer,
      dryRun: false,
      screenshotDir: dir,
      runId: 'r',
      stepTimeoutMs: 500,
      requireTrustedLanding: true,
    });
    expect(outcome).toEqual({ status: 'skipped', reason: 'redirected_off_site', qa: [] });
  });
});
