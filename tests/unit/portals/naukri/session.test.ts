import { describe, expect, it } from 'vitest';
import { createLogger } from '../../../../src/core/logger';
import { ensureLoggedIn, isLoggedIn } from '../../../../src/portals/naukri/session';
import { hasFixture, loadFixture, useBrowser } from '../../../helpers/browser';

const getPage = useBrowser();
const silent = createLogger('error', { debug() {}, info() {}, warn() {}, error() {} });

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
});
