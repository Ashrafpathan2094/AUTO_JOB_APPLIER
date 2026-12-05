import { readFileSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { parse as parseDotenv } from 'dotenv';
import { OpenAiCompatibleClient } from '../ai/openai-compatible-client';
import { resumeCandidate, yamlCandidate, type CandidateProfile } from '../ai/prompt';
import { chainOptionsFromConfig, ProviderChain } from '../ai/provider-chain';
import { ProviderStateStore } from '../ai/provider-state';
import { ConfigError, loadConfig, type Config, type ConfigOptions } from '../config/env';
import { loadProfile, ProfileError, renderProfileForPrompt, type Profile } from '../config/profile';
import { loadResumeText } from '../config/resume';
import { redactContacts } from '../core/contacts';
import { describeFailure } from '../core/failure-text';
import { isPlainAddress } from '../core/jd-contacts';
import type { Logger } from '../core/logger';
import type { ContactSite } from '../core/types';
import { indiaDay } from '../portals/sites';
import type { AddedEmailsStore } from '../storage/added-emails-store';
import { AI_USAGE_FILE, AiUsageStore } from '../storage/ai-usage-store';
import type { ApplicationStore } from '../storage/application-store';
import { OutboxStore, type OutboxEntry, type OutboxStatus } from '../storage/email-outbox-store';
import type { JdContactLine, JdContactsStore } from '../storage/jd-contacts-store';
import { JdTextStore } from '../storage/jd-text-store';
import { gmailTransport } from './compose';
import { EmailWriter } from './email-writer';
import { ALREADY_EMAILED, EmailOutreach, GMAIL_REFUSED, sentOnDay, WENT_OUT, type MailTransport, type OutreachDeps, type OutreachStatus } from './outreach';
import { recipientsFrom, writtenAsFound } from './recipients';
import { findResumePdf } from './resume-pdf';
import { loadTemplate, readTemplateFile, renderTemplate, saveTemplate as saveTemplateFile, TemplateChangedError, type TemplateRead } from './template';

/** A line that names the owner or says how to reach them or their pages: a name, profile link, or contact line, by its label. */
const IDENTITY_LINE = /^\s*(-\s*)?(full\s*name|name|linkedin|github|gitlab|portfolio|web\s*site|blog|e-?mail|phone|mobile|contact|address)\b\s*[:=-]/i;
/** A link, with its scheme or without (`github.com/someone`): an email has none, so the AI is given none. */
const LINK = /\b(?:https?:\/\/|www\.)\S+|\b(?:linkedin|github|gitlab|behance|dribbble|medium)\.com\/\S*/gi;
const escapeRegExp = (text: string): string => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/**
 * The resume or profile text an email is written from, without what names the owner or points to them: lines labelled as a
 * name, profile link, or contact; the owner's name wherever it shows (`ownName`, in any case and spacing, as a resume's top
 * line has it); links; and any address or number left. The email states none of these (the signature adds the name and
 * number), so the AI is not given them.
 */
export function emailCandidateText(text: string, ownName?: string): string {
  const words = ownName?.trim().split(/\s+/).filter((word) => word !== '') ?? [];
  const name = words.length > 0 ? new RegExp(words.map(escapeRegExp).join('\\s+'), 'gi') : undefined;
  const lines = text
    .split(/\r?\n/)
    .filter((line) => !IDENTITY_LINE.test(line))
    .map((line) => (name === undefined ? line : line.replace(name, '')).replace(LINK, '').replace(/\s+$/, ''));
  return redactContacts(lines.filter((line, i) => line.trim() !== '' || (i > 0 && lines[i - 1].trim() !== '')).join('\n')).trim();
}

/** One written email as the Emails page shows it. */
export interface DraftView {
  address: string;
  status: OutboxStatus;
  subject: string;
  body: string;
  title: string | null;
  company: string | null;
  site: ContactSite | null;
  applicationId: string | null;
  writtenAt: string | null;
  sentAt: string | null;
  error: string | null;
  /**
   * Whether it was written from the owner's template (an address added by hand, or a found one when the AI could not write it),
   * not by the AI.
   */
  fromTemplate: boolean;
  /**
   * Whether Forget this email can take it back (OutreachService.forget): an email the template wrote for an address found in a
   * job description, in place of the AI, and not sent.
   */
  forgettable: boolean;
}

/** What the Emails page's panel shows: the setup, the job going, the counts, and the written emails. No password, ever. */
export interface OutreachView {
  setup: {
    /** Whether GMAIL_ADDRESS and GMAIL_APP_PASSWORD are both set. */
    gmail: boolean;
    /** The address the emails go from (the owner's own), when set. */
    address: string | null;
    resume: { ok: boolean; filename: string | null; problem: string | null };
    maxPerDay: number;
    sentToday: number;
    /**
     * The owner's template (EMAIL_TEMPLATE_PATH), for the addresses added by hand and for the found ones when no AI provider
     * answers: whether it can be used, and why not.
     */
    template: { ok: boolean; path: string; problem: string | null };
  };
  status: OutreachStatus;
  /**
   * Addresses with no email written yet (`waiting`, of both kinds; `waitingAdded`, those added by hand), the addresses added by
   * hand whatever their state (`added`), and the others by state (`removed` counts the addresses the owner took off).
   */
  counts: { waiting: number; waitingAdded: number; added: number } & Record<OutboxStatus, number>;
  /** The written emails; a removed address is left out, written or not. */
  drafts: DraftView[];
}

/** The Emails page's emailing, as the dashboard's routes call it. */
export interface OutreachService {
  view(): Promise<OutreachView>;
  /** Starts Write emails; an error says why it cannot start (a job going, or an address being changed). */
  write(): Promise<{ started: true } | { error: string }>;
  send(): Promise<{ started: true } | { error: string }>;
  stop(): void;
  test(address?: string): Promise<{ sentTo: string } | { error: string }>;
  setSend(address: string, send: boolean): Promise<{ ok: true } | { error: string }>;
  /** Removes addresses from the emailing, or puts them back (EmailOutreach.setRemoved). */
  setRemoved(addresses: readonly string[], removed: boolean): Promise<{ changed: number; refused: Array<{ address: string; why: string }> } | { error: string }>;
  /**
   * Adds addresses by hand, each with the company, role, and name given (a name with one address only), or gives an address
   * added before new details while no email is written for it. Each address refused says why; the whole call is refused while
   * a job is going.
   */
  add(input: { addresses: readonly string[]; name?: string; company?: string; role?: string }): Promise<{ added: number; updated: number; refused: Array<{ address: string; why: string }> } | { error: string }>;
  /**
   * Deletes addresses added by hand, with any email written for them and not sent. One already emailed, or that may have been,
   * is kept so it is never emailed twice. One the page also writes to as found in a job description, on any site, stays listed
   * as found and removed (refused for good still if Gmail refused it), so deleting never leaves it in line for an email; `kept`
   * names these. A no-reply or support kind of address is never written to as found, so it is cleared as one only added by hand
   * is. The whole call is refused while a job is going.
   */
  deleteAdded(addresses: readonly string[]): Promise<{ deleted: number; refused: Array<{ address: string; why: string }>; kept: string[] } | { error: string }>;
  /**
   * Forget this email: clears the entry of each address whose email the template wrote in place of the AI (an address the page
   * writes to as found in a job description, not added by hand) and that is not sent (a draft, refused for now, or left out), so
   * the next Write emails hands it to the AI, or to the template again while the AI still cannot write. Any other address is
   * refused with why: one emailed, that may have been, or that Gmail refused for good, and every other email (the AI's, one
   * for an address added by hand, a removed one) or no email. The whole call is refused while a job is going.
   */
  forget(addresses: readonly string[]): Promise<{ forgotten: number; refused: Array<{ address: string; why: string }> } | { error: string }>;
  /**
   * Every address the page can write to, with its state: its outbox state, `waiting` for one with no email written yet, or
   * `needs_detail` for one added by hand with none written whose details lack one the template asks for (with no fallback
   * words), or whose email filled in from them cannot be sent (an empty or too long subject or body). An address left out of the
   * emailing (a role address found in a job description and not added by hand, the owner's own, or not one plain address) is
   * not in it.
   */
  states(): Promise<Map<string, OutboxStatus | 'waiting' | 'needs_detail'>>;
  /** Marks a send left going when the dashboard last stopped as unknown; run once at start. */
  recover(): Promise<number>;
  /**
   * The owner's template as the Emails page edits it: the file EMAIL_TEMPLATE_PATH names (`path`, as set), whether it is there,
   * its text (null when it is not there or cannot be read), the text of the example the repository ships (null when that cannot
   * be read), and whether Write emails can use the template, with its problem when not.
   */
  template(): Promise<{ path: string; exists: boolean; text: string | null; example: string | null; ok: boolean; problem: string | null }>;
  /**
   * Saves the template's text to the file EMAIL_TEMPLATE_PATH names, and to no other (the file it replaces kept as
   * `<file>.previous`), and answers whether Write emails can use it; a text that cannot be used yet is saved all the same. Not a
   * change to the addresses, so it is allowed while a job is going: Write emails read the template when it was pressed. An error
   * says why the file could not be written. With `opened`, the text the page opened the file with (null: no file), a file that
   * changed since (edited by hand, or saved from another tab) is not written, and `changed` says so.
   */
  saveTemplate(text: string, opened?: string | null): Promise<{ ok: boolean; problem: string | null } | { error: string } | { changed: string }>;
}

export interface OutreachServiceOptions {
  /** The dashboard's settings as loaded at start: the data folder and the daily limit and pauses. */
  config: Config;
  /** Loads the settings again, so GMAIL_* lines added to .env since the start are seen. */
  reloadConfig: (options: ConfigOptions) => Config;
  applications: Pick<ApplicationStore, 'readAll'>;
  jdContacts: Pick<JdContactsStore, 'readAll'>;
  /** The addresses the owner added by hand (`data/email-added.jsonl`). */
  added: Pick<AddedEmailsStore, 'latest' | 'put' | 'remove'>;
  log: Logger;
}

const STATUSES: OutboxStatus[] = ['draft', 'skipped', 'sending', 'sent', 'failed', 'rejected', 'unknown', 'removed'];

/**
 * Why adding one address by hand was refused, in the order the checks are made (ALREADY_EMAILED and GMAIL_REFUSED among them).
 * A no-reply or support kind of address is not refused: one the owner types in is theirs to write to.
 */
const NOT_PLAIN = 'not one plain email address';
const OWN_ADDRESS = 'your own address';
const FOUND = 'already listed, found in a job description';
const HAS_EMAIL = 'it has an email written, or is removed: delete the address and add it again to change it';
/**
 * The same for one the page also writes to as found in a job description: deleted, it stays listed as found (removed, or
 * refused still), so it cannot be added again.
 */
const HAS_EMAIL_FOUND = 'it has an email written, or is removed, and a job description holds it too, so it can no longer be changed';
/** Why deleting one address was refused. */
const NOT_ADDED = 'not an address you added';
const KEPT = 'already emailed, or may have been, so it is kept';
/** Why forgetting one address's email was refused (ALREADY_EMAILED and GMAIL_REFUSED the others). */
const NOT_TEMPLATE_FOUND = 'not an email your template wrote for an address found in a job description';

/** The states of an email written and not sent: Forget this email takes back only these. */
const UNSENT: ReadonlySet<OutboxStatus> = new Set(['draft', 'failed', 'skipped']);

/**
 * Whether Forget this email may take back `entry`: an email the template wrote, not sent, for an address the page writes to as
 * found in a job description (`found`) and not added by hand (`added`), so one the template wrote in place of the AI. An email
 * for an address added by hand is never taken back this way: Delete and add again is its way.
 */
const forgettable = (entry: OutboxEntry, added: ReadonlyMap<string, unknown>, found: ReadonlySet<string>): boolean =>
  entry.provider === 'template' && UNSENT.has(entry.status) && !added.has(entry.address) && writtenAsFound(found, entry.address);

/** Every address a job description held, in lower case: an address added by hand that is one of them is listed already. */
function foundAddresses(contacts: readonly JdContactLine[]): Set<string> {
  const found = new Set<string>();
  for (const line of contacts) {
    if (line !== null && typeof line === 'object' && line.kind === 'email' && typeof line.value === 'string') found.add(line.value.trim().toLowerCase());
  }
  return found;
}

const plural = (count: number, one: string, many: string): string => `${count} ${count === 1 ? one : many}`;

/** A settings error in a few words: the problems a ConfigError names, or the error's first line. */
const problemsOf = (err: unknown): string => (err instanceof ConfigError ? err.problems.join('; ') : describeFailure(err));

/** The example template the repository ships, found from this file's own folder, not the folder the dashboard was started in. */
const EXAMPLE_TEMPLATE = new URL('../../profile/email-template.example.txt', import.meta.url);

/** The example template's text, or null when it cannot be read. */
async function exampleTemplate(): Promise<string | null> {
  try {
    return await readFile(EXAMPLE_TEMPLATE, 'utf8');
  } catch {
    return null;
  }
}

/** One written email as the page shows it; `canForget` from forgettable, which needs the addresses added and found. */
const view = (entry: OutboxEntry, canForget: boolean): DraftView => ({
  address: entry.address,
  status: entry.status,
  subject: entry.subject,
  body: entry.body,
  title: entry.title ?? null,
  company: entry.company ?? null,
  site: entry.site ?? null,
  applicationId: entry.applicationId ?? null,
  writtenAt: entry.writtenAt ?? null,
  sentAt: entry.sentAt ?? null,
  error: entry.error ?? null,
  fromTemplate: entry.provider === 'template',
  forgettable: canForget,
});

/**
 * What the emailing is made of, over the data folder: the outbox, the kept descriptions, the AI, Gmail, and the resume PDF. The
 * service and a posts run's own sending both build from it, so they write and send the same way.
 */
function outreachParts(options: OutreachServiceOptions) {
  const { config, log } = options;
  const dataDir = config.run.dataDir;
  const outbox = new OutboxStore(join(dataDir, 'email-outbox.jsonl'), log);
  const jdTexts = new JdTextStore(join(dataDir, 'jd-texts.jsonl'), log);
  const fresh = (): Config => options.reloadConfig({ requireAi: false, requireKeywords: false });
  let transport: { key: string; value: MailTransport } | undefined;

  /**
   * The settings as .env holds them now, or as they were at the start when .env cannot be read now (a line typed wrong), so the
   * Emails list, the checks of an address, and the template never fail on another setting.
   */
  const settingsNow = (): Config => {
    try {
      return fresh();
    } catch {
      return config;
    }
  };
  /** The owner's own address, as settingsNow has it. */
  const ownAddress = (): string | undefined => settingsNow().email.address;

  const recipients = async () => {
    const records = await options.applications.readAll();
    const excerpts = new Map<string, string>();
    for (const record of records) {
      const excerpt = record.job?.descriptionExcerpt;
      if (typeof excerpt === 'string' && excerpt.trim() !== '') excerpts.set(record.id, excerpt);
    }
    return recipientsFrom({
      contacts: await options.jdContacts.readAll(),
      texts: await jdTexts.readAll(),
      excerpts,
      outbox: await outbox.latest(),
      ownAddress: ownAddress(),
      added: await options.added.latest(),
    });
  };

  const deps: OutreachDeps = {
    outbox,
    recipients,
    // An error says what is missing, in a few words the closing message puts in brackets, and whose it is: the settings as a
    // whole (`settings`: they do not load even without the AI, so the found addresses wait for them to be put right), or the
    // AI's alone (`ai`: no provider, a provider's key or model missing, or nothing to write from), when the template stands in.
    writer: async () => {
      try {
        fresh();
      } catch (err) {
        return { error: problemsOf(err), cause: 'settings' };
      }
      let withAi: Config;
      try {
        withAi = options.reloadConfig({ requireAi: true, requireKeywords: false });
      } catch (err) {
        return { error: problemsOf(err), cause: 'ai' };
      }
      if (withAi.ai.providers.length === 0) return { error: 'AI_PROVIDERS is none: set an AI provider in .env', cause: 'ai' };
      const chain = new ProviderChain(withAi.ai.providers, new OpenAiCompatibleClient(), new ProviderStateStore(join(dataDir, 'ai-state.json')), chainOptionsFromConfig(withAi.ai, log, { store: new AiUsageStore(join(dataDir, AI_USAGE_FILE), log), command: 'dashboard' }));
      await chain.init();
      const resume = loadResumeText(withAi.resumePath, log);
      // The profile gives the owner's name, taken out of what the AI is given; it is the text itself when there is no resume.
      let profile: Profile | undefined;
      let profileProblem: unknown;
      try {
        profile = loadProfile(withAi.profilePath);
      } catch (err) {
        profileProblem = err;
      }
      const ownName = profile?.personal.fullName;
      let candidate: CandidateProfile;
      if (resume) candidate = resumeCandidate(emailCandidateText(resume.text, ownName));
      else if (profile) candidate = yamlCandidate(emailCandidateText(renderProfileForPrompt(profile), ownName));
      else {
        // A profile's own problem names the file; its message's first line ("Invalid profile:") would not.
        const reason = describeFailure(profileProblem instanceof ProfileError ? profileProblem.problems.join('; ') : profileProblem);
        return { error: `neither the resume text nor the profile could be read (${redactContacts(reason)})`, cause: 'ai' };
      }
      const earlier = [...(await outbox.latest()).values()].map((entry) => entry.body);
      return new EmailWriter(chain, candidate, earlier, log);
    },
    sender: () => {
      const now = fresh();
      const { address, appPassword } = now.email;
      if (!address || !appPassword) {
        return { error: 'Gmail is not set: add GMAIL_ADDRESS and GMAIL_APP_PASSWORD to .env (an app password, made with 2-Step Verification on; see the README)' };
      }
      let profile;
      try {
        profile = loadProfile(now.profilePath);
      } catch (err) {
        return { error: `the profile could not be read for the signature (${describeFailure(err)})` };
      }
      // One transporter per address and password: a password corrected in .env gets a new one, with no restart.
      const key = `${address}\u0000${appPassword}`;
      if (transport?.key !== key) transport = { key, value: gmailTransport(address, appPassword) };
      return { sender: { name: profile.personal.fullName, address, phone: profile.personal.phone }, transport: transport.value };
    },
    resume: () => findResumePdf(fresh().email.resumeDir),
    template: () => loadTemplate(settingsNow().email.templatePath),
    maxPerDay: config.email.maxPerDay,
    minDelayMs: config.email.minDelayMs,
    maxDelayMs: config.email.maxDelayMs,
    dataDir,
    log,
  };

  return { deps, outbox, recipients, fresh, settingsNow, ownAddress };
}

/** The emailing's parts as the dashboard has them (the writer, sender, resume, template, recipients, and limits). */
export function createOutreachDeps(options: OutreachServiceOptions): OutreachDeps {
  return outreachParts(options).deps;
}

/** Builds the dashboard's emailing over the data folder: the outbox, the kept descriptions, the AI, Gmail, and the resume PDF. */
export function createOutreachService(options: OutreachServiceOptions): OutreachService {
  const { config, log } = options;
  const { deps, outbox, recipients, fresh, settingsNow, ownAddress } = outreachParts(options);
  const outreach = new EmailOutreach(deps);

  /**
   * What deleting an added address does to its email (one not sent, nor that may have been). One only added by hand leaves
   * every list, so its entry, if any, is cleared whatever it is; so does one a job description holds that the page never writes
   * to as found (a no-reply or support kind: `found` is false for it). One the page writes to as found stays listed, and a
   * delete never leaves it in line for an email: with no entry, or a draft, failed, ticked-out, or removed one, it ends removed,
   * without the text written from the typed details, and Put back hands it to the AI as any found address; refused for good
   * stays as it is.
   */
  const forgetEmail = async (address: string, entry: OutboxEntry | undefined, found: boolean): Promise<void> => {
    if (!found) {
      if (entry !== undefined) await outbox.clear(address);
      return;
    }
    if (entry?.status === 'rejected') return;
    await outbox.put({ address, status: 'removed', subject: '', body: '' });
  };

  return {
    async view(): Promise<OutreachView> {
      const now = fresh();
      // The job's state is read before the emails: a job that ends while they are read then still reads as going, so the page
      // reads again, rather than saying it ended over emails read before its last ones were written.
      const status = outreach.status();
      const [entries, waiting, resume, added, contacts] = await Promise.all([
        outbox.latest(),
        recipients(),
        findResumePdf(now.email.resumeDir),
        options.added.latest(),
        options.jdContacts.readAll(),
      ]);
      const found = foundAddresses(contacts);
      const counts = { waiting: 0, waitingAdded: 0, added: added.size, ...Object.fromEntries(STATUSES.map((state) => [state, 0])) } as OutreachView['counts'];
      for (const entry of entries.values()) counts[entry.status] += 1;
      const unwritten = waiting.filter((recipient) => !entries.has(recipient.address));
      counts.waiting = unwritten.length;
      counts.waitingAdded = unwritten.filter((recipient) => recipient.source === 'added').length;
      const sentToday = sentOnDay(entries.values(), indiaDay(new Date().toISOString()));
      const template = loadTemplate(now.email.templatePath);
      return {
        setup: {
          gmail: Boolean(now.email.address && now.email.appPassword),
          address: now.email.address ?? null,
          resume: resume.ok ? { ok: true, filename: resume.filename, problem: null } : { ok: false, filename: null, problem: resume.problem },
          maxPerDay: config.email.maxPerDay,
          sentToday,
          template: { ok: template.ok, path: now.email.templatePath, problem: template.ok ? null : template.problem },
        },
        status,
        counts,
        drafts: [...entries.values()].filter((entry) => entry.status !== 'removed').map((entry) => view(entry, forgettable(entry, added, found))),
      };
    },
    async states(): Promise<Map<string, OutboxStatus | 'waiting' | 'needs_detail'>> {
      // Every list request asks this: only the addresses and the outbox are read, never a description or an application record,
      // and the template only when an address added by hand has no email yet.
      const [entries, contacts, added] = await Promise.all([outbox.latest(), options.jdContacts.readAll(), options.added.latest()]);
      const settings = settingsNow();
      const listed = recipientsFrom({ contacts, texts: new Map(), excerpts: new Map(), outbox: entries, ownAddress: settings.email.address, added });
      const states = new Map<string, OutboxStatus | 'waiting' | 'needs_detail'>();
      // A template that is missing or cannot be used leaves them waiting: the panel says what is wrong with it.
      let template: TemplateRead | undefined;
      for (const recipient of listed) {
        if (entries.has(recipient.address)) continue;
        if (recipient.source === 'added') {
          template ??= loadTemplate(settings.email.templatePath);
          // A detail missing, or one whose email filled in cannot be sent (an empty or too long subject or body): either way it
          // is added again with the detail, or the template changed.
          const values = { name: recipient.name, company: recipient.company, role: recipient.title };
          if (template.ok && !renderTemplate(template.template, values).ok) {
            states.set(recipient.address, 'needs_detail');
            continue;
          }
        }
        states.set(recipient.address, 'waiting');
      }
      for (const [address, entry] of entries) states.set(address, entry.status);
      return states;
    },
    add: (input) =>
      outreach.change(async () => {
        const [entries, added, contacts] = await Promise.all([outbox.latest(), options.added.latest(), options.jdContacts.readAll()]);
        const found = foundAddresses(contacts);
        const own = ownAddress()?.trim().toLowerCase();
        const details = {
          ...(input.name ? { name: input.name } : {}),
          ...(input.company ? { company: input.company } : {}),
          ...(input.role ? { role: input.role } : {}),
        };
        let addedCount = 0;
        let updated = 0;
        const refused: Array<{ address: string; why: string }> = [];
        for (const address of new Set(input.addresses.map((value) => value.trim().toLowerCase()))) {
          const status = entries.get(address)?.status;
          const before = added.has(address);
          let why: string | undefined;
          if (!isPlainAddress(address)) why = NOT_PLAIN;
          else if (address === own) why = OWN_ADDRESS;
          else if (status !== undefined && WENT_OUT.has(status)) why = ALREADY_EMAILED;
          // One added by hand that Gmail refused has its entry, so it is told to be deleted and added again, below.
          else if (status === 'rejected' && !before) why = GMAIL_REFUSED;
          // An address added before is the owner's own entry, whether or not a job description holds it too: its details are
          // replaced while it has no email written and is not removed. Only one never added by hand is refused as found. Delete
          // and add again is offered only where it works: a deleted address the page writes to as found stays listed as found.
          else if (before && status !== undefined) why = writtenAsFound(found, address) ? HAS_EMAIL_FOUND : HAS_EMAIL;
          // Found, and one the page writes to: a found no-reply or support kind of address is never written to on its own, so
          // the owner may add it by hand.
          else if (!before && writtenAsFound(found, address)) why = FOUND;
          if (why !== undefined) {
            refused.push({ address, why });
            continue;
          }
          await options.added.put({ address, ...details });
          if (before) updated += 1;
          else addedCount += 1;
        }
        log.info(`emails: ${plural(addedCount, 'address', 'addresses')} added by hand, ${updated} changed, ${refused.length} refused`);
        return { added: addedCount, updated, refused };
      }),
    deleteAdded: (addresses) =>
      outreach.change(async () => {
        const [entries, added, contacts] = await Promise.all([outbox.latest(), options.added.latest(), options.jdContacts.readAll()]);
        const found = foundAddresses(contacts);
        let deleted = 0;
        const refused: Array<{ address: string; why: string }> = [];
        const kept: string[] = [];
        for (const address of new Set(addresses.map((value) => value.trim().toLowerCase()))) {
          const entry = entries.get(address);
          if (!added.has(address)) refused.push({ address, why: NOT_ADDED });
          else if (entry !== undefined && WENT_OUT.has(entry.status)) refused.push({ address, why: KEPT });
          else {
            // The email goes first: an address deleted with its email left in the outbox would still go out with Send all.
            const asFound = writtenAsFound(found, address);
            await forgetEmail(address, entry, asFound);
            await options.added.remove(address);
            deleted += 1;
            if (asFound) kept.push(address);
          }
        }
        log.info(`emails: deleted ${plural(deleted, 'address', 'addresses')} added by hand (${kept.length} still listed, found in a job description), ${refused.length} refused`);
        return { deleted, refused, kept };
      }),
    // Under the same guard as every change to the addresses: the entry cleared, the address waits for the next Write emails,
    // which gives it to the AI. Only a template email for a found address, not sent, is ever cleared, so nothing emailed is.
    forget: (addresses) =>
      outreach.change(async () => {
        const [entries, added, contacts] = await Promise.all([outbox.latest(), options.added.latest(), options.jdContacts.readAll()]);
        const found = foundAddresses(contacts);
        let forgotten = 0;
        const refused: Array<{ address: string; why: string }> = [];
        for (const address of new Set(addresses.map((value) => value.trim().toLowerCase()))) {
          const entry = entries.get(address);
          if (entry !== undefined && forgettable(entry, added, found)) {
            await outbox.clear(address);
            forgotten += 1;
          } else {
            // Nothing reached an address Gmail refused for good, so it is told in Remove's words, not as one emailed.
            let why = NOT_TEMPLATE_FOUND;
            if (entry?.status === 'rejected') why = GMAIL_REFUSED;
            else if (entry !== undefined && WENT_OUT.has(entry.status)) why = ALREADY_EMAILED;
            refused.push({ address, why });
          }
        }
        log.info(`emails: forgot ${plural(forgotten, 'email', 'emails')} the template wrote for addresses found in job descriptions, ${refused.length} refused`);
        return { forgotten, refused };
      }),
    write: () => outreach.startWriting(),
    send: () => outreach.startSending(),
    stop: () => outreach.stop(),
    test: (address) => outreach.sendTest(address),
    setSend: (address, send) => outreach.setSend(address, send),
    setRemoved: (addresses, removed) => outreach.setRemoved(addresses, removed),
    recover: () => outreach.recover(),
    async template() {
      const path = settingsNow().email.templatePath;
      const file = readTemplateFile(path);
      return {
        path,
        exists: file.exists,
        text: file.text,
        example: await exampleTemplate(),
        ok: file.read.ok,
        problem: file.read.ok ? null : file.read.problem,
      };
    },
    // Not a change to the addresses, so not under their guard: Write emails reads the template once, when it is pressed. The
    // path is the setting's, never one a request names; the log says neither the path nor a word of the text.
    async saveTemplate(text, opened) {
      const path = settingsNow().email.templatePath;
      let read: TemplateRead;
      try {
        read = await saveTemplateFile(path, text, opened);
      } catch (err) {
        if (err instanceof TemplateChangedError) {
          log.info('emails: the template was not saved, since its file changed after the page opened it');
          return { changed: err.message };
        }
        const code = (err as NodeJS.ErrnoException).code;
        log.warn(`emails: the template could not be saved (${code ?? 'refused'})`);
        return { error: `the template could not be saved (${code ?? describeFailure(err)})` };
      }
      log.info(`emails: the template was saved, ${read.ok ? 'ready to use' : 'not ready to use yet'}`);
      return read.ok ? { ok: true, problem: null } : { ok: false, problem: read.problem };
    },
  };
}

const GMAIL_KEYS = ['GMAIL_ADDRESS', 'GMAIL_APP_PASSWORD'] as const;

/**
 * GMAIL_ADDRESS and GMAIL_APP_PASSWORD as .env holds them now. The values read at the dashboard's start stay in its
 * environment, and reading .env again never replaces them, so these two are read from the file each time instead.
 */
function gmailLinesNow(path = resolve(process.cwd(), '.env')): Record<string, string> {
  let parsed: Record<string, string>;
  try {
    parsed = parseDotenv(readFileSync(path));
  } catch {
    return {};
  }
  return Object.fromEntries(GMAIL_KEYS.filter((key) => parsed[key] !== undefined).map((key) => [key, parsed[key]]));
}

/**
 * The dashboard's own settings loader, for the service to read .env again: loadConfig with the given options, the Gmail lines
 * as the file holds them now (the file wins), so a Gmail address or app password added or corrected needs no restart.
 */
export const reloadDashboardConfig = (options: ConfigOptions): Config => loadConfig(options, { ...process.env, ...gmailLinesNow() });
