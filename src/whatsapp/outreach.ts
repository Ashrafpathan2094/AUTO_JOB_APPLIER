import { describeFailure } from '../core/failure-text';
import type { Logger } from '../core/logger';
import { acquireOutboxLock, outboxHeldByAnotherProcess } from '../email/outbox-lock';
import type { ResumePdf } from '../email/resume-pdf';
import { indiaDay } from '../portals/sites';
import { waitUnlessStopped } from '../runner/delays';
import type { WhatsAppEntry, WhatsAppOutboxStore, WhatsAppStatus } from '../storage/whatsapp-outbox-store';
import type { WhatsAppRequest, WhatsAppText } from './message-writer';
import { isMessageable, type Recipient } from './recipients';
import type { WhatsAppTransport } from './transport';

/** The lock file in the data folder that says who is writing or sending WhatsApp messages now. */
export const WHATSAPP_LOCK_FILE = 'whatsapp-outbox.lock';

/** A lock older than this is a holder that died, and is taken over. */
export const WHATSAPP_LOCK_STALE_MS = 20 * 60 * 1000;

/** What writes one message: the WhatsAppWriter, or a stand-in. `unavailable` says why no AI provider could answer. */
export interface WriterLike {
  write: (request: WhatsAppRequest) => Promise<WhatsAppText | undefined>;
  unavailable?: string;
}

export interface WhatsAppOutreachDeps {
  outbox: Pick<WhatsAppOutboxStore, 'latest' | 'put' | 'clear'>;
  /** Every number that may still be messaged (recipientsFrom over the current files), with a message written or not (a removed one too). */
  recipients: () => Promise<Recipient[]>;
  /** The AI writer, set up when Write messages is pressed and there is a number to write for; an error says what is missing. */
  writer: () => Promise<WriterLike | { error: string }>;
  /** What sends: the one real transport, or a made-up one in checks. It is opened for each job and closed when the job ends. */
  transport: WhatsAppTransport;
  /** The resume PDF (findResumePdf), looked at only when `attachResume` is on. */
  resume: () => Promise<ResumePdf>;
  attachResume: boolean;
  /** The owner's own number for Send me this one (WHATSAPP_TEST_NUMBER, else the profile's phone), `+` and its digits; undefined when there is none. */
  testNumber: () => string | undefined;
  /** The owner's own numbers (the profile's phone and WHATSAPP_TEST_NUMBER), read when a send starts: a draft for one is never sent. */
  own: () => ReadonlySet<string>;
  /** The numbers whose country is unsure (countryUnsureNumbers), read when a send starts: a draft for one is never sent. */
  unsure: () => Promise<ReadonlySet<string>>;
  /** Messages a day at most, by India's day, and the random gap between two (WHATSAPP_MAX_PER_DAY, WHATSAPP_MIN/MAX_DELAY_MS). */
  maxPerDay: number;
  minDelayMs: number;
  maxDelayMs: number;
  now?: () => Date;
  /** Waits between two sends; checks replace it. The default wait ends early when Stop is pressed. */
  wait?: (ms: number) => Promise<void>;
  /** The data folder, where the lock on the outbox lives; with none, no lock is taken. */
  dataDir?: string;
  /** How long a job waits for a lock another holds before it is refused (5 s). */
  lockWaitMs?: number;
  /** Who holds the lock: `dashboard` (the default), or a run's id. */
  lockOwner?: string;
  log: Logger;
}

/** Which numbers a job takes: the ones in `only`, or every one when there is none. A number outside it is left exactly as it is. */
export interface JobScope {
  only?: ReadonlySet<string>;
}

export type OutreachState = 'idle' | 'writing' | 'sending';

export interface OutreachStatus {
  state: OutreachState;
  /** Messages written or sent so far in the job going, out of `total`. */
  done: number;
  total: number;
  /** How the last job ended, or what the one going is doing, in one line. */
  message?: string;
  /** Why the last job ended without doing its work (WhatsApp not linked, no resume, no AI), in one line; absent when it ended as asked. */
  error?: string;
  /** When the next message goes, while sending waits between two. */
  nextAt?: string;
  /** While writing, the AI is being set up: true only then. */
  settingUpAi?: boolean;
}

