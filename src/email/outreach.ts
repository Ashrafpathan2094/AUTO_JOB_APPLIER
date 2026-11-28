import type { SendMailOptions } from 'nodemailer';
import { redactContacts } from '../core/contacts';
import { describeFailure } from '../core/failure-text';
import { isPlainAddress } from '../core/jd-contacts';
import type { Logger } from '../core/logger';
import { indiaDay } from '../portals/sites';
import type { OutboxEntry, OutboxStatus, OutboxStore } from '../storage/email-outbox-store';
import { composeEmail, type Sender } from './compose';
import type { EmailRequest, EmailText } from './email-writer';
import { acquireOutboxLock, outboxHeldByAnotherProcess } from './outbox-lock';
import type { Recipient } from './recipients';
import type { ResumePdf } from './resume-pdf';
import { renderTemplate, TEMPLATE_FIELDS, type TemplateField, type TemplateRead } from './template';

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
  outbox: Pick<OutboxStore, 'latest' | 'put' | 'clear'>;
  /**
   * Every address that may still be emailed (recipientsFrom over the current files): the ones found in job descriptions and the
   * ones added by hand, with an email written or not (a removed one too), but none already emailed, that may have been, or that
   * Gmail refused for good.
   */
  recipients: () => Promise<Recipient[]>;
  /**
   * The writer for the addresses found in job descriptions, set up when Write emails is pressed and there is one to write (the
   * AI needs its settings). An error says what is missing, in the words the closing message gives in brackets, and whose it is:
   * `settings` when the settings do not load at all (the found addresses wait for them), `ai` when they do but the AI cannot be
   * used (the template writes the found addresses instead). It is never given an address added by hand, nor what was typed with it.
   */
  writer: () => Promise<WriterLike | { error: string; cause: 'settings' | 'ai' }>;
  /**
   * The owner's template (loadTemplate), read once each time Write emails is pressed: it writes the addresses added by hand, and
   * the found ones when the AI cannot.
   */
  template: () => TemplateRead;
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
  /**
   * The data folder, where the lock on the outbox lives (`email-outbox.lock`): Write emails and Send all take it for the job's
   * length, so the dashboard and a posts run never write the outbox at once. With none, no lock is taken.
   */
  dataDir?: string;
  /** Who holds the lock: `dashboard` (the default), or a posts run's id. */
  lockOwner?: string;
  /** How long a job waits for a lock another holds before it is refused: 5 s (the dashboard's) by default, the run's is 60 s. */
  lockWaitMs?: number;
  log: Logger;
}

/** A lock older than this is a holder that died, and is taken over. */
export const OUTBOX_LOCK_STALE_MS = 20 * 60 * 1000;

/** Which addresses a job takes: the ones in `only` (in lower case), or every one when there is none. */
export interface JobScope {
  only?: ReadonlySet<string>;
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
  /** While writing, the AI is being set up (its settings read, its providers made ready): true only then. */
  settingUpAi?: boolean;
}

/**
 * How a failed send reads, from nodemailer's error (its `code`, the system's `originalCode`, `timeoutType`, the SMTP
 * `command` it failed at, and Gmail's `responseCode`):
 * - `login`: Gmail refused the login;
 * - `limit`: Gmail takes no more from the account for now (its daily limit, or too many too fast);
 * - `not_connected`: the connection never opened (the host not found, refused, or a connect, greeting, or TLS timeout), so
 *   nothing went out;
 * - `connection`: the connection was lost after it opened, so the email may have gone out;
 * - `blocked`: Gmail refused the email itself, not the address (its content, the attachment, the sender);
 * - `rejected`: Gmail refused the address for good (a 5xx reply to it), or it is no address at all;
 * - `address`: Gmail refused the address for now (a 4xx reply to it), or anything else: tried again on the next Send all.
 */
type SendFailure = 'login' | 'limit' | 'not_connected' | 'connection' | 'blocked' | 'rejected' | 'address';

/** System codes only a connection that never opened gives: the host was not found, or it refused to connect. */
const NEVER_CONNECTED_CODES: ReadonlySet<string> = new Set(['ECONNREFUSED', 'ENOTFOUND', 'EAI_AGAIN']);
/** nodemailer's timeouts that end a connection before anything is sent: connecting, Gmail's greeting, the TLS upgrade. */
const NEVER_CONNECTED_TIMEOUTS: ReadonlySet<string> = new Set(['CONNECT_TIMEOUT', 'GREETING_TIMEOUT', 'UPGRADE_TIMEOUT']);
/**
 * Codes for a connection lost or timed out at any point (nodemailer gives ESOCKET and ECONNECTION mid-send too, so they say
 * nothing about whether Gmail took the email).
 */
const LOST_CODES: ReadonlySet<string> = new Set(['ECONNECTION', 'ESOCKET', 'ETIMEDOUT', 'EPROTOCOL', 'ECONNRESET', 'EPIPE']);

