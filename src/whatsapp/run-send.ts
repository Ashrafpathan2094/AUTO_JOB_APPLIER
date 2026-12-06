import { join } from 'node:path';
import type { Config, ConfigOptions } from '../config/env';
import { redactContacts } from '../core/contacts';
import { describeFailure } from '../core/failure-text';
import type { Logger } from '../core/logger';
import { reloadDashboardConfig } from '../email/dashboard-outreach';
import { ApplicationStore } from '../storage/application-store';
import { JdContactsStore } from '../storage/jd-contacts-store';
import { createWhatsAppDeps } from './dashboard-outreach';
import { WhatsAppOutreach, type WhatsAppOutreachDeps } from './outreach';
import { isMessageable } from './recipients';
import { realWhatsAppTransport } from './real-transport';

/** How long a run waits for a dashboard to give back the outbox before its numbers stay on the Phones page. */
const LOCK_WAIT_MS = 60_000;
/** How long a run waits for a scan when WhatsApp is not linked: it only looks, and says what to do. */
export const RUN_LINK_WAIT_MS = 10_000;

const STAY = 'the numbers stay on the Phones page';

/**
 * Writes and sends the WhatsApp messages for the numbers a run found (WHATSAPP_SEND_FROM_RUNS), over the same parts the Phones page
 * uses, and answers how many were written and sent. Only those numbers are written and sent, once, under the lock on the outbox the
 * Phones page shares (a dashboard holding it is waited for up to a minute), and the daily limit, the gap between two, and the
 * writer are the Phones page's; the AI calls are recorded under the run (`command`, `runId`). WhatsApp that is not linked is not
 * waited for: the run says so and the numbers wait. Any problem (no AI provider, no resume PDF with the resume on, the lock, the
 * day's limit) is one plain warning ending with where the numbers are; it never throws. A stop ends it after the message in hand.
 * A stop before the step cancels it at once; writing that ends with an error is not followed by a send. Once writing ended without an
 * error it sends every one of the run's numbers that has a message: one written just now, or a draft already waiting for that
 * number and not ticked out (the owner turned run-sending on, so a waiting draft of the run's own number goes too; another number's
 * never does).
 * The log counts: no number and no text is in it. `overrides` and `transport` are for checks.
 */
export async function sendRunMessages(input: {
  config: Config;
  runId: string;
  /** What the usage log names as the command: `apply:naukri`, `posts`. */
  command: string;
  numbers: Iterable<string>;
  log: Logger;
  shouldStop?: () => boolean;
  pollMs?: number;
  reloadConfig?: (options: ConfigOptions) => Config;
  transport?: WhatsAppOutreachDeps['transport'];
  overrides?: Partial<WhatsAppOutreachDeps>;
}): Promise<{ written: number; sent: number }> {
  const { config, log } = input;
  const none = { written: 0, sent: 0 };
  // A stop that came just before this step cancels it, before the lock is taken or the AI is built.
  if (input.shouldStop?.() === true) {
    log.info(`the run was stopped before its WhatsApp messages were written; ${STAY}`);
    return none;
  }
  try {
    const only = new Set([...input.numbers].filter(isMessageable));
    if (only.size === 0) return none;
    const dataDir = config.run.dataDir;
    const built = createWhatsAppDeps({
      config,
      reloadConfig: input.reloadConfig ?? reloadDashboardConfig,
      applications: new ApplicationStore(join(dataDir, 'applications.jsonl'), log),
      jdContacts: new JdContactsStore(join(dataDir, 'jd-contacts.jsonl'), log),
      transport: input.transport ?? realWhatsAppTransport(config, log, RUN_LINK_WAIT_MS),
      usage: { command: input.command, runId: () => input.runId },
      lockOwner: input.runId,
      lockWaitMs: LOCK_WAIT_MS,
      log,
    });
    // What the job itself logged, so its closing message is not logged a second time from the status.
    const logged: string[] = [];
    const recording: Logger = {
      ...log,
      info: (message: string) => {
        logged.push(message);
        log.info(message);
      },
      warn: (message: string) => {
        logged.push(message);
        log.warn(message);
      },
    };
    const outreach = new WhatsAppOutreach({ ...built, ...input.overrides, log: recording });
    const waitIdle = async (): Promise<ReturnType<WhatsAppOutreach['status']>> => {
      let last: string | undefined;
      for (;;) {
        const status = outreach.status();
        if (status.message !== undefined && status.message !== last) {
          last = status.message;
          const message = redactContacts(status.message);
          if (!logged.some((line) => line.includes(message))) log.info(`whatsapp: ${message}`);
        }
        if (status.state === 'idle') return status;
        if (input.shouldStop?.() === true) outreach.stop();
        await new Promise((resolve) => setTimeout(resolve, input.pollMs ?? 250));
      }
    };
    // Checked first, so a missing resume PDF costs no message written by the AI.
    if (config.whatsapp.attachResume) {
      const resume = await (input.overrides?.resume ?? built.resume)();
      if (!resume.ok) {
        log.warn(`the run's WhatsApp messages were not sent: ${redactContacts(resume.problem)}; ${STAY}`);
        return none;
      }
    }
    const writing = await outreach.startWriting({ only });
    if ('error' in writing) {
      log.warn(`the run's WhatsApp messages were not written: ${redactContacts(writing.error)}; ${STAY}`);
      return none;
    }
    const wrote = await waitIdle();
    const written = wrote.done;
    // Writing that ended with an error (no AI provider answered, a failure) is not followed by a send: nothing goes out.
    if (wrote.error !== undefined) {
      log.warn(`the run's WhatsApp messages were not sent: writing ended early (${redactContacts(wrote.error)}); ${STAY}`);
      return { written, sent: 0 };
    }
    if (input.shouldStop?.() === true) {
      log.info(`the run was stopped before its WhatsApp messages were sent; ${STAY}`);
      return { written, sent: 0 };
    }
    const sending = await outreach.startSending({ only });
    if ('error' in sending) {
      // The dashboard's "press Write messages" is not for the run's owner.
      if (sending.error.startsWith('no messages to send')) log.info("none of the run's numbers has a message to send");
      else log.warn(`the run's WhatsApp messages were not sent: ${redactContacts(sending.error)}; ${STAY}`);
      return { written, sent: 0 };
    }
    const ended = await waitIdle();
    if (ended.error !== undefined) log.warn(`the run's WhatsApp sending ended early: ${redactContacts(ended.error)}; the numbers not sent stay on the Phones page`);
    return { written, sent: ended.done };
  } catch (err) {
    log.warn(`the run's WhatsApp messages could not be sent (${redactContacts(describeFailure(err))}); ${STAY}`);
    return none;
  }
}

/** The closing line of a run that sent from its numbers: "WhatsApp: 2 messages written, 2 sent". */
export function whatsappClosingLine(counts: { written: number; sent: number }): string {
  const messages = counts.written === 1 ? '1 message' : `${counts.written} messages`;
  return `WhatsApp: ${messages} written, ${counts.sent} sent`;
}