/** Statuses that may be sent: a draft, or one that failed with nothing sent (tried again). */
const SENDABLE: ReadonlySet<WhatsAppStatus> = new Set(['draft', 'failed']);

/** Statuses the daily limit counts, and that keep a number from being changed: sent, may have gone, or going. */
export const WENT_OUT: ReadonlySet<WhatsAppStatus> = new Set(['sent', 'unknown', 'sending']);

/** Statuses a number can be removed from: a message written and not sent, ticked out, or failed with nothing sent. */
const REMOVABLE: ReadonlySet<WhatsAppStatus> = new Set(['draft', 'failed', 'skipped']);

export const ALREADY_MESSAGED = 'already messaged, or may have been';
export const NOT_ON_WHATSAPP = 'WhatsApp does not know this number';
const NOT_LISTED = 'not a number the Phones page messages';
const NOT_REMOVED = 'not removed';
const IS_REMOVED = 'that number is removed: put it back first';
const JOB_GOING = 'messages are being written or sent: press Stop first';
const CHANGING = 'a number is being changed: try again in a moment';
const BUSY = 'messages are being written or sent already';

/** In a row, this many sends that failed with nothing sent end the job: WhatsApp Web has probably changed or is not answering. */
const MAX_FAILURES_IN_A_ROW = 3;

/**
 * Why a written message can never be sent, in one plain line, or undefined when it can: the number is now one of the owner's own,
 * its country is unsure, it has no country code, or the message is empty. Such an entry is marked `skipped` with the line.
 */
export function leaveOutReason(entry: WhatsAppEntry, own: ReadonlySet<string>, unsure: ReadonlySet<string>): string | undefined {
  if (own.has(entry.number)) return 'this is now one of your own numbers (your profile phone or WHATSAPP_TEST_NUMBER), so it is not sent';
  if (unsure.has(entry.number)) return 'written like a North American number with no country code, so it is not messaged by itself: use the WhatsApp link to write to it by hand';
  if (!isMessageable(entry.number)) return 'this number has no country code, so it is never sent';
  if (entry.text.trim() === '') return 'this message is empty, so it is never sent';
  return undefined;
}

/** How a sending job ended: its closing message, and whether it ended without doing its work. */
interface Ending {
  message: string;
  failed?: boolean;
}

/** How many messages went out, or may have, on India's `day`, as the daily limit counts them. */
export function sentOnDay(entries: Iterable<WhatsAppEntry>, day: string): number {
  let count = 0;
  for (const entry of entries) if (WENT_OUT.has(entry.status) && indiaDay(entry.sentAt ?? entry.at ?? '') === day) count += 1;
  return count;
}

const plural = (count: number, one: string, many: string): string => `${count} ${count === 1 ? one : many}`;

/**
 * The Phones page's messaging (design 4.1 to 4.3): writing one message per number, sending them paced and capped through a
 * transport, a test to the owner's own number, ticking a message in or out, removing a number or putting it back, and, at start,
 * marking a send left going as unknown. One job at a time, and one change at a time. A number, a message's text, and the transport's
 * words never go to the log: it only counts.
 */
export class WhatsAppOutreach {
  private current: OutreachStatus = { state: 'idle', done: 0, total: 0 };
  private stopRequested = false;
  /** Changes going or waiting their turn; Write messages and Send are refused while there is one. */
  private changing = 0;
  private changes: Promise<unknown> = Promise.resolve();
  private releaseLock?: () => Promise<void>;
  /** What the last opening of WhatsApp found in this process; null before any. */
  private linkedNow: boolean | null = null;

  constructor(private readonly deps: WhatsAppOutreachDeps) {}

  status(): OutreachStatus {
    return { ...this.current };
  }

  /** Whether WhatsApp was linked when it was last opened in this process; null before it was opened. */
  linked(): boolean | null {
    return this.linkedNow;
  }

  /** Ends the job going after the message in hand; a wait between two ends at once. */
  stop(): void {
    if (this.current.state !== 'idle') this.stopRequested = true;
  }