/** A 5xx reply is for good; 503 (commands out of order) is nodemailer's one exception, as its `permanent` flag has it. */
const forGood = (reply: number): boolean => reply >= 500 && reply < 600 && reply !== 503;

function failureOf(err: unknown): SendFailure {
  const e = (err ?? {}) as { code?: unknown; originalCode?: unknown; timeoutType?: unknown; responseCode?: unknown; command?: unknown; message?: unknown };
  const code = typeof e.code === 'string' ? e.code : '';
  const originalCode = typeof e.originalCode === 'string' ? e.originalCode : '';
  const reply = typeof e.responseCode === 'number' ? e.responseCode : 0;
  const text = String(e.message ?? '');
  if (code === 'EAUTH' || reply === 535 || /username and password not accepted|application-specific password|5\.7\.8|5\.7\.9/i.test(text)) return 'login';
  if (reply === 421 || /5\.4\.5|4\.7\.0|sending limit|daily user sending|quota/i.test(text)) return 'limit';
  if (code === 'EDNS' || code === 'ETLS' || NEVER_CONNECTED_CODES.has(originalCode) || NEVER_CONNECTED_CODES.has(code) || NEVER_CONNECTED_TIMEOUTS.has(String(e.timeoutType ?? ''))) {
    return 'not_connected';
  }
  // Gmail answered with a refusal, so it did not take the email. A reply to the address (RCPT TO) is about that address
  // alone; one to the sender or the message (MAIL FROM, DATA) would come again for every email.
  if (reply >= 400) {
    if (e.command === 'RCPT TO') return forGood(reply) ? 'rejected' : 'address';
    return forGood(reply) ? 'blocked' : 'address';
  }
  // nodemailer refused the address itself before sending anything.
  if (code === 'EENVELOPE' && e.command === 'API') return 'rejected';
  if (code === 'EMESSAGE' || code === 'ESTREAM') return 'blocked';
  if (LOST_CODES.has(code) || LOST_CODES.has(originalCode)) return 'connection';
  return 'address';
}

const UNREACHABLE = 'Gmail could not be reached: check the internet connection, then press Send all again';

/** The round's message for each failure that stops it with nothing sent. */
const FAILURE_TEXT: Record<'login' | 'limit' | 'not_connected' | 'blocked', string> = {
  login: 'Gmail refused the login: check GMAIL_ADDRESS and GMAIL_APP_PASSWORD in .env (an app password, made with 2-Step Verification on)',
  limit: 'Gmail is taking no more emails from this account for now (its daily limit, or too many too fast): the rest wait as they were, send them later or tomorrow',
  not_connected: UNREACHABLE,
  blocked: "Gmail blocked the email itself (its words, the resume attached, or the account, not the address), so sending stopped with the emails as they were: Gmail's reason is in the log",
};

/** A failure's message outside a round (the login check, a test): the round's own words where they fit. */
function failureText(failure: SendFailure, err: unknown, what: string): string {
  if (failure === 'login' || failure === 'limit') return FAILURE_TEXT[failure];
  if (failure === 'not_connected' || failure === 'connection') return UNREACHABLE;
  return `Gmail refused ${what} (${describeFailure(err)})`;
}

/** Statuses that may be sent: a draft, or one Gmail refused for now (tried again). */
const SENDABLE: ReadonlySet<OutboxStatus> = new Set(['draft', 'failed']);

/** Statuses the daily limit counts, and that keep an address from being changed: sent, may have gone out, or going. */
export const WENT_OUT: ReadonlySet<OutboxStatus> = new Set(['sent', 'unknown', 'sending']);

/** Statuses an address can be removed from: an email written and not sent, ticked out, or refused for now. */
const REMOVABLE: ReadonlySet<OutboxStatus> = new Set(['draft', 'failed', 'skipped']);

/** Why a change to one address (removing, putting back, adding) was refused. */
const NOT_LISTED = 'not an address the Emails page lists';
export const ALREADY_EMAILED = 'already emailed, or may have been';
export const GMAIL_REFUSED = 'Gmail refused this address for good';
const NOT_REMOVED = 'not removed';
const IS_REMOVED = 'that address is removed: put it back first';

/** Why a change to the addresses is refused whole: a job is going. */
const JOB_GOING = 'emails are being written or sent: press Stop first';
/** Why Write emails or Send all cannot start: an address is being changed. */
const CHANGING = 'an address is being changed: try again in a moment';

/** What the template did for one kind of address in one Write emails. */
interface TemplateTally {
  /** Emails written from it. */
  written: number;
  /** Addresses left unwritten because it cannot be used. */
  waiting: number;
  /** Addresses left unwritten for a detail it asks for, and the fields missing among them. */
  needDetail: number;
  missing: Set<TemplateField>;
  /** Addresses whose email, filled in, cannot be sent (an empty or too long subject or body), and the first one's problem. */
  unusable: number;
  unusableProblem?: string;
}

const templateTally = (): TemplateTally => ({ written: 0, waiting: 0, needDetail: 0, missing: new Set(), unusable: 0 });

