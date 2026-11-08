import type { SendMailOptions } from 'nodemailer';
import { describeFailure } from '../core/failure-text';
import type { Logger } from '../core/logger';
import { indiaDay } from '../portals/sites';
import type { OutboxEntry, OutboxStore } from '../storage/email-outbox-store';
import { composeEmail, type Sender } from './compose';
import type { EmailRequest, EmailText } from './email-writer';
import type { Recipient } from './recipients';
import type { ResumePdf } from './resume-pdf';

/** What sends one message: nodemailer's transporter, or a stand-in in checks. */
export interface MailTransport {
  sendMail(message: SendMailOptions): Promise<{ messageId?: string }>;
  /** Connects and logs in without sending (nodemailer's verify), so a bad password is found before any email. */
  verify?(): Promise<unknown>;
}

/** What writes one email: the EmailWriter, or a stand-in. `unavailable` says why no AI provider could answer. */
export interface WriterLike {
  write: (request: EmailRequest) => Promise<EmailText | undefined>;
  unavailable?: string;
}

export interface OutreachDeps {
  outbox: OutboxStore;
  /** The addresses that may be emailed now (recipientsFrom over the current files). */
  recipients: () => Promise<Recipient[]>;
  /** The writer, set up when Write emails is pressed (the AI needs its settings); an error says what is missing. */
  writer: () => Promise<WriterLike | { error: string }>;
  /** Who sends, and through what; an error says what to set in .env. */
  sender: () => { sender: Sender; transport: MailTransport } | { error: string };
  resume: () => Promise<ResumePdf>;
  /** Emails a day at most, by India's day, and the random pause between two (EMAIL_MAX_PER_DAY, EMAIL_MIN/MAX_DELAY_MS). */
  maxPerDay: number;
  minDelayMs: number;
  maxDelayMs: number;
  now?: () => Date;
  /** Waits between two sends; checks replace it. The default wait ends early when Stop is pressed. */
  wait?: (ms: number) => Promise<void>;
  log: Logger;
}

export type OutreachState = 'idle' | 'writing' | 'sending';

export interface OutreachStatus {
  state: OutreachState;
  /** Emails written or sent so far in the job going, out of `total`. */
  done: number;
  total: number;
  /** How the last job ended, or what the one going is doing, in one line. */
  message?: string;
  /** When the next email goes, while sending waits between two. */
  nextAt?: string;
}

/** How a failed send reads: the login refused, Gmail's daily limit, Gmail out of reach, or this address alone. */
type SendFailure = 'login' | 'limit' | 'connection' | 'address';

function failureOf(err: unknown): SendFailure {
  const e = err as { code?: string; responseCode?: number; message?: string };
  const text = String(e?.message ?? '');
  if (e?.code === 'EAUTH' || e?.responseCode === 535 || /username and password not accepted|application-specific password|5\.7\.8|5\.7\.9/i.test(text)) return 'login';
  if (/5\.4\.5|4\.7\.0|sending limit|daily user sending|quota/i.test(text) || e?.responseCode === 421) return 'limit';
  if (['ECONNECTION', 'ETIMEDOUT', 'ESOCKET', 'EDNS', 'ECONNREFUSED', 'ENOTFOUND', 'EAI_AGAIN', 'ECONNRESET'].includes(e?.code ?? '')) return 'connection';
  return 'address';
}

const FAILURE_TEXT: Record<Exclude<SendFailure, 'address'>, string> = {
  login: 'Gmail refused the login: check GMAIL_ADDRESS and GMAIL_APP_PASSWORD in .env (an app password, made with 2-Step Verification on)',
  limit: "Gmail says the account's sending limit is reached: send the rest in a day",
  connection: 'Gmail could not be reached: check the internet connection, then press Send all again',
};

/** Statuses that may be sent: a draft, or one Gmail refused before (tried again). */
const SENDABLE: ReadonlySet<OutboxEntry['status']> = new Set(['draft', 'failed']);

/**
 * The Emails page's jobs (design: The Emails page): writing one email per address, sending them paced and capped, a test to the
 * owner, ticking a draft in or out, and, at start, marking a send left going as unknown. One job at a time.
 */
export class EmailOutreach {
  private current: OutreachStatus = { state: 'idle', done: 0, total: 0 };
  private stopRequested = false;

  constructor(private readonly deps: OutreachDeps) {}

  status(): OutreachStatus {
    return { ...this.current };
  }

  /** Ends the job going after the email being written or sent; a wait between two ends at once. */
  stop(): void {
    if (this.current.state !== 'idle') this.stopRequested = true;
  }

  /** Marks every send left going (the dashboard stopped under it) as unknown: it may have gone out, so it is never sent again. */
  async recover(): Promise<number> {
    let marked = 0;
    for (const entry of (await this.deps.outbox.latest()).values()) {
      if (entry.status !== 'sending') continue;
      await this.deps.outbox.put({ ...entry, status: 'unknown', error: 'the dashboard stopped while this email was being sent; it may have gone out' }, this.now());
      marked += 1;
    }
    if (marked > 0) this.deps.log.warn(`emails: ${marked} email${marked === 1 ? ' was' : 's were'} being sent when the dashboard stopped, so they read as unknown and are never sent again`);
    return marked;
  }