  /** Marks every send left going (the dashboard stopped under it) as unknown: it may have gone, so it is never sent again. */
  async recover(): Promise<number> {
    if (this.deps.dataDir !== undefined && (await outboxHeldByAnotherProcess(this.deps.dataDir, WHATSAPP_LOCK_STALE_MS, () => this.now(), WHATSAPP_LOCK_FILE))) {
      this.deps.log.info('whatsapp: another process is writing or sending messages now, so the messages going out are left as they are');
      return 0;
    }
    let marked = 0;
    for (const entry of (await this.deps.outbox.latest()).values()) {
      if (entry.status !== 'sending') continue;
      await this.deps.outbox.put({ ...entry, status: 'unknown', error: 'the dashboard stopped while this message was being sent; it may have gone' }, this.now());
      marked += 1;
    }
    if (marked > 0) this.deps.log.warn(`whatsapp: ${plural(marked, 'message was', 'messages were')} being sent when the dashboard stopped, so they read as unknown and are never sent again`);
    return marked;
  }

  /** Starts writing a message for every number that has none yet (a removed number has its entry, so it is never written to). */
  async startWriting(scope: JobScope = {}): Promise<{ started: true } | { error: string }> {
    if (this.current.state !== 'idle') return { error: BUSY };
    if (this.changing > 0) return { error: CHANGING };
    // Taken at once, before the lock is waited for, so a second press cannot start a second job.
    const before = this.current;
    this.stopRequested = false;
    this.current = { state: 'writing', done: 0, total: 0, message: 'writing messages' };
    const refused = await this.takeLock();
    if (refused !== undefined) {
      this.current = before;
      return refused;
    }
    // The AI is set up before the press is answered, so a press that can write nothing is refused at once with the plain reason.
    const refuse = async (error: string): Promise<{ error: string }> => {
      await this.dropLock();
      this.current = before;
      return { error };
    };
    let unwritten: Recipient[];
    let writer: WriterLike | undefined;
    try {
      const outbox = await this.deps.outbox.latest();
      unwritten = (await this.deps.recipients()).filter((recipient) => !outbox.has(recipient.number) && (scope.only === undefined || scope.only.has(recipient.number)));
      if (unwritten.length > 0) {
        this.current = { ...this.current, message: 'getting the AI ready', settingUpAi: true };
        const made = await this.deps.writer();
        this.current = { ...this.current, message: 'writing messages', settingUpAi: undefined };
        if ('error' in made) {
          this.deps.log.info('whatsapp: the AI cannot be used, so no message can be written');
          return await refuse(`the AI cannot be used, so no message can be written (${made.error})`);
        }
        writer = made;
      }
    } catch (err) {
      return await refuse(`writing could not start (${describeFailure(err)})`);
    }
    void this.writeAll(unwritten, writer).catch((err) => this.finish(`writing stopped: ${describeFailure(err)}`, true));
    return { started: true };
  }

  /** Takes the lock on the outbox for the job being started; an error says who holds it. */
  private async takeLock(): Promise<{ error: string } | undefined> {
    if (this.deps.dataDir === undefined) return undefined;
    try {
      const lock = await acquireOutboxLock(this.deps.dataDir, {
        owner: this.deps.lockOwner ?? 'dashboard',
        waitMs: this.deps.lockWaitMs ?? 5000,
        staleMs: WHATSAPP_LOCK_STALE_MS,
        file: WHATSAPP_LOCK_FILE,
        label: 'whatsapp',
        onWarn: (message) => this.deps.log.warn(message),
      });
      if (!lock.ok) return { error: `the outbox is in use by ${lock.heldBy}: try again in a moment` };
      this.releaseLock = lock.release;
      return undefined;
    } catch (err) {
      return { error: `the outbox could not be locked (${describeFailure(err)})` };
    }
  }

