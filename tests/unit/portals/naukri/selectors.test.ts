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

describe('SELECTORS.loggedOutMarker', () => {
  // The markup follows the header as the live check of 2026-10-26 found it: the login link has its own class, and its
  // address is login.naukri.com/nLogin/Login.php, with capital letters.
  it.each([
    ['the header login link, by its class', '<a class="nI-gNb-lg-rg__login" href="#">Login</a>'],
    ['a login link by its address, whatever the case of its letters', '<a href="https://login.naukri.com/nLogin/Login.php">Login</a>'],
    ['the login layer', '<div id="login_Layer">Login</div>'],
  ])('matches %s', async (_label, markup) => {
    await getPage().setContent(`<html><body>${markup}</body></html>`);
    expect(await getPage().locator(SELECTORS.loggedOutMarker).count()).toBe(1);
  });

  it('does not match a link to another part of the site', async () => {
    await getPage().setContent('<html><body><a href="https://www.naukri.com/mnjuser/homepage">My Naukri</a></body></html>');
    expect(await getPage().locator(SELECTORS.loggedOutMarker).count()).toBe(0);
  });

  it('shows no logged-in marker in the header it matches, which is how the live check found a logged-out header', async () => {
    await getPage().setContent(
      '<html><body><a class="nI-gNb-lg-rg__login" href="https://login.naukri.com/nLogin/Login.php">Login</a></body></html>',
    );
    expect(await getPage().locator(SELECTORS.loggedInMarker).count()).toBe(0);
  });
});

describe('NAUKRI_URLS', () => {
  it('keeps the session probe on the same site as the home page, and not on an address that reads as the login page', () => {
    expect(new URL(NAUKRI_URLS.sessionProbe).origin).toBe(new URL(NAUKRI_URLS.home).origin);
    // probeSession reads a login address as "logged out" at once, so a probe address that looked like one would always say so.
    expect(isLoginRedirect(NAUKRI_URLS.sessionProbe)).toBe(false);
  });

  it('names the origin that the home page, the session probe and the login page are on, and gives the search API as a path', () => {
    expect(NAUKRI_URLS.origin).toBe('https://www.naukri.com');
    for (const url of [NAUKRI_URLS.home, NAUKRI_URLS.sessionProbe, NAUKRI_URLS.login]) {
      expect(new URL(url).origin).toBe(NAUKRI_URLS.origin);
    }
    expect(NAUKRI_URLS.searchApiPath.startsWith('/')).toBe(true);
  });
});
