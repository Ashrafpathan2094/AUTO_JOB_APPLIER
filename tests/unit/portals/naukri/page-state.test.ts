import { describe, expect, it } from 'vitest';
import { detectJobPageState, isApplySuccessVisible, isLoginRedirect } from '../../../../src/portals/naukri/page-state';
import { hasFixture, loadFixture, useBrowser } from '../../../helpers/browser';

const getPage = useBrowser();

describe('isLoginRedirect', () => {
  it('recognises the login url', () => {
    expect(isLoginRedirect('https://www.naukri.com/nlogin/login?URL=...')).toBe(true);
    expect(isLoginRedirect('https://www.naukri.com/job-listings-x-123')).toBe(false);
  });
});

describe('detectJobPageState', () => {
  it.skipIf(!hasFixture('job-can-apply.html'))('sees a plain apply button', async () => {
    await loadFixture(getPage(), 'job-can-apply.html');
    expect(await detectJobPageState(getPage())).toBe('can_apply');
  });

  it.skipIf(!hasFixture('job-external.html'))('sees an external apply', async () => {
    await loadFixture(getPage(), 'job-external.html');
    expect(await detectJobPageState(getPage())).toBe('external_apply');
  });

  it.skipIf(!hasFixture('job-already-applied.html'))('sees an already applied job', async () => {
    await loadFixture(getPage(), 'job-already-applied.html');
    expect(await detectJobPageState(getPage())).toBe('already_applied');
  });

  it('reports no button on an empty page', async () => {
    await getPage().setContent('<html><body><p>nothing here</p></body></html>');
    expect(await detectJobPageState(getPage())).toBe('no_apply_button');
  });
});

describe('isApplySuccessVisible', () => {
  it.skipIf(!hasFixture('apply-success.html'))('sees the success state', async () => {
    await loadFixture(getPage(), 'apply-success.html');
    expect(await isApplySuccessVisible(getPage())).toBe(true);
  });

  it.skipIf(!hasFixture('job-can-apply.html'))('is false on a job page before applying', async () => {
    await loadFixture(getPage(), 'job-can-apply.html');
    expect(await isApplySuccessVisible(getPage())).toBe(false);
  });
});
