import type { WhatsAppMessage, WhatsAppOpen, WhatsAppSendResult, WhatsAppTransport } from './transport';

const NOT_OPEN = 'WhatsApp is not open and linked: it has to be opened first.';

/**
 * A transport that makes the real one only when WhatsApp is first opened, so a dashboard that shows its pages loads no browser
 * library. A failure to make it is `{ linked: false, reason }`, never a throw; sending before opening, or after a failed opening,
 * is a send that failed with nothing sent.
 */
export function lazyTransport(make: () => Promise<WhatsAppTransport>, describe: (err: unknown) => string): WhatsAppTransport {
  let made: Promise<WhatsAppTransport> | undefined;
  let ready: WhatsAppTransport | undefined;
  return {
    async open(options): Promise<WhatsAppOpen> {
      try {
        made ??= make();
        ready = await made;
      } catch (err) {
        made = undefined;
        return { linked: false, reason: `the WhatsApp sender could not be loaded (${describe(err)})` };
      }
      return ready.open(options);
    },
    async send(message: WhatsAppMessage, options): Promise<WhatsAppSendResult> {
      return ready === undefined ? { kind: 'failed', error: NOT_OPEN } : ready.send(message, options);
    },
    async close(): Promise<void> {
      await ready?.close();
    },
  };
}
