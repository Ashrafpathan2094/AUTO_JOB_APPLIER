import { existsSync, readFileSync } from 'node:fs';
import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { candidateFor } from '../ai/prompt';
import { ProviderStateStore } from '../ai/provider-state';
import type { CommandContext } from '../cli';
import { listConfiguredProviders, loadConfig, siteRunSettings, type Config, type ConfigOptions } from '../config/env';
import { loadProfile } from '../config/profile';
import { loadResumeText } from '../config/resume';
import { isRecord } from '../core/json-fields';
import { createLogger, type Logger } from '../core/logger';
import type { PortalId } from '../core/types';
import type { ProfileTerms } from '../dashboard/aggregate';
import { createDashboardServer, type DashboardDeps, type DashboardSettings } from '../dashboard/server';
import { checkLoginCommand, SyncRunner } from '../dashboard/sync-runner';
import { resumeHashOf } from '../matching/resume-state';
import { browserProfileDir, siteInfo, SITES } from '../portals/sites';
import { ADDED_EMAILS_FILE, AddedEmailsStore } from '../storage/added-emails-store';
import { AI_USAGE_FILE, AiUsageStore } from '../storage/ai-usage-store';
import { AnnotationStore } from '../storage/annotation-store';
import { ApplicationStore } from '../storage/application-store';
import { JOB_DESCRIPTIONS_DIR, JobDescriptionStore } from '../storage/job-description-store';
import { JOB_MATCH_FILE, JobMatchStore } from '../storage/job-match-store';
import { LINKEDIN_COMMENTS_FILE, LinkedInCommentsStore } from '../storage/linkedin-comments-store';
import { LINKEDIN_POSTS_FILE, LinkedInPostsStore } from '../storage/linkedin-posts-store';
import { POST_RUNS_FILE, PostRunsStore } from '../storage/post-runs-store';
import { StatusStore, statusFileName } from '../storage/naukri-status-store';
import { PerformanceStore } from '../storage/performance-store';
import { QaStore } from '../storage/qa-store';
import { JdContactsStore } from '../storage/jd-contacts-store';
import { createOutreachService, reloadDashboardConfig } from '../email/dashboard-outreach';
import { describeFailure } from '../core/failure-text';
import { createWhatsAppService } from '../whatsapp/dashboard-outreach';
import { lazyTransport } from '../whatsapp/lazy-transport';
import type { WhatsAppTransport } from '../whatsapp/transport';
import { RunStore } from '../storage/run-store';

/** The dashboard only reads the data folder, so it starts with no AI settings and no search keywords. */
export const DASHBOARD_CONFIG_OPTIONS: ConfigOptions = { requireAi: false, requireKeywords: false };

/** Loopback only: the dashboard has no login, so no other host may reach it. */
export const DASHBOARD_HOST = '127.0.0.1';