/** The placeholders of `missing`, in the order name, company, role: "{name}, {company}". */
const placeholdersOf = (missing: ReadonlySet<TemplateField>): string =>
  TEMPLATE_FIELDS.filter((field) => missing.has(field))
    .map((field) => `{${field}}`)
    .join(', ');

/** Why the AI wrote no more, as the log line says it. */
const STOPPED_LOG: Record<'settings' | 'ai' | 'unavailable', string> = {
  settings: 'the settings could not be loaded',
  ai: 'it cannot be used',
  unavailable: 'no provider answered',
};

/** "1 address found in a job description", or "n addresses found in job descriptions". */
const foundCount = (count: number): string => (count === 1 ? '1 address found in a job description' : `${count} addresses found in job descriptions`);

/** What one Write emails wrote from the template and left unwritten, for its closing message. */
interface WritingTally {
  /** The template's problem, when it cannot be used. */
  problem?: string;
  /** The addresses added by hand, every one of them the template's. */
  byHand: TemplateTally;
  /** The addresses found in job descriptions that the template wrote, or would have, because the AI could not. */
  found: TemplateTally;
  /** Addresses found in job descriptions whose email from the AI failed its checks: they wait for a later press. */
  left: number;
  /**
   * Why the AI wrote no more, when it stopped, and what was said: the settings do not load (`settings`), the AI cannot be used
   * (`ai`), or no provider answered (`unavailable`).
   */
  aiStopped?: { cause: 'settings' | 'ai' | 'unavailable'; why: string };
}

/** How many emails went out, or may have, on India's `day`, as the daily limit counts them. */
export function sentOnDay(entries: Iterable<OutboxEntry>, day: string): number {
  let count = 0;
  for (const entry of entries) if (WENT_OUT.has(entry.status) && indiaDay(entry.sentAt ?? entry.at ?? '') === day) count += 1;
  return count;
}

/**
 * The Emails page's jobs (design: The Emails page): writing one email per address, sending them paced and capped, a test to the
 * owner, ticking a draft in or out, removing an address or putting it back, running the service's other changes to the
 * addresses (`change`), and, at start, marking a send left going as unknown. One job at a time, and one change at a time.
 */
