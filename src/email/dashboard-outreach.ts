import { join } from 'node:path';
import { OpenAiCompatibleClient } from '../ai/openai-compatible-client';
import { resumeCandidate, yamlCandidate } from '../ai/prompt';
import { chainOptionsFromConfig, ProviderChain } from '../ai/provider-chain';
import { ProviderStateStore } from '../ai/provider-state';
import { ConfigError, loadConfig, type Config, type ConfigOptions } from '../config/env';
import { loadProfile, renderProfileForPrompt } from '../config/profile';
import { loadResumeText } from '../config/resume';
import { describeFailure } from '../core/failure-text';
import type { Logger } from '../core/logger';
import type { PortalId } from '../core/types';
import { indiaDay } from '../portals/sites';
import type { ApplicationStore } from '../storage/application-store';
import { OutboxStore, type OutboxEntry, type OutboxStatus } from '../storage/email-outbox-store';
import type { JdContactsStore } from '../storage/jd-contacts-store';
import { JdTextStore } from '../storage/jd-text-store';
import { gmailTransport } from './compose';
import { EmailWriter } from './email-writer';
import { EmailOutreach, type MailTransport, type OutreachStatus } from './outreach';
import { recipientsFrom } from './recipients';
import { findResumePdf } from './resume-pdf';

/** One written email as the Emails page shows it. */
export interface DraftView {
  address: string;
  status: OutboxStatus;
  subject: string;
  body: string;
  title: string | null;
  company: string | null;
  site: PortalId | null;
  applicationId: string | null;
  writtenAt: string | null;
  sentAt: string | null;
  error: string | null;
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
  };
  status: OutreachStatus;
  /** Addresses with no email written yet, and the written ones by state. */
  counts: { waiting: number } & Record<OutboxStatus, number>;
  drafts: DraftView[];
}

/** The Emails page's emailing, as the dashboard's routes call it. */
export interface OutreachService {
  view(): Promise<OutreachView>;
  write(): boolean;
  send(): Promise<{ started: true } | { error: string }>;
  stop(): void;
  test(address?: string): Promise<{ sentTo: string } | { error: string }>;
  setSend(address: string, send: boolean): Promise<{ ok: true } | { error: string }>;
  /** Marks a send left going when the dashboard last stopped as unknown; run once at start. */
  recover(): Promise<number>;
}

export interface OutreachServiceOptions {
  /** The dashboard's settings as loaded at start: the data folder and the daily limit and pauses. */
  config: Config;
  /** Loads the settings again, so GMAIL_* lines added to .env since the start are seen. */
  reloadConfig: (options: ConfigOptions) => Config;
  applications: Pick<ApplicationStore, 'readAll'>;
  jdContacts: Pick<JdContactsStore, 'readAll'>;
  log: Logger;
}

const STATUSES: OutboxStatus[] = ['draft', 'skipped', 'sending', 'sent', 'failed', 'unknown'];

const view = (entry: OutboxEntry): DraftView => ({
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
});

/** Builds the dashboard's emailing over the data folder: the outbox, the kept descriptions, the AI, Gmail, and the resume PDF. */
export function createOutreachService(options: OutreachServiceOptions): OutreachService {
  const { config, log } = options;
  const dataDir = config.run.dataDir;
  const outbox = new OutboxStore(join(dataDir, 'email-outbox.jsonl'), log);
  const jdTexts = new JdTextStore(join(dataDir, 'jd-texts.jsonl'), log);
  const fresh = (): Config => options.reloadConfig({ requireAi: false, requireKeywords: false });
  let transport: { key: string; value: MailTransport } | undefined;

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
      ownAddress: fresh().email.address,
    });
  };

  const outreach = new EmailOutreach({
    outbox,
    recipients,
    writer: async () => {
      let withAi: Config;
      try {
        withAi = options.reloadConfig({ requireAi: true, requireKeywords: false });
      } catch (err) {
        const problems = err instanceof ConfigError ? err.problems.join('; ') : describeFailure(err);
        return { error: `the AI is not set up, so no email can be written (${problems})` };
      }
      if (withAi.ai.providers.length === 0) return { error: 'AI_PROVIDERS is none, so no email can be written: set an AI provider in .env' };
      const chain = new ProviderChain(withAi.ai.providers, new OpenAiCompatibleClient(), new ProviderStateStore(join(dataDir, 'ai-state.json')), chainOptionsFromConfig(withAi.ai, log));
      await chain.init();
      const resume = loadResumeText(withAi.resumePath, log);
      let candidate;
      try {
        candidate = resume ? resumeCandidate(resume.text) : yamlCandidate(renderProfileForPrompt(loadProfile(withAi.profilePath)));
      } catch (err) {
        return { error: `neither the resume text nor the profile could be read (${describeFailure(err)})` };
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
      // One transporter per address and password: a corrected password, read after a restart, gets a new one.
      const key = `${address}\u0000${appPassword}`;
      if (transport?.key !== key) transport = { key, value: gmailTransport(address, appPassword) };
      return { sender: { name: profile.personal.fullName, address, phone: profile.personal.phone }, transport: transport.value };
    },
    resume: () => findResumePdf(fresh().email.resumeDir),
    maxPerDay: config.email.maxPerDay,
    minDelayMs: config.email.minDelayMs,
    maxDelayMs: config.email.maxDelayMs,
    log,
  });

  return {
    async view(): Promise<OutreachView> {
      const now = fresh();
      const [entries, waiting, resume] = await Promise.all([outbox.latest(), recipients(), findResumePdf(now.email.resumeDir)]);
      const counts = { waiting: 0, ...Object.fromEntries(STATUSES.map((status) => [status, 0])) } as OutreachView['counts'];
      for (const entry of entries.values()) counts[entry.status] += 1;
      counts.waiting = waiting.filter((recipient) => !entries.has(recipient.address)).length;
      const today = indiaDay(new Date().toISOString());
      const sentToday = [...entries.values()].filter((entry) => (entry.status === 'sent' || entry.status === 'unknown') && indiaDay(entry.sentAt ?? entry.at ?? '') === today).length;
      return {
        setup: {
          gmail: Boolean(now.email.address && now.email.appPassword),
          address: now.email.address ?? null,
          resume: resume.ok ? { ok: true, filename: resume.filename, problem: null } : { ok: false, filename: null, problem: resume.problem },
          maxPerDay: config.email.maxPerDay,
          sentToday,
        },
        status: outreach.status(),
        counts,
        drafts: [...entries.values()].map(view),
      };
    },
    write: () => outreach.startWriting(),
    send: () => outreach.startSending(),
    stop: () => outreach.stop(),
    test: (address) => outreach.sendTest(address),
    setSend: (address, send) => outreach.setSend(address, send),
    recover: () => outreach.recover(),
  };
}

/** The dashboard's own settings loader, for the service to read .env again (loadConfig with the given options). */
export const reloadDashboardConfig = (options: ConfigOptions): Config => loadConfig(options);