/** What the dashboard shows of the configuration: no key, no login. The providers come from the environment, by name and model only. */
export function dashboardSettings(config: Config, env: NodeJS.ProcessEnv = process.env): DashboardSettings {
  const { filters } = config.naukri;
  return {
    keywords: [...filters.keywords],
    locations: [...filters.locations],
    experienceYears: filters.experienceYears ?? null,
    jobAgeDays: filters.jobAgeDays ?? null,
    maxPages: filters.maxPages,
    excludeTitleKeywords: [...config.naukri.excludeTitleKeywords],
    requireTitleKeywords: [...config.naukri.requireTitleKeywords],
    maxApplicationsPerRun: config.run.maxApplicationsPerRun,
    maxApplicationsPerCompany: config.run.maxApplicationsPerCompany,
    dryRun: config.run.dryRun,
    headless: config.run.headless,
    syncAfterRun: config.run.syncAfterRun,
    resumeFile: loadResumeText(config.resumePath) ? config.resumePath : null,
    guessUnknownAnswers: config.run.guessUnknownAnswers,
    pauseOnUnknownQuestion: config.run.pauseOnUnknownQuestion,
    providers: listConfiguredProviders(env),
    sites: SITES.map((site) => {
      const settings = siteRunSettings(config, site.id);
      return {
        id: site.id,
        name: site.name,
        dryRun: settings.dryRun,
        maxApplicationsPerRun: settings.maxApplicationsPerRun,
        maxApplicationsPerDay: settings.maxApplicationsPerDay,
        keywords: [...settings.filters.keywords],
        locations: [...settings.filters.locations],
        profileExists: existsSync(browserProfileDir(config.run.dataDir, site.id)),
        // LinkedIn's search lines beyond its keywords and places, which siteRunSettings already gives as the place names; no job age is null.
        ...(site.id === 'linkedin'
          ? { linkedinSearch: { jobAgeDays: settings.filters.jobAgeDays ?? null, maxPages: settings.filters.maxPages } }
          : {}),
      };
    }),
    aiMatch: {
      on: config.ai.matchJobs,
      minScore: config.ai.matchMinScore,
      companySiteSites: [...config.ai.matchCompanySiteJobs],
      companySiteMaxPerRun: config.ai.matchCompanySiteMaxPerRun,
      keepDescriptions: config.ai.keepDescriptions,
    },
    posts: {
      searches: [...config.linkedin.posts.searches],
      date: config.linkedin.posts.date,
      minScore: config.linkedin.posts.minScore,
      sendEmails: config.linkedin.posts.sendEmails,
      comments: config.linkedin.posts.comments,
      commentMaxPerRun: config.linkedin.posts.commentMaxPerRun,
      commentMaxPerDay: config.linkedin.posts.commentMaxPerDay,
    },
  };
}

/**
 * What a sync started from the dashboard reports when a person has to act (a login has expired, or Indeed shows a check): it
 * never waits for a key press in a terminal. Naukri's wording is as it always was.
 */
export function loginNeededMessage(site: PortalId): string {
  const name = siteInfo(site).name;
  const what = site === 'naukri' ? 'needs a login' : 'needs a login, or is showing a check';
  return `${name} ${what}: run ${checkLoginCommand(site)} in a terminal, then sync again`;
}

/** The dashboard's answer to a prompt during a site's sync: fail with the message instead of waiting for Enter. */
export const refuseLoginPrompt =
  (site: PortalId) =>
  (): Promise<never> =>
    Promise.reject(new Error(loginNeededMessage(site)));

/** One runner per site that has a sync, each loading the sync code only when asked, so showing the pages loads no browser library. */
function syncRunners(config: Config, log: Logger): DashboardDeps['sync'] {
  const runners: DashboardDeps['sync'] = {};
  for (const site of SITES) {
    if (!site.syncs) continue;
    runners[site.id] = new SyncRunner(
      site.id,
      async () => {
        const { runSync, syncSummaryLines } = await import('./sync');
        const summary = await runSync(config, log, site.id, { waitForEnter: refuseLoginPrompt(site.id) });
        return { summary, lines: syncSummaryLines(summary, site.id) };
      },
      { log },
    );
  }
  return runners;
}

const MAX_PROFILE_SKILLS = 200;
const MAX_HEADLINE_CHARS = 200;

/** The first sentence of a text: up to the first line break, or the first full stop, question mark, or exclamation mark before a space. */
function firstSentence(text: string | undefined): string {
  return (text ?? '').trim().split(/\n|(?<=[.!?])\s+/, 1)[0].trim().slice(0, MAX_HEADLINE_CHARS);
}

/**
 * Reads, each time it is asked, the skills the owner lists, and their title and the first sentence of their summary, and nothing
 * else: from the filled resume text when it has them, otherwise from the profile. Neither readable gives nothing.
 */
