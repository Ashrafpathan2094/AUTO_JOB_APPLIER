import { join } from 'node:path';
import { OpenAiCompatibleClient } from '../ai/openai-compatible-client';
import { candidateFor } from '../ai/prompt';
import { ProviderChain, chainOptionsFromConfig } from '../ai/provider-chain';
import { ProviderStateStore } from '../ai/provider-state';
import type { CommandContext } from '../cli';
import { loadConfig } from '../config/env';
import { loadProfile } from '../config/profile';
import { loadResumeText } from '../config/resume';
import { redactContacts } from '../core/contacts';
import { createLogger, type Logger } from '../core/logger';
import { stripTerminalControls } from '../core/terminal-text';
import { createOutreachDeps, reloadDashboardConfig } from '../email/dashboard-outreach';
import { EmailOutreach, type OutreachDeps } from '../email/outreach';
import { PostScanner } from '../matching/post-scanner';
import { recordResume, resumeHashOf } from '../matching/resume-state';
import { LINKEDIN_PROFILE_DIR } from '../portals/linkedin/selectors';
import { isCheckPage, launchLinkedIn, probeSession } from '../portals/linkedin/session';
import { commentOnPost } from '../portals/linkedin/comment';
import { readPosts } from '../portals/linkedin/posts';
import { stepPace } from '../runner/delays';
import { isFresh, linkedinPostsStatePath, otherLinkedInRunGoing, readHeartbeat, startHeartbeat } from '../runner/heartbeat';
import { makeRunId } from '../runner/run';
import { OFF_SITE_STOP, plainFailure, recordRunNotStarted, runPosts } from '../runner/post-run';
import { ADDED_EMAILS_FILE, AddedEmailsStore } from '../storage/added-emails-store';
import { AI_USAGE_FILE, AiUsageStore } from '../storage/ai-usage-store';
import { ApplicationStore } from '../storage/application-store';
import { OutboxStore } from '../storage/email-outbox-store';
import { JdContactsStore } from '../storage/jd-contacts-store';
import { JdTextStore } from '../storage/jd-text-store';
import { LINKEDIN_COMMENTS_FILE, LinkedInCommentsStore } from '../storage/linkedin-comments-store';
import { LINKEDIN_POSTS_FILE, LinkedInPostsStore } from '../storage/linkedin-posts-store';
import { POST_RUNS_FILE, PostRunsStore } from '../storage/post-runs-store';
import { sendRunMessages, whatsappClosingLine } from '../whatsapp/run-send';
import { warnIfHeadless } from './headless-warning';

/** How long the run waits for the dashboard to give back the outbox before its emails stay on the Emails page. */
const LOCK_WAIT_MS = 60_000;

const NO_SEARCHES = 'LINKEDIN_POST_SEARCHES: list at least one search line, separated by semicolons, to run npm run posts (see .env.example)';

/**
 * Writes and sends the emails for the addresses a run queued, over the same parts the Emails page uses, and answers how many went
 * out. Only those addresses are written and sent, once, under the lock on the outbox the Emails page shares, and the daily limit
 * and the pauses are the Emails page's. A missing Gmail setting or resume PDF, a lock held too long, or an email that cannot be
 * written is one plain warning, and the addresses stay on the Emails page. A stop (Ctrl+C) ends the job after the email in hand,
 * and what went out is counted. The log counts: no address is in it.
 */
export async function sendQueuedEmails(input: { deps: OutreachDeps; queued: ReadonlyArray<{ address: string }>; runId: string; log: Logger; pollMs?: number; shouldStop?: () => boolean }): Promise<number> {
  const { log } = input;
  const only = new Set(input.queued.map((entry) => entry.address.toLowerCase()));
  const stay = 'the addresses are on the Emails page';
  const deps: OutreachDeps = {
    ...input.deps,
    recipients: async () => (await input.deps.recipients()).filter((recipient) => only.has(recipient.address)),
    lockOwner: input.runId,
    lockWaitMs: LOCK_WAIT_MS,
  };
  // Checked first, so a missing Gmail setting or resume PDF costs no email written by the AI.
  const from = deps.sender();
  if ('error' in from) {
    log.warn(`the run's emails were not sent: ${redactContacts(from.error)}; ${stay}`);
    return 0;
  }
  const resume = await deps.resume();
  if (!resume.ok) {
    log.warn(`the run's emails were not sent: ${redactContacts(resume.problem)}; ${stay}`);
    return 0;
  }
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
  const outreach = new EmailOutreach({ ...deps, log: recording });
  const waitIdle = async (): Promise<ReturnType<EmailOutreach['status']>> => {
    let last: string | undefined;
    for (;;) {
      const status = outreach.status();
      if (status.message !== undefined && status.message !== last) {
        last = status.message;
        const message = redactContacts(status.message);
        if (!logged.some((line) => line.includes(message))) log.info(`emails: ${message}`);
      }
      if (status.state === 'idle') return status;
      if (input.shouldStop?.() === true) outreach.stop();
      await new Promise((resolve) => setTimeout(resolve, input.pollMs ?? 250));
    }
  };
  const writing = await outreach.startWriting({ only });
  if ('error' in writing) {
    log.warn(`the run's emails were not written: ${redactContacts(writing.error)}; ${stay}`);
    return 0;
  }
  await waitIdle();
  if (input.shouldStop?.() === true) {
    log.info(`the run was stopped before its emails were sent; ${stay}`);
    return 0;
  }
  const sending = await outreach.startSending({ only });
  if ('error' in sending) {
    // The writing step's own message is logged above; the dashboard's "press Write emails" is not for the run's owner.
    const why = sending.error.startsWith('no emails to send') ? "none of the run's addresses has an email written" : redactContacts(sending.error);
    log.warn(`the run's emails were not sent: ${why}; ${stay}`);
    return 0;
  }
  return (await waitIdle()).done;
}

