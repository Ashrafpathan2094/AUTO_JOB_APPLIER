import type { BrowserContext, Page } from 'playwright';
import { describeFailure } from '../../core/failure-text';
import type { Logger } from '../../core/logger';
import { stepPace } from '../../runner/delays';
import type { WhatsAppMessage, WhatsAppOpen, WhatsAppSendResult, WhatsAppTransport } from '../../whatsapp/transport';
import { sendMessage } from './send';
import { isLinked, launchWhatsApp, waitUntilLinked, WHATSAPP_PROFILE_DIR } from './session';

export interface WhatsAppTransportOptions {
  dataDir: string;
  headless: boolean;
  stepDelayMinMs: number;
  stepDelayMaxMs: number;
  /** How long `open` waits for the owner to link a browser that is not linked; zero only looks. */
  linkWaitMs: number;
  log: Logger;
  /** Whether Playwright keeps its own signal handlers (default true); a caller with a Ctrl+C handler of its own passes false. */
  handleSignals?: boolean;
}

const LAUNCH_FAILED =
  'WhatsApp\'s browser could not be opened. Close the other WhatsApp window of the tool (npm run browser:whatsapp or npm run check-login:whatsapp) and try again.';
const NOT_OPEN = 'WhatsApp is not open and linked: it has to be opened first.';

/** The one real transport: WhatsApp Web in the tool's own Chrome, over the saved profile, one page reused for every send. */
export function createWhatsAppTransport(options: WhatsAppTransportOptions): WhatsAppTransport {
  let context: BrowserContext | undefined;
  let page: Page | undefined;
  let linked = false;
  let loads = 0;

  return {
    async open(openOptions = {}): Promise<WhatsAppOpen> {
      try {
        if (context === undefined || page === undefined || page.isClosed()) {
          linked = false;
          try {
            const launched = await launchWhatsApp({
              userDataDir: WHATSAPP_PROFILE_DIR(options.dataDir),
              headless: options.headless,
              ...(options.handleSignals === undefined ? {} : { handleSignals: options.handleSignals }),
            });
            context = launched.context;
            page = launched.page;
          } catch (err) {
            options.log.warn(`whatsapp: the browser did not open (${describeFailure(err)})`);
            return { linked: false, reason: LAUNCH_FAILED };
          }
        }
        if (linked && (await isLinked(page))) return { linked: true };
        linked = await waitUntilLinked(page, {
          timeoutMs: options.linkWaitMs,
          pauseBeforeLoad: loads > 0,
          ...(openOptions.shouldStop === undefined ? {} : { shouldStop: openOptions.shouldStop }),
          ...(openOptions.onWaiting === undefined ? {} : { onWaiting: openOptions.onWaiting }),
        });
        loads += 1;
        if (linked) return { linked: true };
        return {
          linked: false,
          reason:
            openOptions.shouldStop?.() === true
              ? 'Stopped before WhatsApp was linked.'
              : 'WhatsApp is not linked. Run npm run check-login:whatsapp, or scan the code in the window, and try again.',
        };
      } catch (err) {
        linked = false;
        options.log.warn(`whatsapp: opening ended on an error (${describeFailure(err)})`);
        return { linked: false, reason: `WhatsApp could not be opened (${describeFailure(err)}).` };
      }
    },

    async send(message: WhatsAppMessage, sendOptions = {}): Promise<WhatsAppSendResult> {
      if (page === undefined || page.isClosed() || !linked) return { kind: 'failed', error: NOT_OPEN };
      return sendMessage(page, message, {
        pace: stepPace({ stepDelayMinMs: options.stepDelayMinMs, stepDelayMaxMs: options.stepDelayMaxMs }),
        log: options.log,
        ...(sendOptions.shouldStop === undefined ? {} : { shouldStop: sendOptions.shouldStop }),
      });
    },

    async close(): Promise<void> {
      const closing = context;
      context = undefined;
      page = undefined;
      linked = false;
      if (closing !== undefined) await closing.close().catch(() => undefined);
    },
  };
}