function profileTermsReader(profilePath: string, resumePath: string, log: Logger): () => ProfileTerms {
  return () => {
    let skills: string[] = [];
    let headlines: string[] = [];
    try {
      const profile = loadProfile(profilePath);
      skills = profile.skills;
      headlines = [profile.experience.currentTitle ?? '', firstSentence(profile.summary)];
    } catch {
      log.debug('dashboard: the profile could not be read');
    }
    const resume = loadResumeText(resumePath);
    if (resume !== undefined) {
      if (resume.skills.length > 0) skills = resume.skills;
      const fromResume = [resume.currentTitle ?? '', firstSentence(resume.summary)];
      if (fromResume.some((text) => text.trim() !== '')) headlines = fromResume;
    }
    const cleaned = skills.map((skill) => skill.trim()).filter((skill) => skill !== '');
    return { skills: [...new Set(cleaned)].slice(0, MAX_PROFILE_SKILLS), headlines: headlines.filter((text) => text.trim() !== '') };
  };
}

/**
 * Works out, each time it is asked, the hash a run gives the resume text it reads: `resumeHashOf(candidateFor(profile,
 * resume).text)` over the profile and the filled resume text, as the apply command does, so a score a run made from the text as
 * it is now reads as current. The files are read afresh each time, since the owner may edit them while the dashboard runs. Null
 * when the profile cannot be read: then no score is marked as from an earlier resume.
 */
export function resumeHashReader(profilePath: string, resumePath: string, log: Logger): () => string | null {
  return () => {
    try {
      return resumeHashOf(candidateFor(loadProfile(profilePath), loadResumeText(resumePath)).text);
    } catch {
      log.debug('dashboard: the profile could not be read, so no score is marked as from an earlier resume');
      return null;
    }
  };
}

function readVersion(): string {
  try {
    const parsed: unknown = JSON.parse(readFileSync(new URL('../../package.json', import.meta.url), 'utf8'));
    return isRecord(parsed) && typeof parsed.version === 'string' ? parsed.version : 'unknown';
  } catch {
    return 'unknown';
  }
}

/** How long a Send that finds WhatsApp not linked waits for the code to be scanned in the window it opened (design 4.3). */
const WHATSAPP_LINK_WAIT_MS = 3 * 60 * 1000;

/**
 * The transport the WhatsApp messaging sends through: WhatsApp Web in the tool's own Chrome (src/portals/whatsapp/), visible, loaded
 * only when WhatsApp is first opened. The dashboard has a Ctrl+C handler of its own, so the browser keeps none.
 */
function whatsappTransport(config: Config, log: Logger): WhatsAppTransport {
  return lazyTransport(
    async () => {
      const { createWhatsAppTransport } = await import('../portals/whatsapp/transport');
      return createWhatsAppTransport({
        dataDir: config.run.dataDir,
        headless: false,
        stepDelayMinMs: config.whatsapp.stepDelayMinMs,
        stepDelayMaxMs: config.whatsapp.stepDelayMaxMs,
        linkWaitMs: WHATSAPP_LINK_WAIT_MS,
        handleSignals: false,
        log,
      });
    },
    describeFailure,
  );
}