/**
 * `npm run posts`: reads the newest LinkedIn posts for each search line of LINKEDIN_POST_SEARCHES over the saved LinkedIn login,
 * scores each job post's openings against the resume, keeps every post for the Posts page, and hands the addresses of the
 * openings that fit to the Emails page. Exit 1 when the login or a check stopped the run, or it could not start.
 */
export async function run(_context: CommandContext): Promise<number> {
  // The AI providers are loaded as test-match loads them: AI_PROVIDERS=none still passes, with no providers and posts left unscored.
  const config = loadConfig({ requireKeywords: false });
  const log = createLogger(config.run.logLevel);
  const settings = config.linkedin.posts;
  if (settings.searches.length === 0) {
    console.log(NO_SEARCHES);
    return 1;
  }
  const dataDir = config.run.dataDir;
  // One run at a time, since the saved browser profile cannot be shared: a fresh run-in-progress file means one is going.
  const statePath = linkedinPostsStatePath(dataDir);
  const going = await readHeartbeat(statePath);
  if (going && isFresh(going, new Date())) {
    const seconds = Math.max(0, Math.round((Date.now() - Date.parse(going.at)) / 1000));
    console.log(
      `A LinkedIn posts run is already going (run ${stripTerminalControls(going.runId)}, last seen ${seconds} s ago). ` +
        'Wait for it to end, or stop it, before starting another.',
    );
    return 1;
  }
  // LinkedIn's apply run drives the same saved browser profile, so the two never run at once.
  const applyGoing = await otherLinkedInRunGoing(dataDir, 'posts');
  if (applyGoing) {
    console.log(applyGoing);
    return 1;
  }
  warnIfHeadless(config.run.headless, log);
  const profile = loadProfile(config.profilePath);
  const resume = loadResumeText(config.resumePath, log);
  const candidate = candidateFor(profile, resume);
  const resumeHash = resumeHashOf(candidate.text);
  await recordResume(dataDir, resumeHash, new Date(), log);

  let interrupted = false;
  let scan: PostScanner['scan'] | undefined;
  if (config.ai.providers.length > 0) {
    const chain = new ProviderChain(
      config.ai.providers,
      new OpenAiCompatibleClient(),
      new ProviderStateStore(join(dataDir, 'ai-state.json')),
      chainOptionsFromConfig(config.ai, log, { store: new AiUsageStore(join(dataDir, AI_USAGE_FILE), log), command: 'posts', runId: () => runId }),
    );
    await chain.init();
    const scanner = new PostScanner(chain, candidate, { log, shouldStop: () => interrupted });
    scan = (request) => scanner.scan(request);
    log.info(
      resume
        ? `the AI reads your resume text from ${config.resumePath}`
        : `the AI reads ${config.profilePath}; fill ${config.resumePath} from profile/resume.template.txt to give it your whole resume`,
    );
  } else {
    log.info('posts are not scored: AI_PROVIDERS lists no provider');
  }

  const { context, page } = await launchLinkedIn({ userDataDir: LINKEDIN_PROFILE_DIR(dataDir), headless: config.run.headless });
  const runId = makeRunId(new Date());
  const heartbeat = startHeartbeat({ path: statePath, runId, now: () => new Date(), log });
  process.once('SIGINT', () => {
    interrupted = true;
    log.warn('interrupt received, finishing the current post before stopping');
  });
  let exitCode = 1;
  let finished: Awaited<ReturnType<typeof runPosts>> | undefined;
  try {
    // The login is only looked at, never asked for: a missing login or a check ends the run with one line, so the account is not
    // used straight after LinkedIn asked whether it is a person. Nothing is typed or retried.
    let signedIn: boolean;
    try {
      signedIn = await probeSession(page, { log });
    } catch (err) {
      // A page that would not open (a timeout, a network drop) is one plain line.
      console.log(`LinkedIn could not be opened: ${plainFailure(err)}`);
      return 1;
    }
    if (!signedIn) {
      const check = await isCheckPage(page);
      console.log(
        check
          ? 'LinkedIn showed a check: pass it with npm run check-login:linkedin, then run this again.'
          : 'You are not logged in to LinkedIn: log in with npm run check-login:linkedin, then run this again.',
      );
      await recordRunNotStarted({
        runs: new PostRunsStore(join(dataDir, POST_RUNS_FILE), log),
        runId,
        settings: { ...settings, dryRun: config.run.dryRun },
        login: check ? 'check' : 'needed',
        stoppedBecause: check ? 'LinkedIn showed a check' : 'LinkedIn asked for a login',
        log,
      });
      return 1;
    }
    const summary = await runPosts({
      posts: new LinkedInPostsStore(join(dataDir, LINKEDIN_POSTS_FILE), log),
      runs: new PostRunsStore(join(dataDir, POST_RUNS_FILE), log),
      contacts: new JdContactsStore(join(dataDir, 'jd-contacts.jsonl'), log),
      texts: new JdTextStore(join(dataDir, 'jd-texts.jsonl'), log),
      outbox: new OutboxStore(join(dataDir, 'email-outbox.jsonl'), log),
      comments: new LinkedInCommentsStore(join(dataDir, LINKEDIN_COMMENTS_FILE), log),
      read: (words, skip, max) =>
        readPosts(page, {
          words,
          date: settings.date,
          max,
          minDelayMs: settings.minDelayMs,
          maxDelayMs: settings.maxDelayMs,
          skip,
          shouldStop: () => interrupted,
          log,
        }),
      scan,
      comment: settings.comments
        ? (post) => commentOnPost(page, { text: post.text, findUrl: post.url, comment: post.comment }, { pace: stepPace(settings), log, shouldStop: () => interrupted })
        : undefined,
      send: async (queued) => {
        const jdContacts = new JdContactsStore(join(dataDir, 'jd-contacts.jsonl'), log);
        const deps = createOutreachDeps({
          config,
          reloadConfig: reloadDashboardConfig,
          applications: new ApplicationStore(join(dataDir, 'applications.jsonl'), log),
          jdContacts,
          added: new AddedEmailsStore(join(dataDir, ADDED_EMAILS_FILE), log),
          log,
        });
        return sendQueuedEmails({ deps, queued, runId, log, shouldStop: () => interrupted });
      },
      settings: { ...settings, dryRun: config.run.dryRun, resumeHash },
      log,
      shouldStop: () => interrupted,
      runId,
    });
    const { counts } = summary;
    console.log('');
    console.log(`Run ${summary.runId}${config.run.dryRun ? ' (dry run)' : ''}: ${counts.read} posts read, ${counts.new} new, ${counts.jobs} job posts, ${counts.fit} fit`);
    console.log(`${counts.withAddress} with an address, ${counts.queued} addresses handed to the Emails page, ${counts.short} too short, ${counts.unscored} not scored, ${counts.commentAsked} asked for a comment, ${counts.commented} commented`);
    if (settings.sendEmails && !config.run.dryRun) console.log(`${counts.sent} emails sent`);
    if (summary.stoppedBecause) console.log(`Stopped: ${summary.stoppedBecause}`);
    if (summary.login === 'needed') console.log('Log in again with npm run check-login:linkedin, then run this again.');
    if (summary.login === 'check') console.log('LinkedIn showed a check: open it with npm run check-login:linkedin, pass it, then run this again.');
    console.log(`Records: ${join(dataDir, LINKEDIN_POSTS_FILE)}`);
    exitCode = summary.login === 'ok' && summary.stoppedBecause !== OFF_SITE_STOP ? 0 : 1;
    finished = summary;
  } catch (err) {
    // A page that cannot be reached mid-run (a timeout, a network drop) ends the run with one plain line, not a stack trace.
    console.log(`The posts run stopped: ${plainFailure(err)}`);
    exitCode = 1;
  } finally {
    await heartbeat.stop();
    await context.close();
  }
  // The numbers of the fitting posts, messaged only now: the LinkedIn window is closed and the run's heartbeat stopped, so an apply
  // run can start and the dashboard shows no posts run going while the messages go out. Only with WHATSAPP_SEND_FROM_RUNS on, in a
  // live run that was not stopped (a stop, a login or check, a failure in the run: `stoppedBecause`; Ctrl+C: `interrupted`; an error
  // thrown leaves `finished` unset). A failure here is a warning and never changes the run's exit code.
  if (finished !== undefined && config.whatsapp.sendFromRuns && !config.run.dryRun && finished.phones.length > 0) {
    try {
      if (interrupted || finished.stoppedBecause !== undefined) {
        log.info('the run stopped, so its phone numbers are not messaged; they are on the Phones page');
      } else {
        console.log(whatsappClosingLine(await sendRunMessages({ config, runId, command: 'posts', numbers: finished.phones, log, shouldStop: () => interrupted })));
      }
    } catch (err) {
      log.warn(`the run's WhatsApp messages could not be sent (${redactContacts(plainFailure(err))}); the numbers are on the Phones page`);
    }
  }
  return exitCode;
}