export class EmailOutreach {
  private current: OutreachStatus = { state: 'idle', done: 0, total: 0 };
  private stopRequested = false;
  /**
   * Changes to the addresses going or waiting their turn (a removal, a put back, a tick, an address added or deleted). Write
   * emails and Send all are refused while there is one, not made to wait, so no job reads an address before its change lands.
   */
  private changing = 0;
  /** The last change: each change runs after the one before it ends (see `serialized`). */
  private changes: Promise<unknown> = Promise.resolve();
  /** Gives back the lock on the outbox the job going holds; `finish` calls it before the job reads as ended. */
  private releaseLock?: () => Promise<void>;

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
    // A posts run that is sending holds the lock: the email it has in hand is going out, so it is not marked unknown.
    if (this.deps.dataDir !== undefined && (await outboxHeldByAnotherProcess(this.deps.dataDir, OUTBOX_LOCK_STALE_MS))) {
      this.deps.log.info('emails: another process is writing or sending emails now, so the emails going out are left as they are');
      return 0;
    }
    let marked = 0;
    for (const entry of (await this.deps.outbox.latest()).values()) {
      if (entry.status !== 'sending') continue;
      await this.deps.outbox.put({ ...entry, status: 'unknown', error: 'the dashboard stopped while this email was being sent; it may have gone out' }, this.now());
      marked += 1;
    }
    if (marked > 0) this.deps.log.warn(`emails: ${marked} email${marked === 1 ? ' was' : 's were'} being sent when the dashboard stopped, so they read as unknown and are never sent again`);
    return marked;
  }

  /**
   * Starts writing an email for every address that has none yet (a removed address has its entry, so it is never written to).
   * An error says why it cannot start: a job is going, or, for the moment, an address is being changed.
   */
  async startWriting(scope: JobScope = {}): Promise<{ started: true } | { error: string }> {
    if (this.current.state !== 'idle') return { error: 'emails are being written or sent already' };
    if (this.changing > 0) return { error: CHANGING };
    // Taken at once, before the lock is waited for, so a second press cannot start a second job.
    const before = this.current;
    this.stopRequested = false;
    // The AI is named only once it is being set up: the emails may all be the template's.
    this.current = { state: 'writing', done: 0, total: 0, message: 'writing emails' };
    const refused = await this.takeLock();
    if (refused !== undefined) {
      this.current = before;
      return refused;
    }
    void this.writeAll(scope.only).catch((err) => this.finish(`writing stopped: ${describeFailure(err)}`));
    return { started: true };
  }

  /** Takes the lock on the outbox for the job being started; an error says who holds it. */
  private async takeLock(): Promise<{ error: string } | undefined> {
    if (this.deps.dataDir === undefined) return undefined;
    try {
      const lock = await acquireOutboxLock(this.deps.dataDir, {
        owner: this.deps.lockOwner ?? 'dashboard',
        waitMs: this.deps.lockWaitMs ?? 5000,
        staleMs: OUTBOX_LOCK_STALE_MS,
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
      this.deps.log.warn('emails: the lock on the outbox could not be released; it is taken over after 20 minutes');
    }
  }

  /**
   * Writes the addresses with no email yet: first the ones added by hand, from the owner's template with no AI request, then the
   * ones found in job descriptions, by the AI. When the AI cannot be used, or no provider answers, the found ones it has not
   * written are written from the template instead; when the settings do not load at all, they wait. A template that cannot be
   * used never holds up the AI's emails, and an AI that cannot write never undoes the template's.
   */
  private async writeAll(only?: ReadonlySet<string>): Promise<void> {
    const outbox = await this.deps.outbox.latest();
    const unwritten = (await this.deps.recipients()).filter((recipient) => !outbox.has(recipient.address) && (only === undefined || only.has(recipient.address)));
    // An address added by hand is never written by the AI, nor are the details typed with it given to one. Only the two kinds
    // are written and counted, so the counts always add up.
    const byHand = unwritten.filter((recipient) => recipient.source === 'added');
    const found = unwritten.filter((recipient) => recipient.source === 'jd');
    const total = byHand.length + found.length;
    this.current = { state: 'writing', done: 0, total, message: total === 0 ? undefined : `writing ${total} email${total === 1 ? '' : 's'}` };
    if (total === 0) return this.finish('every address has an email written already');
    // The template is read once, now, for every email of this press it writes: a template saved while they are written changes
    // none of them.
    const read = this.deps.template();
    const tally: WritingTally = { ...(read.ok ? {} : { problem: read.problem }), byHand: templateTally(), found: templateTally(), left: 0 };
    if (!(await this.writeFromTemplate(byHand, read, tally.byHand))) return;
    // The AI is set up only when a found address needs it, so the template's emails never wait for a provider.
    if (found.length === 0) return this.finishWriting(tally);
    if (this.stopRequested) return this.finish(`stopped: ${this.current.done} written`);
    const writing = this.current.message;
    this.current = { ...this.current, message: 'getting the AI ready', settingUpAi: true };
    const writer = await this.deps.writer();
    this.current = { ...this.current, message: writing, settingUpAi: undefined };
    if ('error' in writer) {
      tally.aiStopped = { cause: writer.cause, why: writer.error };
      // The template stands in only for an AI that cannot be used. Settings that do not load at all are the owner's to put
      // right, and a template email written now could never be replaced by the AI's: the found addresses wait.
      if (writer.cause === 'ai' && !(await this.writeFromTemplate(found, read, tally.found))) return;
      return this.finishWriting(tally);
    }
    for (const [index, recipient] of found.entries()) {
      if (this.stopRequested) return this.finish(`stopped: ${this.current.done} written`);
      const text = await writer.write({ job: { title: recipient.title, company: recipient.company }, description: recipient.description });
      if (text === undefined) {
        if (writer.unavailable !== undefined) {
          // No provider answered: this address and the ones after it are the template's. One whose email the AI wrote and could
          // not use is not, and waits for a later press.
          tally.aiStopped = { cause: 'unavailable', why: describeFailure(writer.unavailable) };
          if (await this.writeFromTemplate(found.slice(index), read, tally.found)) this.finishWriting(tally);
          return;
        }
        tally.left += 1;
        continue;
      }
      // The AI took a while: the owner may have removed or ticked out this address since, or the other process may have written it.
      if (await this.hasEntryNow(recipient.address)) {
        this.current = { ...this.current, total: Math.max(this.current.done, this.current.total - 1) };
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
    return this.finishWriting(tally);
  }

  /** True when the address has an entry in the outbox right now, whatever its status: a removal, a tick-out, or a written email. */
  private async hasEntryNow(address: string): Promise<boolean> {
    return (await this.deps.outbox.latest()).has(address);
  }

  /**
   * Writes `recipients` from the template read when Write emails was pressed (`read`), counting in `tally` what it wrote and why
   * the others wait: the template cannot be used, a detail it asks for is missing (with no fallback words), or the email filled
   * in cannot be sent. An address added by hand fills {name}, {company}, and {role} with what was typed with it; a found one fills
   * {company} and {role} with its job's company and title, and {name} never (no name is known), so only fallback words can.
   * False when Stop ended the job.
   */
  private async writeFromTemplate(recipients: readonly Recipient[], read: TemplateRead, tally: TemplateTally): Promise<boolean> {
    if (!read.ok) {
      tally.waiting += recipients.length;
      return true;
    }
    for (const recipient of recipients) {
      if (this.stopRequested) {
        this.finish(`stopped: ${this.current.done} written`);
        return false;
      }
      const values = recipient.source === 'added' ? { name: recipient.name, company: recipient.company, role: recipient.title } : { company: recipient.company, role: recipient.title };
      const email = renderTemplate(read.template, values);
      if (!email.ok) {
        if ('missing' in email) {
          tally.needDetail += 1;
          for (const field of email.missing) tally.missing.add(field);
        } else {
          tally.unusable += 1;
          tally.unusableProblem ??= email.problem;
        }
        continue;
      }
      // Read again just before the write: an address removed, ticked out, or written by the other process since the outbox was read is left alone.
      if (await this.hasEntryNow(recipient.address)) {
        this.current = { ...this.current, total: Math.max(this.current.done, this.current.total - 1) };
        continue;
      }
      await this.deps.outbox.put(
        {
          address: recipient.address,
          status: 'draft',
          subject: email.subject,
          body: email.body,
          // A found address's job, kept as the AI's emails keep it; an address added by hand has none.
          ...(recipient.site !== undefined ? { site: recipient.site, jobId: recipient.jobId, applicationId: recipient.applicationId } : {}),
          // A role or company not typed is left out, so the view reads it as none.
          ...(recipient.title.trim() !== '' ? { title: recipient.title } : {}),
          ...(recipient.company.trim() !== '' ? { company: recipient.company } : {}),
          provider: 'template',
          writtenAt: this.now().toISOString(),
        },
        this.now(),
      );
      tally.written += 1;
      this.current = { ...this.current, done: this.current.done + 1 };
    }
    return true;
  }

  /**
   * Ends Write emails with what it did: how many were written and how many of those from the template; then, each only when
   * there are any, the addresses added by hand that wait for the template (with its problem) or for a detail (naming the
   * placeholders), or whose email filled in cannot be sent (with the first one's problem), and the found ones whose email from
   * the AI failed its checks. When the AI stopped (it cannot be used, or no provider answered), it says how many found addresses
   * the template wrote instead, and why, or why the AI could not when the template wrote none; then the found ones that wait for
   * the template, as the added ones do. Settings that do not load are said as such: the template writes nothing for them. The
   * emails written before stay. A found address the template wrote keeps that email, which the AI never replaces on its own (a
   * provider out for a minute would make it for good), so the message says how to leave it out or have the AI write it. The log
   * only counts.
   */
  private finishWriting(tally: WritingTally): void {
    const { byHand, found, aiStopped } = tally;
    const written = this.current.done;
    const fromTemplate = byHand.written + found.written;
    const problem = tally.problem ?? 'it cannot be used';
    const parts: string[] = [];
    if (written > 0 || aiStopped === undefined) parts.push(`wrote ${written} email${written === 1 ? '' : 's'}${fromTemplate > 0 ? `, ${fromTemplate} from your template` : ''}`);
    if (byHand.waiting > 0) parts.push(`${byHand.waiting} ${byHand.waiting === 1 ? 'address you added waits' : 'addresses you added wait'} for your template (${problem})`);
    if (byHand.needDetail > 0) {
      const one = byHand.needDetail === 1;
      parts.push(`${byHand.needDetail} ${one ? 'needs' : 'need'} a detail your template asks for (${placeholdersOf(byHand.missing)}): add ${one ? 'it again with the detail' : 'them again with it'}, or give the placeholder fallback words`);
    }
    if (byHand.unusable > 0) parts.push(`${byHand.unusable} could not be written from your template (${byHand.unusableProblem ?? 'the email filled in cannot be sent'})`);
    if (tally.left > 0) parts.push(`${tally.left} could not be written by the AI, press Write emails again later`);
    if (aiStopped !== undefined) {
      const { cause, why } = aiStopped;
      if (found.written > 0) {
        parts.push(
          `your template wrote ${found.written} for addresses found in job descriptions, since ${cause === 'ai' ? 'the AI cannot be used' : 'no AI provider answered'} (${why}); ` +
            'they stay as written: untick any you would rather not send, or press Forget this email on one to have the AI write it next time',
        );
      } else if (cause === 'ai') parts.push(`the AI cannot be used, so no email can be written for the addresses found in job descriptions (${why})`);
      else if (cause === 'unavailable') parts.push(`no AI provider could write the emails (${why}): try again later`);
      else parts.push(`the settings in .env could not be loaded, so no email can be written for the addresses found in job descriptions (${why})`);
    }
    if (found.waiting > 0) parts.push(`${foundCount(found.waiting)} ${found.waiting === 1 ? 'waits' : 'wait'} for your template ${byHand.waiting > 0 ? 'too' : `(${problem})`}`);
    if (found.needDetail > 0) {
      // A found address cannot be added by hand with the detail: fallback words, or the AI on a later press, write it.
      const one = found.needDetail === 1;
      parts.push(`${foundCount(found.needDetail)} ${one ? 'needs' : 'need'} a detail your template asks for (${placeholdersOf(found.missing)}): give the placeholder fallback words, or press Write emails again once the AI can write ${one ? 'it' : 'them'}`);
    }
    if (found.unusable > 0) parts.push(`${foundCount(found.unusable)} could not be written from your template (${found.unusableProblem ?? 'the email filled in cannot be sent'})`);
    const counts = [
      `wrote ${written} email${written === 1 ? '' : 's'}${fromTemplate > 0 ? ` (${fromTemplate} from the template)` : ''}`,
      byHand.waiting > 0 ? `${byHand.waiting} added by hand wait for the template, which cannot be used` : '',
      byHand.needDetail > 0 ? `${byHand.needDetail} added by hand need a detail the template asks for` : '',
      byHand.unusable > 0 ? `${byHand.unusable} added by hand could not be written from the template` : '',
      tally.left > 0 ? `${tally.left} could not be written by the AI and wait for a later press` : '',
      aiStopped !== undefined ? `the AI could not write the rest (${STOPPED_LOG[aiStopped.cause]})` : '',
      found.written > 0 ? `${found.written} found in job descriptions written from the template instead` : '',
      found.waiting > 0 ? `${found.waiting} found in job descriptions wait for the template, which cannot be used` : '',
      found.needDetail > 0 ? `${found.needDetail} found in job descriptions need a detail the template asks for` : '',
      found.unusable > 0 ? `${found.unusable} found in job descriptions could not be written from the template` : '',
    ];
    this.deps.log.info(`emails: ${counts.filter((part) => part !== '').join('; ')}`);
    this.finish(parts.join('; '));
  }

  /** Starts sending every ticked draft (and every one Gmail refused for now), paced and capped. An error says why it cannot start. */
  async startSending(scope: JobScope = {}): Promise<{ started: true } | { error: string }> {
    if (this.current.state !== 'idle') return { error: 'emails are being written or sent already' };
    if (this.changing > 0) return { error: CHANGING };
    // Taken at once, before anything is awaited, so a second press (another tab) cannot start a second round; a Stop pressed
    // from here on, while Gmail's login is checked too, ends the round before its first email.
    const before = this.current;
    this.current = { state: 'sending', done: 0, total: 0, message: 'checking Gmail' };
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
      const from = this.deps.sender();
      if ('error' in from) return await refuse(from.error);
      const resume = await this.deps.resume();
      if (!resume.ok) return await refuse(resume.problem);
      const queue = [...(await this.deps.outbox.latest()).values()].filter((entry) => SENDABLE.has(entry.status) && (scope.only === undefined || scope.only.has(entry.address)));
      if (queue.length === 0) return await refuse('no emails to send: press Write emails first, or tick the ones to send');
      // The login is tried before any email is touched: a wrong password or no connection changes nothing.
      if (from.transport.verify) {
        try {
          await from.transport.verify();
        } catch (err) {
          this.deps.log.warn(`emails: Gmail could not be used (${redactContacts(describeFailure(err))})`);
          return await refuse(failureText(failureOf(err), err, 'the login'));
        }
      }
      this.current = { state: 'sending', done: 0, total: queue.length, message: `sending ${queue.length} email${queue.length === 1 ? '' : 's'}` };
      void this.sendAll(queue, from, resume).catch((err) => {
        this.deps.log.warn(`emails: sending stopped (${redactContacts(describeFailure(err))})`);
        this.finish(`sending stopped: ${describeFailure(err)}`);
      });
      return { started: true };
    } catch (err) {
      return await refuse(`sending could not start (${describeFailure(err)})`);
    }
  }

  private async sendAll(queue: OutboxEntry[], from: { sender: Sender; transport: MailTransport }, resume: Extract<ResumePdf, { ok: true }>): Promise<void> {
    for (let i = 0; i < queue.length; i += 1) {
      if (this.stopRequested) return this.finish(`stopped: ${this.current.done} sent`);
      if (sentOnDay((await this.deps.outbox.latest()).values(), indiaDay(this.now().toISOString())) >= this.deps.maxPerDay) {
        return this.finish(`today's limit of ${this.deps.maxPerDay} emails is reached: ${this.current.done} sent now, the rest wait for tomorrow`);
      }
      if (i > 0) {
        const ms = this.deps.minDelayMs + Math.floor(Math.random() * (this.deps.maxDelayMs - this.deps.minDelayMs + 1));
        this.current = { ...this.current, nextAt: new Date(this.now().getTime() + ms).toISOString() };
        await (this.deps.wait ?? ((wait) => this.pause(wait)))(ms);
        this.current = { ...this.current, nextAt: undefined };
        if (this.stopRequested) return this.finish(`stopped: ${this.current.done} sent`);
      }
      // A test may have run since the queue was read (unticking waits for the round to end).
      const entry = (await this.deps.outbox.latest()).get(queue[i].address);
      if (entry === undefined || !SENDABLE.has(entry.status)) continue;
      if (!isPlainAddress(entry.address)) {
        // Written before addresses were checked this way: a mail program could read it as two recipients, so it never goes.
        await this.deps.outbox.put({ ...entry, status: 'rejected', error: 'this is not one plain email address, so it is never sent' }, this.now());
        this.deps.log.warn('emails: one written email is not to one plain address, so it is never sent');
        continue;
      }
      await this.deps.outbox.put({ ...entry, status: 'sending', error: undefined }, this.now());
      let info: { messageId?: string };
      try {
        info = await from.transport.sendMail(composeEmail(entry, from.sender, resume));
      } catch (err) {
        const stopped = await this.afterFailure(entry, err);
        if (stopped !== undefined) return this.finish(stopped);
        continue;
      }
      // Gmail took it, so it is sent whatever happens next. A record that cannot be written leaves the email at sending, which
      // reads as may-have-gone-out (never sent again, and unknown after a restart), and the round stops so nothing more goes
      // out unrecorded.
      this.current = { ...this.current, done: this.current.done + 1 };
      try {
        await this.deps.outbox.put({ ...entry, status: 'sent', error: undefined, sentAt: this.now().toISOString(), messageId: info.messageId }, this.now());
      } catch (err) {
        this.deps.log.error(`emails: an email went out but could not be recorded as sent (${redactContacts(describeFailure(err))}); it is never sent again, and sending stopped`);
        return this.finish(`an email went out but could not be recorded (${describeFailure(err)}), so sending stopped; it is never sent again`);
      }
    }
    const sent = this.current.done;
    this.deps.log.info(`emails: sent ${sent} email${sent === 1 ? '' : 's'}`);
    return this.finish(`sent ${sent} email${sent === 1 ? '' : 's'}`);
  }

  /** Records a send Gmail did not take, and says how the round goes on: its closing message when it stops, else undefined. */
  private async afterFailure(entry: OutboxEntry, err: unknown): Promise<string | undefined> {
    const failure = failureOf(err);
    const reason = redactContacts(describeFailure(err));
    switch (failure) {
      case 'connection':
        // The login worked at the start, so a connection lost now may have been lost after Gmail took the email: it may have
        // gone out, so it is never sent again (a lost chance beats a second email to the same person).
        await this.deps.outbox.put({ ...entry, status: 'unknown', error: `the connection to Gmail was lost while sending; it may have gone out (${describeFailure(err)})` }, this.now());
        this.deps.log.warn(`emails: ${UNREACHABLE} (${reason}); the email being sent may have gone out, so it reads as unknown`);
        return `${UNREACHABLE}; the email being sent may have gone out, so it reads as unknown and is not sent again`;
      case 'rejected':
        await this.deps.outbox.put({ ...entry, status: 'rejected', error: describeFailure(err) }, this.now());
        this.deps.log.warn(`emails: Gmail refused one address for good (${reason}); it is never tried again`);
        return undefined;
      case 'address':
        await this.deps.outbox.put({ ...entry, status: 'failed', error: describeFailure(err) }, this.now());
        this.deps.log.warn(`emails: Gmail refused one email for now (${reason}); it is tried again on the next Send all`);
        return undefined;
      default:
        // Nothing went out, and it is not this email's doing: it goes back as it was, for the next Send all.
        await this.deps.outbox.put({ ...entry }, this.now());
        this.deps.log.warn(`emails: ${FAILURE_TEXT[failure]} (${reason})`);
        return FAILURE_TEXT[failure];
    }
  }

  /** Sends one written email to the owner's own address, marked as a test; nothing is recorded for its recipient. Never a removed one. */
  async sendTest(address?: string): Promise<{ sentTo: string } | { error: string }> {
    if (this.current.state === 'sending') return { error: 'emails are being sent: wait for it to end, or press Stop' };
    const from = this.deps.sender();
    if ('error' in from) return { error: from.error };
    const resume = await this.deps.resume();
    if (!resume.ok) return { error: resume.problem };
    const outbox = await this.deps.outbox.latest();
    const entry = address === undefined ? [...outbox.values()].find((candidate) => SENDABLE.has(candidate.status) || candidate.status === 'skipped') : outbox.get(address.toLowerCase());
    if (entry === undefined) return { error: 'no email is written yet: press Write emails first' };
    if (entry.status === 'removed') return { error: IS_REMOVED };
    try {
      await from.transport.sendMail(composeEmail(entry, from.sender, resume, { test: true }));
    } catch (err) {
      return { error: failureText(failureOf(err), err, 'the test') };
    }
    return { sentTo: from.sender.address };
  }

  /**
   * Ticks a written email in (`send`) or out. One that was sent, may have been, or was refused for good cannot be changed, nor
   * can a removed one (Put back gives it back as it was). It runs after the changes before it, as every change does, so a tick
   * pressed with a removal can never undo it.
   */
  async setSend(address: string, send: boolean): Promise<{ ok: true } | { error: string }> {
    // The round reads each email just before sending it; a change made then could land after that read and be lost.
    if (this.current.state === 'sending') return { error: 'emails are being sent: press Stop first, then change which ones go' };
    return this.serialized(async () => {
      const entry = (await this.deps.outbox.latest()).get(address.toLowerCase());
      if (entry === undefined) return { error: 'no email is written for that address' };
      if (entry.status === 'removed') return { error: IS_REMOVED };
      if (entry.status === 'rejected') return { error: 'Gmail refused that address for good, so it is never sent' };
      if (!(SENDABLE.has(entry.status) || entry.status === 'skipped')) return { error: 'that email was sent, or may have been, so it cannot be changed' };
      const status = send ? (entry.status === 'skipped' ? 'draft' : entry.status) : 'skipped';
      if (status !== entry.status) await this.deps.outbox.put({ ...entry, status }, this.now());
      return { ok: true as const };
    });
  }

  /**
   * Runs a change to the addresses (the service's adding and deleting, and removing and putting back here) under the guard every
   * change shares: refused whole while a job is going, as unticking is, since the job reads the addresses as it goes and a
   * change landing under it could be lost; else run after the changes before it, with Write emails and Send all refused until
   * it ends.
   */
  async change<T>(task: () => Promise<T>): Promise<T | { error: string }> {
    if (this.current.state !== 'idle') return { error: JOB_GOING };
    return this.serialized(task);
  }

  /**
   * Runs one change after the one before it ends, so two never read the same entry and the later undoes the earlier, and counts
   * it in `changing` from now until it ends. One that fails does not stop the next.
   */
  private serialized<T>(task: () => Promise<T>): Promise<T> {
    this.changing += 1;
    const run = this.changes.then(task);
    this.changes = run.catch(() => undefined);
    return run.finally(() => {
      this.changing -= 1;
    });
  }

  /**
   * Removes addresses from the emailing (`removed`), or puts them back. A removed address gets no email written and none sent.
   * Removing: an address with no email gets an entry of its own, so Write emails passes it by; one with an email written and not
   * sent keeps its text and the state it had (`removedFrom`). An address the Emails page does not list, one already emailed (or
   * that may have been), and one Gmail refused for good are refused. Putting back: one removed with its email written gets it
   * back as it was, ticked out if it was (`skipped`), else a draft (a failed one too, and one removed before `removedFrom` was
   * kept); one removed before any was written is cleared, so the next Write emails writes it; one not removed is refused. A
   * change (see `change`).
   */
  async setRemoved(addresses: readonly string[], removed: boolean): Promise<{ changed: number; refused: Array<{ address: string; why: string }> } | { error: string }> {
    return this.change(async () => {
      const outbox = await this.deps.outbox.latest();
      // The addresses Write emails would write to, read only when one with no entry is asked to be removed.
      let listed: Set<string> | undefined;
      let changed = 0;
      const refused: Array<{ address: string; why: string }> = [];
      for (const address of new Set(addresses.map((value) => value.trim().toLowerCase()))) {
        const entry = outbox.get(address);
        if (removed) {
          if (entry === undefined) {
            listed ??= new Set((await this.deps.recipients()).map((recipient) => recipient.address));
            if (!listed.has(address)) {
              refused.push({ address, why: NOT_LISTED });
              continue;
            }
            await this.deps.outbox.put({ address, status: 'removed', subject: '', body: '' }, this.now());
          } else if (entry.status === 'removed') {
            continue;
          } else if (REMOVABLE.has(entry.status)) {
            await this.deps.outbox.put({ ...entry, status: 'removed', removedFrom: entry.status }, this.now());
          } else {
            refused.push({ address, why: entry.status === 'rejected' ? GMAIL_REFUSED : ALREADY_EMAILED });
            continue;
          }
        } else {
          if (entry?.status !== 'removed') {
            refused.push({ address, why: NOT_REMOVED });
            continue;
          }
          if (typeof entry.body === 'string' && entry.body.trim() !== '') {
            // The owner's untick outlasts a Remove and a Put back (a Remove all, say); the line drops what it was removed from.
            await this.deps.outbox.put({ ...entry, status: entry.removedFrom === 'skipped' ? 'skipped' : 'draft', removedFrom: undefined }, this.now());
          } else {
            await this.deps.outbox.clear(address, this.now());
          }
        }
        changed += 1;
      }
      if (changed > 0 || refused.length > 0) {
        const what = removed ? 'removed' : 'put back';
        this.deps.log.info(`emails: ${changed} address${changed === 1 ? '' : 'es'} ${what}${refused.length > 0 ? `, ${refused.length} refused` : ''}`);
      }
      return { changed, refused };
    });
  }

  /** The default wait between two sends, in half-second steps so Stop ends it at once. */
  private async pause(ms: number): Promise<void> {
    const end = Date.now() + ms;
    while (Date.now() < end && !this.stopRequested) await new Promise((resolve) => setTimeout(resolve, Math.min(500, end - Date.now())));
  }

  /** Ends the job: the lock is given back first, so the next job (here or in the dashboard) never finds it still held. */
  private finish(message: string): void {
    const ended: OutreachStatus = { state: 'idle', done: this.current.done, total: this.current.total, message };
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
