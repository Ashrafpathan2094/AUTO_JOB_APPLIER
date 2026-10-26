import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { BrowserContext } from 'playwright';
import { describe, expect, it } from 'vitest';
import { launchNaukri, type SessionOptions } from '../../../../src/portals/naukri/session';

// This file must not start any other browser. Playwright adds its process signal listeners once, for the first browser
// that wants them, so a browser started earlier in the same process would hide what the test below looks for.

function signalListeners(): { SIGINT: number; SIGTERM: number; SIGHUP: number } {
  return {
    SIGINT: process.listenerCount('SIGINT'),
    SIGTERM: process.listenerCount('SIGTERM'),
    SIGHUP: process.listenerCount('SIGHUP'),
  };
}

describe('launchNaukri signal handling', () => {
  it('lets Playwright handle SIGINT, SIGTERM and SIGHUP by default, and leaves them to the caller when handleSignals is false', async () => {
    const root = await mkdtemp(join(tmpdir(), 'jaa-signals-'));
    const opened: BrowserContext[] = [];
    const launch = async (folder: string, extra: Partial<SessionOptions>) => {
      const launched = await launchNaukri({ userDataDir: join(root, folder), headless: true, ...extra });
      opened.push(launched.context);
      return launched;
    };
    try {
      // The control: with the defaults Playwright adds a listener for each signal, which shows this check can see them.
      const beforeDefault = signalListeners();
      const kept = await launch('default', {});
      expect(signalListeners()).toEqual({
        SIGINT: beforeDefault.SIGINT + 1,
        SIGTERM: beforeDefault.SIGTERM + 1,
        SIGHUP: beforeDefault.SIGHUP + 1,
      });
      await kept.context.close();

      const beforeOff = signalListeners();
      await launch('off', { handleSignals: false });
      expect(signalListeners()).toEqual(beforeOff);
    } finally {
      // A browser still running in the profile folder would block its removal, so every one is closed first.
      for (const context of opened) await context.close().catch(() => undefined);
      await rm(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
    }
  });
});
