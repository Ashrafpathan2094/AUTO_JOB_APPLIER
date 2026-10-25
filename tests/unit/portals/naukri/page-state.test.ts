import { describe, expect, it } from 'vitest';
import {
  detectJobPageState,
  isApplySuccessVisible,
  isCaptchaVisible,
  isLoginRedirect,
  SessionLostError,
} from '../../../../src/portals/naukri/page-state';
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

describe('isCaptchaVisible', () => {
  it('ignores the invisible reCAPTCHA badge and a hidden token input', async () => {
    await getPage().setContent('<div class="grecaptcha-badge">badge</div><input id="captcha-token" type="hidden">');
    expect(await isCaptchaVisible(getPage())).toBe(false);
  });

  it('ignores the badge as Google renders it, with its visible logo and hidden response box', async () => {
    await getPage().setContent(
      '<div class="grecaptcha-badge" style="width:256px;height:60px">' +
        '<div class="grecaptcha-logo" style="width:256px;height:60px"></div>' +
        '<textarea id="g-recaptcha-response" class="g-recaptcha-response" style="display:none"></textarea>' +
        '</div>',
    );
    expect(await isCaptchaVisible(getPage())).toBe(false);
  });

  it('finds a visible challenge even when a hidden token input comes first', async () => {
    await getPage().setContent('<input id="captcha-token" type="hidden"><div class="captcha-challenge">verify</div>');
    expect(await isCaptchaVisible(getPage())).toBe(true);
  });
});

describe('SessionLostError', () => {
  it('records why the session was lost, defaulting to a login redirect', () => {
    const login = new SessionLostError();
    expect(login.kind).toBe('login');
    expect(login.message).toBe('naukri redirected to the login page');
    const captcha = new SessionLostError('captcha');
    expect(captcha.kind).toBe('captcha');
    expect(captcha.message).toBe('naukri is showing a captcha');
  });
});
