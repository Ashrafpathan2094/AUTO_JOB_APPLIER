import { mkdtemp, readdir, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { QuestionAnswerer } from '../../../../src/core/types';
import { applyToJob, captureScreenshot, outcomeFromQuestionnaire, SessionLostError } from '../../../../src/portals/naukri/apply';
import { fixtureFileUrl, hasFixture, useBrowser } from '../../../helpers/browser';

const getPage = useBrowser();
const answer: QuestionAnswerer = async () => ({ kind: 'unanswered' });
let dir: string;
beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), 'jaa-shots-'));
});
afterEach(async () => {
  await rm(dir, { recursive: true, force: true });
});

const qa = [{ question: { key: 'k', text: 'Q?', type: 'text' as const, required: true }, answer: { text: 'A', source: 'rule' as const } }];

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

  it('throws SessionLostError when a captcha blocks the job page', async () => {
    const job = {
      portal: 'naukri' as const,
      id: '11',
      title: 'Dev',
      company: 'Co',
      url: 'data:text/html,<div id="captcha-box">verify you are human</div>',
    };
    await expect(applyToJob(getPage(), job, { answer, dryRun: false, screenshotDir: dir, runId: 'r', stepTimeoutMs: 500 })).rejects.toBeInstanceOf(
      SessionLostError,
    );
  });
});
