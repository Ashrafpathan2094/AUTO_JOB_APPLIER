import { describe, expect, it } from 'vitest';
import { describeFailure } from '../../../../src/core/failure-text';
import { isLoginRedirect } from '../../../../src/portals/naukri/page-state';
import { NAUKRI_URLS, SELECTORS } from '../../../../src/portals/naukri/selectors';
import { useBrowser } from '../../../helpers/browser';

const getPage = useBrowser();

describe('SELECTORS', () => {
  // The portal catches the errors of its page probes, so an invalid selector there would fail quietly as "not found".
  // Running every value here turns a typo made while editing selectors.ts into a failing test.
  it('holds only selectors Playwright can run', async () => {
    const page = getPage();
    await page.setContent('<html><body></body></html>');
    const invalid: string[] = [];
    for (const [name, value] of Object.entries(SELECTORS)) {
      await page
        .locator(value)
        .count()
        .catch((error: unknown) => invalid.push(`${name}: ${describeFailure(error)}`));
    }
    expect(invalid).toEqual([]);
  });
});

describe('NAUKRI_URLS', () => {
  it('keeps the session probe on the same site as the home page, and not on an address that reads as the login page', () => {
    expect(new URL(NAUKRI_URLS.sessionProbe).origin).toBe(new URL(NAUKRI_URLS.home).origin);
    // probeSession reads a login address as "logged out" at once, so a probe address that looked like one would always say so.
    expect(isLoginRedirect(NAUKRI_URLS.sessionProbe)).toBe(false);
  });
});