  /** Starts writing an email for every address that has none yet. False when a job is going. */
  startWriting(): boolean {
    if (this.current.state !== 'idle') return false;
    this.stopRequested = false;
    this.current = { state: 'writing', done: 0, total: 0, message: 'getting the AI ready' };
    void this.writeAll().catch((err) => this.finish(`writing stopped: ${describeFailure(err)}`));
    return true;
  }

  private async writeAll(): Promise<void> {
    const writer = await this.deps.writer();
    if ('error' in writer) return this.finish(writer.error);
    const outbox = await this.deps.outbox.latest();
    const todo = (await this.deps.recipients()).filter((recipient) => !outbox.has(recipient.address));
    this.current = { state: 'writing', done: 0, total: todo.length, message: todo.length === 0 ? undefined : `writing ${todo.length} email${todo.length === 1 ? '' : 's'}` };
    let left = 0;
    for (const recipient of todo) {
      if (this.stopRequested) return this.finish(`stopped: ${this.current.done} written`);
      const text = await this.deps.writer === undefined ? undefined : await writer.write({ job: { title: recipient.title, company: recipient.company }, description: recipient.description });
      if (text === undefined) {
        if (writer.unavailable !== undefined) return this.finish(`no AI provider could write the emails (${describeFailure(writer.unavailable)}): try again later`);
        left += 1;
        continue;
      }
      await this.deps.outbox.put(
        {
          address: recipient.address,
          status: 'draft',
          subject: text.subject,
          body: text.body,
          site: recipient.site,
          jobId: recipient.jobId,
          applicationId: recipient.applicationId,
          title: recipient.title,
          company: recipient.company,
          provider: text.provider,
          model: text.model,
          writtenAt: this.now().toISOString(),
        },
        this.now(),
      );
      this.current = { ...this.current, done: this.current.done + 1 };
    }
    const written = this.current.done;
    if (todo.length === 0) return this.finish('every address has an email written already');
    this.deps.log.info(`emails: wrote ${written} email${written === 1 ? '' : 's'}${left > 0 ? `; ${left} could not be written and wait for a later press` : ''}`);
    return this.finish(`wrote ${written} email${written === 1 ? '' : 's'}${left > 0 ? `; ${left} could not be written, press Write emails again later` : ''}`);
  }

  /** Starts sending every ticked draft (and every one Gmail refused before), paced and capped. An error says why it cannot start. */
  async startSending(): Promise<{ started: true } | { error: string }> {
    if (this.current.state !== 'idle') return { error: 'emails are being written or sent already' };
    // Taken at once, before anything is awaited, so a second press (another tab) cannot start a second round.
    const before = this.current;
    this.current = { state: 'sending', done: 0, total: 0, message: 'checking Gmail' };
    const refuse = (error: string): { error: string } => {
      this.current = before;
      return { error };
    };
    try {
      const from = this.deps.sender();
      if ('error' in from) return refuse(from.error);
      const resume = await this.deps.resume();
      if (!resume.ok) return refuse(resume.problem);
      const queue = [...(await this.deps.outbox.latest()).values()].filter((entry) => SENDABLE.has(entry.status));
      if (queue.length === 0) return refuse('no emails to send: press Write emails first, or tick the ones to send');
      // The login is tried before any email is touched: a wrong password or no connection changes nothing.
      if (from.transport.verify) {
        try {
          await from.transport.verify();
        } catch (err) {
          const failure = failureOf(err);
          return refuse(failure === 'address' ? `Gmail could not be used (${describeFailure(err)})` : FAILURE_TEXT[failure]);
        }
      }
      this.stopRequested = false;
      this.current = { state: 'sending', done: 0, total: queue.length, message: `sending ${queue.length} email${queue.length === 1 ? '' : 's'}` };
      void this.sendAll(queue, from, resume).catch((err) => this.finish(`sending stopped: ${describeFailure(err)}`));
      return { started: true };
    } catch (err) {
      return refuse(`sending could not start (${describeFailure(err)})`);
    }
  }

