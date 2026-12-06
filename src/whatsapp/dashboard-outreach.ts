import { join } from 'node:path';
import { OpenAiCompatibleClient } from '../ai/openai-compatible-client';
import { resumeCandidate, yamlCandidate, type CandidateProfile } from '../ai/prompt';
import { chainOptionsFromConfig, ProviderChain } from '../ai/provider-chain';
import { ProviderStateStore } from '../ai/provider-state';
import { ConfigError, type Config, type ConfigOptions } from '../config/env';
import { loadProfile, ProfileError, renderProfileForPrompt, type Profile } from '../config/profile';
import { loadResumeText } from '../config/resume';
import { redactContacts } from '../core/contacts';
import { describeFailure } from '../core/failure-text';
import { phoneValue } from '../core/jd-contacts';
import type { Logger } from '../core/logger';
import type { ContactSite } from '../core/types';
import { emailCandidateText } from '../email/dashboard-outreach';
import { findResumePdf } from '../email/resume-pdf';
import { indiaDay } from '../portals/sites';
import { AI_USAGE_FILE, AiUsageStore } from '../storage/ai-usage-store';
import type { ApplicationStore } from '../storage/application-store';
import type { JdContactsStore } from '../storage/jd-contacts-store';
import { JdTextStore } from '../storage/jd-text-store';
import { WHATSAPP_OUTBOX_FILE, WhatsAppOutboxStore, type ResumeResult, type WhatsAppEntry, type WhatsAppStatus } from '../storage/whatsapp-outbox-store';
import { WhatsAppWriter } from './message-writer';
import { countryUnsureNumbers, isMessageable, recipientsFrom } from './recipients';
import { sentOnDay, WhatsAppOutreach, type OutreachStatus, type WhatsAppOutreachDeps } from './outreach';
import type { WhatsAppTransport } from './transport';

/** Why a number gets no message (see WhatsAppService.noMessages). */
export type NoMessageReason = 'own' | 'no_country_code' | 'country_unsure';

/** One written message as the Phones page shows it. The number is shown whole: this is the owner's own dashboard. */
export interface WhatsAppDraftView {
  number: string;
  status: WhatsAppStatus;
  text: string;
  title: string | null;
  company: string | null;
  site: ContactSite | null;
  applicationId: string | null;
  writtenAt: string | null;
  sentAt: string | null;
  error: string | null;
  /** On a sent message, whether the resume went with it; null on any other. */
  resume: ResumeResult | null;
  /** Why the resume did not go, on a sent message whose resume failed. */
  resumeError: string | null;
}

/** What the Phones page's panel shows: the setup, the job going, the counts, and the written messages. */
export interface WhatsAppView {
  setup: {
    /** Whether WhatsApp was linked when it was last opened in this process; null before it was opened. */
    linked: boolean | null;
    resume: { ok: boolean; filename: string | null; problem: string | null };
    attachResume: boolean;
    maxPerDay: number;
    /** WHATSAPP_SEND_FROM_RUNS as loaded at the dashboard's start: whether an apply run or a posts run messages the numbers it found when it ends. */
    sendFromRuns: boolean;
    sentToday: number;
  };
  status: Omit<OutreachStatus, 'message' | 'error'> & { message: string | null; error: string | null };
  /** Numbers with no message written yet (`waiting`), and the others by state (`removed` counts the numbers the owner took off). */
  counts: { waiting: number } & Record<WhatsAppStatus, number>;
  /** The written messages; a removed number is left out, written or not. */
  drafts: WhatsAppDraftView[];
}

/** The Phones page's messaging, as the dashboard's routes call it. */
export interface WhatsAppService {
  view(): Promise<WhatsAppView>;
  /** Starts Write messages; an error says why it cannot start (a job going, or a number being changed). */
  write(): Promise<{ started: true } | { error: string }>;
  send(): Promise<{ started: true } | { error: string }>;
  stop(): void;
  /** Sends one written message (the number's, or the first unsent) and the resume to the owner's own number. */
  test(number?: string): Promise<{ sentTo: string } | { error: string }>;
  setSend(number: string, send: boolean): Promise<{ ok: true } | { error: string }>;
  setRemoved(numbers: readonly string[], removed: boolean): Promise<{ changed: number; refused: Array<{ number: string; why: string }> } | { error: string }>;
  /**
   * Every number the page can message, with its state: its outbox state, or `waiting` for one with no message written yet. A number
   * that gets none (one kept with no country code, or the owner's own) is not in it.
   */
  states(): Promise<Map<string, WhatsAppStatus | 'waiting'>>;
  /**
   * Why each number that gets no message gets none: `own` (the owner's own number), `no_country_code`, or `country_unsure` (written
   * like a North American number, see isCountryUnsure). A number that may get one is not in it.
   */
  noMessages(): Promise<Map<string, NoMessageReason>>;
  /** Marks a send left going when the dashboard last stopped as unknown; run once at start. */
  recover(): Promise<number>;
}

