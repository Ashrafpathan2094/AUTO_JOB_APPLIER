import type { Config } from '../config/env';
import { describeFailure } from '../core/failure-text';
import type { Logger } from '../core/logger';
import { lazyTransport } from './lazy-transport';
import type { WhatsAppTransport } from './transport';

/**
 * The transport the WhatsApp messaging sends through: WhatsApp Web in the tool's own Chrome (src/portals/whatsapp/), visible, loaded
 * only when WhatsApp is first opened. `linkWaitMs` is how long opening waits for a scan when WhatsApp is not linked: minutes for the
 * dashboard, seconds for a run. The caller has a Ctrl+C handler of its own, so the browser keeps none.
 */
export function realWhatsAppTransport(config: Config, log: Logger, linkWaitMs: number): WhatsAppTransport {
  return lazyTransport(
    async () => {
      const { createWhatsAppTransport } = await import('../portals/whatsapp/transport');
      return createWhatsAppTransport({
        dataDir: config.run.dataDir,
        headless: false,
        stepDelayMinMs: config.whatsapp.stepDelayMinMs,
        stepDelayMaxMs: config.whatsapp.stepDelayMaxMs,
        linkWaitMs,
        handleSignals: false,
        log,
      });
    },
    describeFailure,
  );
}