  private async sendAll(queue: OutboxEntry[], from: { sender: Sender; transport: MailTransport }, resume: Extract<ResumePdf, { ok: true }>): Promise<void> {
    for (let i = 0; i < queue.length; i += 1) {
      if (this.stopRequested) return this.finish(`stopped: ${this.current.done} sent`);
      if ((await this.sentToday()) >= this.deps.maxPerDay) {
        return this.finish(`today's limit of ${this.deps.maxPerDay} emails is reached: ${this.current.done} sent now, the rest wait for tomorrow`);
      }
      if (i > 0) {
        const ms = this.deps.minDelayMs + Math.floor(Math.random() * (this.deps.maxDelayMs - this.deps.minDelayMs + 1));
        this.current = { ...this.current, nextAt: new Date(this.now().getTime() + ms).toISOString() };
        await (this.deps.wait ?? ((wait) => this.pause(wait)))(ms);
        this.current = { ...this.current, nextAt: undefined };
        if (this.stopRequested) return this.finish(`stopped: ${this.current.done} sent`);
      }
      // The owner may have unticked it, or a test may have run, since the queue was read.
      const entry = (await this.deps.outbox.latest()).get(queue[i].address);
      if (entry === undefined || !SENDABLE.has(entry.status)) continue;
      await this.deps.outbox.put({ ...entry, status: 'sending', error: undefined }, this.now());
      try {
        const info = await from.transport.sendMail(composeEmail(entry, from.sender, resume));
        await this.deps.outbox.put({ ...entry, status: 'sent', error: undefined, sentAt: this.now().toISOString(), messageId: info.messageId }, this.now());
        this.current = { ...this.current, done: this.current.done + 1 };
      } catch (err) {
        const failure = failureOf(err);
        if (failure === 'connection') {
          // The login worked at the start, so a connection lost now may have been lost after Gmail took the email: it may have
          // gone out, so it is never sent again (a lost chance beats a second email to the same person).
          await this.deps.outbox.put({ ...entry, status: 'unknown', error: `the connection to Gmail was lost while sending; it may have gone out (${describeFailure(err)})` }, this.now());
          this.deps.log.warn(`emails: ${FAILURE_TEXT.connection} (${describeFailure(err)}); that email may have gone out, so it reads as unknown`);
          return this.finish(`${FAILURE_TEXT.connection}; the email being sent may have gone out, so it reads as unknown and is not sent again`);
        }
        if (failure !== 'address') {
          // Nothing went out, and it is not this email's doing: it stays as it was, for the next Send all.
          await this.deps.outbox.put({ ...entry, status: entry.status }, this.now());
          this.deps.log.warn(`emails: ${FAILURE_TEXT[failure]} (${describeFailure(err)})`);
          return this.finish(FAILURE_TEXT[failure]);
        }
        await this.deps.outbox.put({ ...entry, status: 'failed', error: describeFailure(err) }, this.now());
        this.deps.log.warn(`emails: Gmail refused one email (${describeFailure(err)}); it is tried again on the next Send all`);
      }
    }
    const sent = this.current.done;
    this.deps.log.info(`emails: sent ${sent} email${sent === 1 ? '' : 's'}`);
    return this.finish(`sent ${sent} email${sent === 1 ? '' : 's'}`);
  }

  /** Sends one written email to the owner's own address, marked as a test; nothing is recorded for its recipient. */
  async sendTest(address?: string): Promise<{ sentTo: string } | { error: string }> {
    if (this.current.state === 'sending') return { error: 'emails are being sent: wait for it to end, or press Stop' };
    const from = this.deps.sender();
    if ('error' in from) return { error: from.error };
    const resume = await this.deps.resume();
    if (!resume.ok) return { error: resume.problem };
    const outbox = await this.deps.outbox.latest();
    const entry = address === undefined ? [...outbox.values()].find((candidate) => SENDABLE.has(candidate.status) || candidate.status === 'skipped') : outbox.get(address.toLowerCase());
    if (entry === undefined) return { error: 'no email is written yet: press Write emails first' };
    try {
      await from.transport.sendMail(composeEmail(entry, from.sender, resume, { test: true }));
    } catch (err) {
      const failure = failureOf(err);
      return { error: failure === 'address' ? `Gmail refused the test (${describeFailure(err)})` : FAILURE_TEXT[failure] };
    }
    return { sentTo: from.sender.address };
  }

  /** Ticks a written email in (`send`) or out. One that was sent, or may have been, cannot be changed. */
  async setSend(address: string, send: boolean): Promise<{ ok: true } | { error: string }> {
    const entry = (await this.deps.outbox.latest()).get(address.toLowerCase());
    if (entry === undefined) return { error: 'no email is written for that address' };
    if (!(SENDABLE.has(entry.status) || entry.status === 'skipped')) return { error: 'that email was sent, or may have been, so it cannot be changed' };
    const status = send ? (entry.status === 'skipped' ? 'draft' : entry.status) : 'skipped';
    if (status !== entry.status) await this.deps.outbox.put({ ...entry, status }, this.now());
    return { ok: true };
  }

  private async sentToday(): Promise<number> {
    const today = indiaDay(this.now().toISOString());
    let count = 0;
    for (const entry of (await this.deps.outbox.latest()).values()) {
      if ((entry.status === 'sent' || entry.status === 'unknown') && indiaDay(entry.sentAt ?? entry.at ?? '') === today) count += 1;
    }
    return count;
  }

  /** The default wait between two sends, in half-second steps so Stop ends it at once. */
  private async pause(ms: number): Promise<void> {
    const end = Date.now() + ms;
    while (Date.now() < end && !this.stopRequested) await new Promise((resolve) => setTimeout(resolve, Math.min(500, end - Date.now())));
  }

  private finish(message: string): void {
    this.current = { state: 'idle', done: this.current.done, total: this.current.total, message };
    this.stopRequested = false;
  }

  private now(): Date {
    return this.deps.now?.() ?? new Date();
  }
}