  /** Gives the lock back, whatever went wrong before; a lock that cannot be deleted is left for the stale check. */
  private async dropLock(): Promise<void> {
    const release = this.releaseLock;
    this.releaseLock = undefined;
    if (release === undefined) return;
    try {
      await release();
    } catch {
      this.deps.log.warn('whatsapp: the lock on the outbox could not be released; it is taken over after 20 minutes');
    }
  }

  /** Writes the numbers with no message yet, by the AI; when it cannot be used, nothing is written and the numbers wait. */
  private async writeAll(unwritten: Recipient[], writer: WriterLike | undefined): Promise<void> {
    const total = unwritten.length;
    this.current = { state: 'writing', done: 0, total, message: total === 0 ? undefined : `writing ${plural(total, 'message', 'messages')}` };
    if (total === 0 || writer === undefined) return this.finish('every number has a message written already');
    let left = 0;
    for (const recipient of unwritten) {
      if (this.stopRequested) return this.finish(`stopped: ${this.current.done} written`);
      const written = await writer.write({ job: { title: recipient.title, company: recipient.company }, description: recipient.description, about: recipient.applicationId });
      if (written === undefined) {
        if (writer.unavailable !== undefined) {
          this.deps.log.info(`whatsapp: no AI provider answered (${describeFailure(writer.unavailable)}), so writing stopped at ${this.current.done} written`);
          return this.finish(`no AI provider could write the messages (${describeFailure(writer.unavailable)}): ${this.current.done} written, try again later`, true);
        }
        left += 1;
        continue;
      }
      // The AI took a while: the owner may have removed this number since, or another process may have written it.
      if ((await this.deps.outbox.latest()).has(recipient.number)) {
        this.current = { ...this.current, total: Math.max(this.current.done, this.current.total - 1) };
        continue;
      }
      await this.deps.outbox.put(
        {
          number: recipient.number,
          status: 'draft',
          text: written.text,
          site: recipient.site,
          jobId: recipient.jobId,
          applicationId: recipient.applicationId,
          title: recipient.title,
          company: recipient.company,
          provider: written.provider,
          model: written.model,
          writtenAt: this.now().toISOString(),
        },
        this.now(),
      );
      this.current = { ...this.current, done: this.current.done + 1 };
    }
    const done = this.current.done;
    this.deps.log.info(`whatsapp: wrote ${plural(done, 'message', 'messages')}${left > 0 ? `; ${left} could not be written by the AI and wait for a later press` : ''}`);
    return this.finish(`wrote ${plural(done, 'message', 'messages')}${left > 0 ? `; ${left} could not be written by the AI, press Write messages again later` : ''}`);
  }

  /** Starts sending every ticked message (and every one that failed with nothing sent), paced and capped. An error says why it cannot start. */
  async startSending(scope: JobScope = {}): Promise<{ started: true } | { error: string }> {
    if (this.current.state !== 'idle') return { error: BUSY };
    if (this.changing > 0) return { error: CHANGING };
    // Taken at once, before anything is awaited, so a second press (another tab) cannot start a second round.
    const before = this.current;
    this.current = { state: 'sending', done: 0, total: 0, message: 'getting ready' };
    this.stopRequested = false;
    const refuse = async (error: string): Promise<{ error: string }> => {
      await this.dropLock();
      this.current = before;
      return { error };
    };
    try {
      const refused = await this.takeLock();
      if (refused !== undefined) {
        this.current = before;
        return refused;
      }
      let resume: Extract<ResumePdf, { ok: true }> | undefined;
      if (this.deps.attachResume) {
        const found = await this.deps.resume();
        if (!found.ok) return await refuse(found.problem);
        resume = found;
      }
      const entries = await this.deps.outbox.latest();
      // What can never be sent (the owner's own number, a country that is unsure, no country code, no text) is marked left out here, so
      // it is passed over and not counted in the send, and no Send tries it again.
      const own = this.deps.own();
      const unsure = await this.deps.unsure();
      const queue: WhatsAppEntry[] = [];
      for (const entry of entries.values()) {
        if (!SENDABLE.has(entry.status) || (scope.only !== undefined && !scope.only.has(entry.number))) continue;
        const left = leaveOutReason(entry, own, unsure);
        if (left === undefined) queue.push(entry);
        else await this.deps.outbox.put({ ...entry, status: 'skipped', error: left }, this.now());
      }
      if (queue.length === 0) return await refuse('no messages to send: press Write messages first, or tick the ones to send');
      if (sentOnDay(entries.values(), indiaDay(this.now().toISOString())) >= this.deps.maxPerDay) {
        return await refuse(`today's limit of ${this.deps.maxPerDay} messages is reached: the rest wait for tomorrow`);
      }
      this.current = { state: 'sending', done: 0, total: queue.length, message: 'opening WhatsApp' };
      void this.sendAll(queue, resume).catch((err) => {
        this.deps.log.warn(`whatsapp: sending stopped (${describeFailure(err)})`);
        return this.finish(`sending stopped: ${describeFailure(err)}`, true);
      });
      return { started: true };
    } catch (err) {
      return await refuse(`sending could not start (${describeFailure(err)})`);
    }
  }

