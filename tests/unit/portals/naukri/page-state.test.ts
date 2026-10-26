import { describe, expect, it } from 'vitest';
import {
  detectJobPageState,
  isApplySuccessVisible,
  isCaptchaVisible,
  isLoginRedirect,
  isNaukriJobUrl,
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

describe('isNaukriJobUrl', () => {
  it.each(['https://www.naukri.com/job-listings-x-1', 'https://naukri.com/x'])('accepts %s', (url) => {
    expect(isNaukriJobUrl(url)).toBe(true);
  });

  it.each([
    'http://www.naukri.com/x',
    'https://evil.example/x',
    'https://naukri.com.evil.example/x',
    'https://evilnaukri.com/x',
    'https://naukri.com@evil.example/x',
    'https://evil.example/?next=https://www.naukri.com/x',
    'data:text/html,x',
    'javascript:alert(1)',
    'file:///x',
    '//www.naukri.com/x',
    'not a url',
    '',
  ])('rejects %s', (url) => {
    expect(isNaukriJobUrl(url)).toBe(false);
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

describe('detectJobPageState with a hidden match first', () => {
  // This markup must follow the job page selectors in selectors.ts. Update it when the spike changes them.
  it.each([
    [
      'finds a visible apply button after a hidden one',
      '<button id="apply-button" style="display:none">Apply</button><button class="apply-button">Apply</button>',
      'can_apply',
    ],
    [
      'finds a visible apply button that repeats the hidden one id',
      '<button id="apply-button" style="display:none">Apply</button><button id="apply-button">Apply</button>',
      'can_apply',
    ],
    [
      'finds a visible already applied marker after a hidden one',
      '<div id="already-applied" style="display:none">Applied</div><div class="already-applied">Applied</div>',
      'already_applied',
    ],
    [
      'finds a visible external apply button after a hidden one',
      '<button id="company-site-button" style="display:none">Apply on company site</button><button class="company-site-button">Apply on company site</button>',
      'external_apply',
    ],
    [
      'reads the label from the visible apply button, not the hidden one before it',
      '<button id="apply-button" style="display:none">Applied</button><button class="apply-button">Apply</button>',
      'can_apply',
    ],
    [
      'reads an external apply label from the visible apply button, not the hidden one before it',
      '<button id="apply-button" style="display:none">Apply</button><button class="apply-button">Apply on company site</button>',
      'external_apply',
    ],
  ])('%s', async (_label, body, expected) => {
    await getPage().setContent(`<html><body>${body}</body></html>`);
    expect(await detectJobPageState(getPage())).toBe(expected);
  });

  it('reports no button when every apply button is hidden', async () => {
    await getPage().setContent('<html><body><button id="apply-button" style="display:none">Apply</button></body></html>');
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

describe('isApplySuccessVisible with a hidden match first', () => {
  // This markup must follow the success marker selector in selectors.ts. Update it when the spike changes it.
  it('reads the visible success message when a hidden, empty template comes first', async () => {
    await getPage().setContent(
      '<div class="apply-message" style="display:none"></div><div class="apply-status-header">You have successfully applied</div>',
    );
    expect(await isApplySuccessVisible(getPage())).toBe(true);
  });

  it('is false when the only success message is hidden', async () => {
    await getPage().setContent('<div class="apply-message" style="display:none">You have successfully applied</div>');
    expect(await isApplySuccessVisible(getPage())).toBe(false);
  });

  it('is false when the visible marker does not say the job was applied to', async () => {
    await getPage().setContent('<div class="apply-message">Apply to this job</div>');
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

  it('says whether the session was lost after the Apply click, defaulting to before it', () => {
    expect(new SessionLostError().submitAttempted).toBe(false);
    expect(new SessionLostError('captcha', { submitAttempted: true }).submitAttempted).toBe(true);
  });
});
