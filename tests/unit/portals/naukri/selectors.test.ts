import { describe, expect, it } from 'vitest';
import { describeFailure } from '../../../../src/core/failure-text';
import { SELECTORS } from '../../../../src/portals/naukri/selectors';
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