  /** Opens WhatsApp for the job going and records what it found; the waiting line becomes the status message. */
  private async openTransport(): Promise<{ linked: true } | { linked: false; reason: string }> {
    const opened = await this.deps.transport.open({
      onWaiting: (message) => {
        this.current = { ...this.current, message };
      },
      shouldStop: () => this.stopRequested,
    });
    this.linkedNow = opened.linked;
    return opened;
  }

  /** Opens WhatsApp, sends the queue, and closes the browser however it ends. */
  private async sendAll(queue: WhatsAppEntry[], resume: Extract<ResumePdf, { ok: true }> | undefined): Promise<void> {
    let ending: Ending;
    try {
      const opened = await this.openTransport();
      if (!opened.linked) {
        if (!this.stopRequested) this.deps.log.warn('whatsapp: WhatsApp could not be opened or is not linked, so nothing was sent');
        ending = this.stopRequested ? { message: 'stopped: nothing sent' } : { message: `nothing was sent: ${opened.reason}`, failed: true };
      } else {
        this.current = { ...this.current, message: `sending ${plural(queue.length, 'message', 'messages')}` };
        ending = await this.sendQueue(queue, resume);
      }
    } finally {
      // The browser is closed before the job reads as ended, so the next job never opens it while it is still closing.
      await this.closeTransport();
    }
    this.finish(ending.message, ending.failed);
  }

  private async closeTransport(): Promise<void> {
    await this.deps.transport.close().catch((err) => this.deps.log.warn(`whatsapp: the browser could not be closed (${describeFailure(err)})`));
  }