export interface WhatsAppServiceOptions {
  /** The settings as loaded at the dashboard's start: a WHATSAPP_* line changed since needs a restart. */
  config: Config;
  /** Loads the settings again with the AI's, when Write messages is pressed. */
  reloadConfig: (options: ConfigOptions) => Config;
  applications: Pick<ApplicationStore, 'readAll'>;
  jdContacts: Pick<JdContactsStore, 'readAll'>;
  /** What sends: the real transport (a lazy one in the dashboard), or a made-up one in checks. */
  transport: WhatsAppTransport;
  /** What the AI usage log says the calls are for: the command and the run (a run's own sending), `dashboard` by default. */
  usage?: { command: string; runId?: () => string | undefined };
  /** Who holds the outbox lock (a run's id) and how long to wait for it; the dashboard's own defaults otherwise. */
  lockOwner?: string;
  lockWaitMs?: number;
  log: Logger;
}

const STATUSES: WhatsAppStatus[] = ['draft', 'skipped', 'sending', 'sent', 'failed', 'not_on_whatsapp', 'unknown', 'removed'];

/** A settings error in a few words: the problems a ConfigError names, or the error's first line. */
const problemsOf = (err: unknown): string => (err instanceof ConfigError ? err.problems.join('; ') : describeFailure(err));

const draftView = (entry: WhatsAppEntry): WhatsAppDraftView => ({
  number: entry.number,
  status: entry.status,
  text: entry.text,
  title: entry.title ?? null,
  company: entry.company ?? null,
  site: entry.site ?? null,
  applicationId: entry.applicationId ?? null,
  writtenAt: entry.writtenAt ?? null,
  sentAt: entry.sentAt ?? null,
  error: entry.error ?? null,
  resume: entry.resume ?? null,
  resumeError: entry.resumeError ?? null,
});

/** The owner's own number from the profile's phone, as the phone rule gives it; undefined when it cannot be read or is no number. */
function profileNumber(profilePath: string): string | undefined {
  try {
    return phoneValue(loadProfile(profilePath).personal.phone);
  } catch {
    return undefined;
  }
}

/** The first word of the owner's name, which the message greets with; undefined when there is none. */
const firstNameOf = (fullName: string | undefined): string | undefined => fullName?.trim().split(/\s+/)[0] || undefined;

/**
 * Builds the dashboard's WhatsApp messaging over the data folder: the outbox, the kept descriptions, the AI, the resume PDF, and
 * the transport it is given. The owner's own numbers (the profile's phone and WHATSAPP_TEST_NUMBER) are never messaged.
 */
function whatsappParts(options: WhatsAppServiceOptions) {
  const { config, log } = options;
  const dataDir = config.run.dataDir;
  const outbox = new WhatsAppOutboxStore(join(dataDir, WHATSAPP_OUTBOX_FILE), log);
  const jdTexts = new JdTextStore(join(dataDir, 'jd-texts.jsonl'), log);

  /** The owner's own numbers, each as the phone rule gives it: never a recipient. */
  const ownNumbers = (): Set<string> => {
    const own = new Set<string>();
    const fromProfile = profileNumber(config.profilePath);
    if (fromProfile !== undefined) own.add(fromProfile);
    if (config.whatsapp.testNumber !== undefined) own.add(config.whatsapp.testNumber);
    return own;
  };

  /** The number Send me this one goes to: WHATSAPP_TEST_NUMBER, else the profile's phone, when it has a country code. */
  const testNumber = (): string | undefined => {
    const number = config.whatsapp.testNumber ?? profileNumber(config.profilePath);
    return number !== undefined && isMessageable(number) ? number : undefined;
  };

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
      own: ownNumbers(),
    });
  };

  const deps: WhatsAppOutreachDeps = {
    outbox,
    recipients,
    // An error says what is missing, in a few words the closing message puts in brackets. Nothing else writes a message: no template.
    writer: async () => {
      let withAi: Config;
      try {
        withAi = options.reloadConfig({ requireAi: true, requireKeywords: false });
      } catch (err) {
        return { error: problemsOf(err) };
      }
      if (withAi.ai.providers.length === 0) return { error: 'AI_PROVIDERS is none: set an AI provider in .env' };
      const chain = new ProviderChain(
        withAi.ai.providers,
        new OpenAiCompatibleClient(),
        new ProviderStateStore(join(dataDir, 'ai-state.json')),
        chainOptionsFromConfig(withAi.ai, log, { store: new AiUsageStore(join(dataDir, AI_USAGE_FILE), log), ...(options.usage ?? { command: 'dashboard' }) }),
      );
      await chain.init();
      const resume = loadResumeText(withAi.resumePath, log);
      let profile: Profile | undefined;
      let profileProblem: unknown;
      try {
        profile = loadProfile(withAi.profilePath);
      } catch (err) {
        profileProblem = err;
      }
      // The profile gives the owner's name, taken out of what the AI is given, and its first word, which the message greets with.
      const ownName = profile?.personal.fullName;
      let candidate: CandidateProfile;
      if (resume) candidate = resumeCandidate(emailCandidateText(resume.text, ownName));
      else if (profile) candidate = yamlCandidate(emailCandidateText(renderProfileForPrompt(profile), ownName));
      else {
        const reason = describeFailure(profileProblem instanceof ProfileError ? profileProblem.problems.join('; ') : profileProblem);
        return { error: `neither the resume text nor the profile could be read (${redactContacts(reason)})` };
      }
      const earlier = [...(await outbox.latest()).values()].map((entry) => entry.text);
      const firstName = firstNameOf(ownName);
      return new WhatsAppWriter(chain, candidate, { ...(firstName === undefined ? {} : { firstName }), attachResume: config.whatsapp.attachResume }, earlier, log);
    },
    transport: options.transport,
    resume: () => findResumePdf(config.email.resumeDir),
    attachResume: config.whatsapp.attachResume,
    testNumber,
    own: ownNumbers,
    unsure: async () => countryUnsureNumbers(await options.jdContacts.readAll()),
    maxPerDay: config.whatsapp.maxPerDay,
    minDelayMs: config.whatsapp.minDelayMs,
    maxDelayMs: config.whatsapp.maxDelayMs,
    dataDir,
    ...(options.lockOwner === undefined ? {} : { lockOwner: options.lockOwner }),
    ...(options.lockWaitMs === undefined ? {} : { lockWaitMs: options.lockWaitMs }),
    log,
  };

  return { deps, outbox, recipients, ownNumbers };
}