// Builds the server's dependencies from the config. It opens no sockets. The file names are the ones the apply command and
// the sync write (see naukriSyncStores, which is not imported here: it would load the browser library).
export function buildDashboardDeps(config: Config, log: Logger, env: NodeJS.ProcessEnv = process.env): DashboardDeps {
  const dataDir = config.run.dataDir;
  const applications = new ApplicationStore(join(dataDir, 'applications.jsonl'), log);
  const jdContacts = new JdContactsStore(join(dataDir, 'jd-contacts.jsonl'), log);
  const addedEmails = new AddedEmailsStore(join(dataDir, ADDED_EMAILS_FILE), log);
  return {
    applications,
    qaStore: new QaStore(join(dataDir, 'qa-log.jsonl'), log),
    statuses: siteStatusReader(dataDir, log),
    performance: new PerformanceStore(join(dataDir, 'naukri-performance.jsonl'), log),
    runs: new RunStore(join(dataDir, 'runs.jsonl'), log),
    jdContacts,
    matches: new JobMatchStore(join(dataDir, JOB_MATCH_FILE), log),
    posts: new LinkedInPostsStore(join(dataDir, LINKEDIN_POSTS_FILE), log),
    comments: new LinkedInCommentsStore(join(dataDir, LINKEDIN_COMMENTS_FILE), log),
    postRuns: new PostRunsStore(join(dataDir, POST_RUNS_FILE), log),
    aiUsage: new AiUsageStore(join(dataDir, AI_USAGE_FILE), log),
    resumeHash: resumeHashReader(config.profilePath, config.resumePath, log),
    descriptions: new JobDescriptionStore(join(dataDir, JOB_DESCRIPTIONS_DIR), log),
    annotations: new AnnotationStore(join(dataDir, 'annotations.jsonl'), log),
    providerState: new ProviderStateStore(join(dataDir, 'ai-state.json')),
    publicDir: join(fileURLToPath(new URL('.', import.meta.url)), '..', 'dashboard', 'public'),
    dataDir,
    settings: dashboardSettings(config, env),
    profile: profileTermsReader(config.profilePath, config.resumePath, log),
    sync: syncRunners(config, log),
    // Writing and sending emails to the addresses on the Emails page: the AI is set up only when Write emails is pressed, and
    // Gmail's settings are read again each time, so lines added to .env since the start are seen.
    outreach: createOutreachService({ config, reloadConfig: reloadDashboardConfig, applications, jdContacts, added: addedEmails, log }),
    // WhatsApp messages to the numbers on the Phones page: the AI is set up only when Write messages is pressed, and the browser
    // library is loaded only when WhatsApp is first opened, so showing the pages loads none.
    whatsapp: createWhatsAppService({ config, reloadConfig: reloadDashboardConfig, applications, jdContacts, transport: whatsappTransport(config, log), log }),
    addedEmails,
    version: readVersion(),
    logger: log,
  };
}

/**
 * Listens on the loopback address and resolves with the port the system bound, which differs from `port` when that is 0.
 * A port that is already in use rejects with one line that says what to do.
 */
export function listenOnLoopback(server: Server, port: number): Promise<number> {
  return new Promise<number>((resolve, reject) => {
    const onError = (err: Error) => {
      const busy = (err as NodeJS.ErrnoException).code === 'EADDRINUSE';
      reject(busy ? new Error(`Port ${port} is already in use. Stop the other program or set DASHBOARD_PORT.`) : err);
    };
    server.once('error', onError);
    server.once('listening', () => {
      server.off('error', onError);
      resolve((server.address() as AddressInfo).port);
    });
    server.listen(port, DASHBOARD_HOST);
  });
}

/** The dashboard shows every site, so the site is of no use here. */
export async function run(_context: CommandContext): Promise<void> {
  const config = loadConfig(DASHBOARD_CONFIG_OPTIONS);
  const log = createLogger(config.run.logLevel);
  const deps = buildDashboardDeps(config, log);
  // An email that was being sent when the dashboard last stopped may have gone out: it reads as unknown, never sent again.
  await deps.outreach?.recover().catch((err) => log.warn(`emails: could not check the outbox (${String(err)})`));
  await deps.whatsapp?.recover().catch((err) => log.warn(`whatsapp: could not check the outbox (${String(err)})`));
  const server = createDashboardServer(deps);

  const port = await listenOnLoopback(server, config.dashboardPort);
  console.log(`Dashboard: http://${DASHBOARD_HOST}:${port}/  (Ctrl+C to stop)`);
  await new Promise<void>((resolve) => {
    process.once('SIGINT', () => server.close(() => resolve()));
  });
}

/** Every site's status file read as one list, in the order of the site list. A file that is not there reads as empty. */
function siteStatusReader(dataDir: string, log: Logger): Pick<StatusStore, 'readAll'> {
  const stores = SITES.map((site) => new StatusStore(join(dataDir, statusFileName(site.id)), log));
  return { readAll: async () => (await Promise.all(stores.map((store) => store.readAll()))).flat() };
}