  /** Sends the queue and says how the job ended. */
  private async sendQueue(queue: WhatsAppEntry[], resume: Extract<ResumePdf, { ok: true }> | undefined): Promise<Ending> {
    let attempted = 0;
    let failuresInARow = 0;
    // Read once, as the job starts: a number the owner has made their own since the message was written is never messaged.
    const own = this.deps.own();
    const unsure = await this.deps.unsure();
    for (const queued of queue) {
      if (this.stopRequested) return { message: `stopped: ${this.current.done} sent` };
      if (sentOnDay((await this.deps.outbox.latest()).values(), indiaDay(this.now().toISOString())) >= this.deps.maxPerDay) {
        return { message: `today's limit of ${this.deps.maxPerDay} messages is reached: ${this.current.done} sent now, the rest wait for tomorrow` };
      }
      if (attempted > 0) {
        const ms = this.deps.minDelayMs + Math.floor(Math.random() * (this.deps.maxDelayMs - this.deps.minDelayMs + 1));
        this.current = { ...this.current, nextAt: new Date(this.now().getTime() + ms).toISOString() };
        await (this.deps.wait ?? ((wait) => waitUnlessStopped(wait, () => this.stopRequested)))(ms);
        this.current = { ...this.current, nextAt: undefined };
        if (this.stopRequested) return { message: `stopped: ${this.current.done} sent` };
      }
      // A change may have landed since the queue was read (unticking waits for the round to end, but a test or another process may not).
      const entry = (await this.deps.outbox.latest()).get(queued.number);
      if (entry === undefined || !SENDABLE.has(entry.status)) continue;
      const left = leaveOutReason(entry, own, unsure);
      if (left !== undefined) {
        await this.deps.outbox.put({ ...entry, status: 'skipped', error: left }, this.now());
        this.deps.log.warn('whatsapp: one written message is for a number that gets no message, so it is left out of the sending');
        continue;
      }
      await this.deps.outbox.put({ ...entry, status: 'sending', error: undefined, resume: undefined, resumeError: undefined }, this.now());
      attempted += 1;
      const result = await this.deps.transport
        .send({ number: entry.number, text: entry.text, ...(resume === undefined ? {} : { resumePath: resume.path }) }, { shouldStop: () => this.stopRequested })
        .catch((err: unknown) => ({ kind: 'unknown' as const, error: `the sender failed after the message may have gone (${describeFailure(err)})` }));
      switch (result.kind) {
        case 'sent': {
          // The message is out, so it is sent whatever happens next. A record that cannot be written leaves it at sending, which
          // reads as may-have-gone (never sent again, and unknown after a restart), and the round stops so nothing more goes out unrecorded.
          failuresInARow = 0;
          this.current = { ...this.current, done: this.current.done + 1 };
          try {
            await this.deps.outbox.put(
              { ...entry, status: 'sent', error: undefined, sentAt: this.now().toISOString(), resume: result.resume, ...(result.resumeError === undefined ? {} : { resumeError: result.resumeError }) },
              this.now(),
            );
          } catch (err) {
            this.deps.log.error(`whatsapp: a message went but could not be recorded as sent (${describeFailure(err)}); it is never sent again, and sending stopped`);
            return { message: `a message went but could not be recorded (${describeFailure(err)}), so sending stopped; it is never sent again`, failed: true };
          }
          if (result.resume === 'failed') this.deps.log.warn('whatsapp: a message went without the resume, which could not be attached');
          break;
        }
        case 'not_on_whatsapp':
          failuresInARow = 0;
          await this.deps.outbox.put({ ...entry, status: 'not_on_whatsapp', error: undefined }, this.now());
          this.deps.log.info('whatsapp: a number is not on WhatsApp, so it is never tried again');
          break;
        case 'failed':
          failuresInARow += 1;
          await this.deps.outbox.put({ ...entry, status: 'failed', error: result.error }, this.now());
          this.deps.log.warn(`whatsapp: one message was not sent (${result.error}); it is tried again on the next Send`);
          if (failuresInARow >= MAX_FAILURES_IN_A_ROW) {
            const what =
              resume === undefined
                ? 'check WhatsApp Web, then press Send again'
                : 'if the resume could not be attached, look at the WhatsApp window, or set WHATSAPP_ATTACH_RESUME=false in .env and restart the dashboard, then press Send again';
            return { message: `${MAX_FAILURES_IN_A_ROW} messages in a row were not sent, so sending stopped (${result.error}): ${what}`, failed: true };
          }
          break;
        case 'unknown':
          await this.deps.outbox.put({ ...entry, status: 'unknown', error: result.error }, this.now());
          this.deps.log.warn(`whatsapp: one message may have gone, as nothing showed it did (${result.error}); it is never sent again, and sending stopped`);
          return { message: `a message may have gone, as nothing showed it did, so sending stopped; it reads as unknown and is never sent again (${result.error})`, failed: true };
      }
    }
    const sent = this.current.done;
    this.deps.log.info(`whatsapp: sent ${plural(sent, 'message', 'messages')}`);
    return { message: `sent ${plural(sent, 'message', 'messages')}` };
  }