/** The messaging's parts as the dashboard has them (the writer, sender, resume, recipients, and limits); a run's own sending builds from it too. */
export function createWhatsAppDeps(options: WhatsAppServiceOptions): WhatsAppOutreachDeps {
  return whatsappParts(options).deps;
}

/** Builds the dashboard's WhatsApp messaging over the data folder: the outbox, the kept descriptions, the AI, the resume PDF, and the transport. */
export function createWhatsAppService(options: WhatsAppServiceOptions): WhatsAppService {
  const { config } = options;
  const { deps, outbox, recipients, ownNumbers } = whatsappParts(options);
  const outreach = new WhatsAppOutreach(deps);

  return {
    async view(): Promise<WhatsAppView> {
      // The job's state is read before the messages: a job that ends while they are read then still reads as going, so the page
      // reads again, rather than saying it ended over messages read before its last ones were written.
      const status = outreach.status();
      const [entries, waiting, resume] = await Promise.all([outbox.latest(), recipients(), findResumePdf(config.email.resumeDir)]);
      const counts = { waiting: 0, ...Object.fromEntries(STATUSES.map((state) => [state, 0])) } as WhatsAppView['counts'];
      for (const entry of entries.values()) counts[entry.status] += 1;
      counts.waiting = waiting.filter((recipient) => !entries.has(recipient.number)).length;
      return {
        setup: {
          linked: outreach.linked(),
          resume: resume.ok ? { ok: true, filename: resume.filename, problem: null } : { ok: false, filename: null, problem: resume.problem },
          attachResume: config.whatsapp.attachResume,
          maxPerDay: config.whatsapp.maxPerDay,
          sendFromRuns: config.whatsapp.sendFromRuns,
          sentToday: sentOnDay(entries.values(), indiaDay(new Date().toISOString())),
        },
        status: { ...status, message: status.message ?? null, error: status.error ?? null },
        counts,
        drafts: [...entries.values()].filter((entry) => entry.status !== 'removed').map(draftView),
      };
    },
    async states(): Promise<Map<string, WhatsAppStatus | 'waiting'>> {
      // Every list request asks this: only the numbers and the outbox are read, never a description or an application record.
      const [entries, contacts] = await Promise.all([outbox.latest(), options.jdContacts.readAll()]);
      const listed = recipientsFrom({ contacts, texts: new Map(), excerpts: new Map(), outbox: entries, own: ownNumbers() });
      const states = new Map<string, WhatsAppStatus | 'waiting'>();
      for (const recipient of listed) if (!entries.has(recipient.number)) states.set(recipient.number, 'waiting');
      for (const [number, entry] of entries) states.set(number, entry.status);
      return states;
    },
    async noMessages(): Promise<Map<string, NoMessageReason>> {
      const contacts = await options.jdContacts.readAll();
      const own = ownNumbers();
      const unsure = countryUnsureNumbers(contacts);
      const reasons = new Map<string, NoMessageReason>();
      for (const line of contacts) {
        if (line === null || typeof line !== 'object' || line.kind !== 'phone' || typeof line.value !== 'string') continue;
        const number = line.value.trim();
        if (own.has(number)) reasons.set(number, 'own');
        else if (!isMessageable(number)) reasons.set(number, 'no_country_code');
        else if (unsure.has(number)) reasons.set(number, 'country_unsure');
      }
      return reasons;
    },
    write: () => outreach.startWriting(),
    send: () => outreach.startSending(),
    stop: () => outreach.stop(),
    test: (number) => outreach.sendTest(number),
    setSend: (number, send) => outreach.setSend(number, send),
    setRemoved: (numbers, removed) => outreach.setRemoved(numbers, removed),
    recover: () => outreach.recover(),
  };
}