  /**
   * Sends one written message's text, and the resume, to the owner's own number, through the same transport; nothing in the outbox
   * changes and the day's count does not move. Refused while a job is going, for the browser is one and so is the outbox. `number` is
   * the number whose message is used (the first unsent one when left out); never a removed one.
   */
  async sendTest(number?: string): Promise<{ sentTo: string } | { error: string }> {
    if (this.current.state !== 'idle') return { error: 'messages are being written or sent: wait for it to end, or press Stop' };
    if (this.changing > 0) return { error: CHANGING };
    const to = this.deps.testNumber();
    if (to === undefined) return { error: 'no number of your own is set: add WHATSAPP_TEST_NUMBER to .env, or the phone in profile.yaml' };
    const before = this.current;
    // Taken at once, so a job or a second test cannot start while this one waits for the lock, the PDF, or WhatsApp.
    this.current = { state: 'sending', done: 0, total: 1, message: 'sending a test to your own number' };
    this.stopRequested = false;
    const end = async (result: { sentTo: string } | { error: string }): Promise<{ sentTo: string } | { error: string }> => {
      await this.dropLock();
      this.current = { ...before, message: 'error' in result ? before.message : 'a test went to your own number' };
      this.stopRequested = false;
      return result;
    };
    try {
      const refused = await this.takeLock();
      if (refused !== undefined) {
        this.current = before;
        return refused;
      }
      const entries = await this.deps.outbox.latest();
      const entry = number === undefined ? [...entries.values()].find((candidate) => SENDABLE.has(candidate.status) || candidate.status === 'skipped') : entries.get(number);
      if (entry === undefined || entry.text.trim() === '') return await end({ error: 'no message is written yet: press Write messages first' });
      if (entry.status === 'removed') return await end({ error: IS_REMOVED });
      let resumePath: string | undefined;
      if (this.deps.attachResume) {
        const found = await this.deps.resume();
        if (!found.ok) return await end({ error: found.problem });
        resumePath = found.path;
      }
      let outcome: { sentTo: string } | { error: string };
      try {
        outcome = await this.deliverTest(to, entry.text, resumePath);
      } catch (err) {
        outcome = { error: `the test could not be sent (${describeFailure(err)})` };
      } finally {
        await this.closeTransport();
      }
      return await end(outcome);
    } catch (err) {
      return await end({ error: `the test could not be sent (${describeFailure(err)})` });
    }
  }

  /** Opens WhatsApp and sends the test message to the owner's own number; what came of it, in the words the page shows. */
  private async deliverTest(to: string, text: string, resumePath: string | undefined): Promise<{ sentTo: string } | { error: string }> {
    const opened = await this.openTransport();
    if (!opened.linked) return { error: opened.reason };
    const result = await this.deps.transport.send({ number: to, text, ...(resumePath === undefined ? {} : { resumePath }) }, { shouldStop: () => this.stopRequested });
    switch (result.kind) {
      case 'sent':
        if (result.resume === 'failed') this.deps.log.warn('whatsapp: the test went without the resume, which could not be attached');
        return { sentTo: 'your own number' };
      case 'not_on_whatsapp':
        return { error: 'WhatsApp says your own number is not on WhatsApp: check WHATSAPP_TEST_NUMBER' };
      case 'failed':
        return { error: result.error };
      case 'unknown':
        return { error: `nothing showed the test went, though it may have (${result.error})` };
    }
  }

  /**
   * Ticks a written message in (`send`) or out. One that was sent, may have been, or is for a number WhatsApp does not know cannot be
   * changed, nor can a removed one (Put back gives it back as it was). It runs after the changes before it.
   */
  async setSend(number: string, send: boolean): Promise<{ ok: true } | { error: string }> {
    // The round reads each message just before sending it; a change made then could land after that read and be lost.
    if (this.current.state === 'sending') return { error: 'messages are being sent: press Stop first, then change which ones go' };
    return this.serialized(async () => {
      const entry = (await this.deps.outbox.latest()).get(number);
      if (entry === undefined) return { error: 'no message is written for that number' };
      if (entry.status === 'removed') return { error: IS_REMOVED };
      if (entry.status === 'not_on_whatsapp') return { error: NOT_ON_WHATSAPP };
      if (!(SENDABLE.has(entry.status) || entry.status === 'skipped')) return { error: 'that message was sent, or may have been, so it cannot be changed' };
      const status = send ? (entry.status === 'skipped' ? 'draft' : entry.status) : 'skipped';
      if (status !== entry.status) await this.deps.outbox.put({ ...entry, status }, this.now());
      return { ok: true as const };
    });
  }

  /**
   * Runs a change to the numbers under the guard every change shares: refused whole while a job is going, since the job reads the
   * numbers as it goes and a change landing under it could be lost; else run after the changes before it, with Write messages and
   * Send refused until it ends.
   */
  async change<T>(task: () => Promise<T>): Promise<T | { error: string }> {
    if (this.current.state !== 'idle') return { error: JOB_GOING };
    return this.serialized(task);
  }

  /** Runs one change after the one before it ends, so two never read the same entry; one that fails does not stop the next. */
  private serialized<T>(task: () => Promise<T>): Promise<T> {
    this.changing += 1;
    const run = this.changes.then(task);
    this.changes = run.catch(() => undefined);
    return run.finally(() => {
      this.changing -= 1;
    });
  }

  /**
   * Removes numbers from the messaging (`removed`), or puts them back. A removed number gets no message written and none sent.
   * Removing: a number with no message gets an entry of its own, so Write messages passes it by; one with a message written and not
   * sent keeps its text and the state it had (`removedFrom`). A number the Phones page does not message, one already messaged (or
   * that may have been), and one WhatsApp does not know are refused. Putting back: one removed with its message written gets it back
   * as it was, ticked out if it was, else a draft; one removed before any was written is cleared, so the next Write messages writes it;
   * one not removed is refused.
   */
  async setRemoved(numbers: readonly string[], removed: boolean): Promise<{ changed: number; refused: Array<{ number: string; why: string }> } | { error: string }> {
    return this.change(async () => {
      const outbox = await this.deps.outbox.latest();
      // The numbers Write messages would write to, read only when one with no entry is asked to be removed.
      let listed: Set<string> | undefined;
      let changed = 0;
      const refused: Array<{ number: string; why: string }> = [];
      for (const number of new Set(numbers.map((value) => value.trim()))) {
        const entry = outbox.get(number);
        if (removed) {
          if (entry === undefined) {
            listed ??= new Set((await this.deps.recipients()).map((recipient) => recipient.number));
            if (!listed.has(number)) {
              refused.push({ number, why: NOT_LISTED });
              continue;
            }
            await this.deps.outbox.put({ number, status: 'removed', text: '' }, this.now());
          } else if (entry.status === 'removed') {
            continue;
          } else if (REMOVABLE.has(entry.status)) {
            await this.deps.outbox.put({ ...entry, status: 'removed', removedFrom: entry.status }, this.now());
          } else {
            refused.push({ number, why: entry.status === 'not_on_whatsapp' ? NOT_ON_WHATSAPP : ALREADY_MESSAGED });
            continue;
          }
        } else {
          if (entry?.status !== 'removed') {
            refused.push({ number, why: NOT_REMOVED });
            continue;
          }
          if (entry.text.trim() !== '') {
            // The owner's untick outlasts a Remove and a Put back; the line drops what it was removed from.
            await this.deps.outbox.put({ ...entry, status: entry.removedFrom === 'skipped' ? 'skipped' : 'draft', removedFrom: undefined }, this.now());
          } else {
            await this.deps.outbox.clear(number, this.now());
          }
        }
        changed += 1;
      }
      if (changed > 0 || refused.length > 0) {
        this.deps.log.info(`whatsapp: ${plural(changed, 'number', 'numbers')} ${removed ? 'removed' : 'put back'}${refused.length > 0 ? `, ${refused.length} refused` : ''}`);
      }
      return { changed, refused };
    });
  }

  /** Ends the job: the lock is given back first, so the next job (here or in another dashboard) never finds it still held. */
  private finish(message: string, failed = false): void {
    const ended: OutreachStatus = { state: 'idle', done: this.current.done, total: this.current.total, message, ...(failed ? { error: message } : {}) };
    if (this.releaseLock === undefined) {
      this.current = ended;
      this.stopRequested = false;
      return;
    }
    void this.dropLock().finally(() => {
      this.current = ended;
      this.stopRequested = false;
    });
  }

  private now(): Date {
    return this.deps.now?.() ?? new Date();
  }
}
