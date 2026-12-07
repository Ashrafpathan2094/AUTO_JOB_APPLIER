import { join } from 'node:path';
import { OpenAiCompatibleClient } from '../ai/openai-compatible-client';
import { chainOptionsFromConfig, ProviderChain } from '../ai/provider-chain';
import { candidateFor, type CandidateProfile } from '../ai/prompt';
import { ProviderStateStore } from '../ai/provider-state';
import { AiAnswerer, type ChainLike } from '../answering/ai-answerer';
import { AnswerService, shortText } from '../answering/answer-service';
import { CacheAnswerer } from '../answering/cache-answerer';
import { GuessAnswerer } from '../answering/guess-answerer';
import { HumanAnswerer } from '../answering/human-answerer';
import { NoteWriter, runNotes } from '../answering/note-writer';
import { RuleAnswerer } from '../answering/rule-answerer';
import type { Answerer } from '../answering/types';
import type { CommandContext } from '../cli';
import { loadConfig, siteRunSettings, type Config } from '../config/env';
import { loadProfile, type Profile } from '../config/profile';
import { loadResumeText, type ResumeText } from '../config/resume';
import { describeFailure } from '../core/failure-text';
import { createLogger, type Logger } from '../core/logger';
import { stripTerminalControls } from '../core/terminal-text';
import { CHOICE_TYPES, type QuestionAnswerer } from '../core/types';
import { JobMatcher } from '../matching/job-matcher';
import { recordResume, resumeHashOf } from '../matching/resume-state';
import { runMatching, type RunMatching } from '../matching/run-matching';
import { createPortal } from '../portals/create-portal';
import { siteInfo } from '../portals/sites';
import { isFresh, otherLinkedInRunGoing, readHeartbeat, runStatePath } from '../runner/heartbeat';
import { createTerminalPrompt, waitForEnter, type PromptFn } from '../runner/pause';
import { runApply } from '../runner/run';
import { sendRunMessages, whatsappClosingLine } from '../whatsapp/run-send';
import { AnnotationStore, appliedByHandIds, discardedIds, flaggedAnswerPairs } from '../storage/annotation-store';
import { AI_USAGE_FILE, AiUsageStore } from '../storage/ai-usage-store';
import { ApplicationStore } from '../storage/application-store';
import { COMPANY_SITE_FILE, CompanySiteStore } from '../storage/company-site-store';
import { QaStore } from '../storage/qa-store';
import { JdContactsStore } from '../storage/jd-contacts-store';
import { JdTextStore } from '../storage/jd-text-store';
import { JOB_DESCRIPTIONS_DIR, JobDescriptionStore } from '../storage/job-description-store';
import { JOB_MATCH_FILE, JobMatchStore } from '../storage/job-match-store';
import { RunStore } from '../storage/run-store';
import { warnIfHeadless } from './headless-warning';
import { syncSummaryLines } from './sync';

/**
 * The answerer the portal calls for each question. A choice question with no options cannot be filled, so it is reported
 * as unanswered without asking the answer tiers, which would only spend provider calls on it. Every answer the tiers give
 * is remembered for the cache tier.
 */
export function buildAnswerer(service: QuestionAnswerer, cache: Pick<CacheAnswerer, 'remember'>, log: Logger): QuestionAnswerer {
  return async (question, context) => {
    if (CHOICE_TYPES.has(question.type) && (question.options?.length ?? 0) === 0) {
      log.warn(`no options were read for a ${question.type} question, so it cannot be answered: ${question.text}`);
      return { kind: 'unanswered' };
    }
    const result = await service(question, context);
    if (result.kind === 'answer') cache.remember(question, result.answer);
    return result;
  };
}

/**
 * The answer tiers in the order they are tried: the profile rules, the answer cache, the AI providers, then a guess
 * (GUESS_UNKNOWN_ANSWERS, the default) or the person at the terminal. With no AI providers the AI tier is left out
 * altogether, so no question waits on a chain that cannot answer. With a filled resume text the AI reads it, and the guesses
 * take its total years; without one, both use the profile. With an AI provider, the cache is also given the AI to ask
 * again for the typed answers saved under older rules (CacheAnswerer.rewriteWith).
 */
export function buildAnswerTiers(deps: {
  config: Config;
  profile: Profile;
  resume?: ResumeText;
  /** What the AI reads about the owner: `candidateFor(profile, resume)`, made once per run. */
  candidate: CandidateProfile;
  chain: ChainLike;
  cache: CacheAnswerer;
  prompt: PromptFn;
  log: Logger;
  /** Where the human tier prints. Defaults to the console. */
  out?: (line: string) => void;
}): Answerer[] {
  const { config, profile, resume, candidate, chain, cache, prompt, log, out } = deps;
  const tiers: Answerer[] = [new RuleAnswerer(profile.defaultAnswers), cache];
  if (config.ai.providers.length > 0) {
    const ai = new AiAnswerer(chain, candidate, config.ai.minConfidence, log, { guessWhenUnsure: config.ai.guessWhenUnsure });
    // A typed answer saved before today's rules for typed answers is asked for again when its question comes up, once a run.
    // Only an answer the AI is sure of takes its place: a guess, or no answer, leaves the saved one in use.
    cache.rewriteWith((question, context) => {
      log.info(`the answer saved for "${shortText(question.text)}" was written under older rules for typed answers, so the AI is asked for it again`);
      return ai.sure(question, context);
    });
    tiers.push(ai);
    if (config.ai.guessWhenUnsure) log.info('a question the AI is not sure of gets its best guess, and the job goes on (AI_GUESS_WHEN_UNSURE=false turns this off)');
  } else {
    log.info(
      `AI answers are off (AI_PROVIDERS=none): questions are answered from the profile rules and the answer cache, and anything else is ${config.run.guessUnknownAnswers ? 'guessed' : 'left to you'}.`,
    );
  }
  // With AI_GUESS_WHEN_UNSURE on, no job is dropped for a question: when no AI provider answers at all, the plain guess does,
  // whatever GUESS_UNKNOWN_ANSWERS says.
  if (config.run.guessUnknownAnswers || config.ai.guessWhenUnsure) {
    log.info('a question nothing else can answer gets a plain guess: a random option, or "Yes" in a text box');
    tiers.push(new GuessAnswerer(resume?.totalYears ?? profile.experience.totalYears));
  } else {
    tiers.push(new HumanAnswerer(prompt, config.run.pauseOnUnknownQuestion, out));
  }
  return tiers;
}

/**
 * What `apply --portal linkedin` and `npm run linkedin` both say, in one place, when LINKEDIN_KEYWORDS names nothing to search
 * for: LinkedIn's applications are simply not set up yet, which is no error.
 */
export const LINKEDIN_NOT_SET_UP = 'LinkedIn applications are not set up: add LINKEDIN_KEYWORDS to .env (see .env.example)';

export async function run(context: CommandContext): Promise<number | void> {
  // A LinkedIn run with no keywords is not set up, which is said calmly below and is no configuration problem; every other problem still is.
  const config = loadConfig({ site: context.portal, requireKeywords: context.portal !== 'linkedin' });
  if (context.portal === 'linkedin' && config.linkedin.apply.filters.keywords.length === 0) {
    console.log(LINKEDIN_NOT_SET_UP);
    return 0;
  }
  const log = createLogger(config.run.logLevel);
  const site = siteRunSettings(config, context.portal);
  // One run per site at a time, since two cannot share one browser profile: a fresh run-in-progress file means one is going.
  const statePath = runStatePath(config.run.dataDir, context.portal);
  // A Naukri run started before the per-site files still writes the old run-state.json, which the dashboard reads too.
  const going = (await readHeartbeat(statePath)) ?? (context.portal === 'naukri' ? await readHeartbeat(join(config.run.dataDir, 'run-state.json')) : null);
  if (going && isFresh(going, new Date())) {
    const seconds = Math.max(0, Math.round((Date.now() - Date.parse(going.at)) / 1000));
    console.log(
      `A ${siteInfo(context.portal).name} run is already going (run ${stripTerminalControls(going.runId)}, last seen ${seconds} s ago). ` +
        'Wait for it to end, or stop it, before starting another.',
    );
    return 1;
  }
  // LinkedIn's posts run drives the same saved browser profile as its apply run, so the two never run at once.
  if (context.portal === 'linkedin') {
    const postsGoing = await otherLinkedInRunGoing(config.run.dataDir, 'apply');
    if (postsGoing) {
      console.log(postsGoing);
      return 1;
    }
  }
  warnIfHeadless(config.run.headless, log);
  const prompt = createTerminalPrompt();
  const profile = loadProfile(config.profilePath);
  // The owner's filled resume text, when there is one: the AI reads it instead of the profile, and Indeed's contact and
  // experience steps take the current title from it.
  const resume = loadResumeText(config.resumePath, log);
  // What the AI reads about the owner, for the answers, the notes, and the match scores. A stored score is reused only while
  // this text hashes the same.
  const candidate = candidateFor(profile, resume);
  const resumeHash = resumeHashOf(candidate.text);
  const dataDir = config.run.dataDir;
  // data/resume-state.json says when this text was first read, and which text came before, for the dashboard's scores. A state
  // that cannot be recorded is a warning, never the end of the run.
  await recordResume(dataDir, resumeHash, new Date(), log);
  let interrupted = false;
  // AI_MATCH_JOBS: each job's description is scored against the candidate text before its Apply click, and a job scoring below
  // AI_MATCH_MIN_SCORE is skipped. AI_MATCH_COMPANY_SITE_JOBS: this site's company-site jobs are scored too, within their own
  // limit a run, and their scores never decide an application. The scorer needs the AI, which is set up below, as the notes'
  // writer does; once no AI provider can score a job the run applies to, the run stops (matching.stopReason).
  const scoreSite = config.ai.matchCompanySiteJobs.includes(context.portal);
  let matcher: JobMatcher | undefined;
  let matching: RunMatching | undefined;
  if (config.ai.matchJobs || scoreSite) {
    const store = new JobMatchStore(join(dataDir, JOB_MATCH_FILE), log);
    const known = await store.latestById();
    matching = runMatching({
      matcher: () => matcher,
      store,
      known,
      minScore: config.ai.matchMinScore,
      resumeHash,
      companySiteMaxPerRun: config.ai.matchCompanySiteMaxPerRun,
      // Each newly scored job's description, for the dashboard's detail panel (AI_MATCH_KEEP_DESCRIPTIONS).
      descriptions: config.ai.keepDescriptions ? new JobDescriptionStore(join(dataDir, JOB_DESCRIPTIONS_DIR), log) : undefined,
      log,
    });
    // Only this site's scores made from this resume text can be reused; the store keeps every site's, and the older texts'.
    const siteLines = [...known.values()].filter((line) => line.portal === context.portal);
    const reusable = siteLines.filter((line) => line.resumeHash === resumeHash).length;
    const stale = siteLines.length - reusable;
    if (config.ai.matchJobs) {
      log.info(
        `AI match is on: a job scoring below ${config.ai.matchMinScore} of 100 is skipped as low_match (AI_MATCH_MIN_SCORE); ${reusable} score(s) from earlier runs are reused` +
          (stale > 0 ? `; ${stale} from an earlier resume text are not reused` : ''),
      );
    }
    if (scoreSite) {
      const siteName = siteInfo(context.portal).name;
      const max = config.ai.matchCompanySiteMaxPerRun;
      if (config.ai.providers.length > 0) {
        // The count of scores from earlier resume texts is on the AI match line when AI_MATCH_JOBS is on, else here.
        log.info(
          `company-site jobs are scored on ${siteName}, ${max === 0 ? 'with no limit' : `up to ${max} a run`} (AI_MATCH_COMPANY_SITE_MAX_PER_RUN)` +
            (!config.ai.matchJobs && stale > 0 ? `; ${stale} scores from an earlier resume text are not reused` : ''),
        );
      } else {
        log.warn(
          `company-site jobs cannot be scored on ${siteName}: AI_PROVIDERS lists no provider, so only an opening an earlier run scored at or above ${config.ai.matchMinScore} is opened on its company site (AI_MATCH_COMPANY_SITE_JOBS)`,
        );
      }
    }
  }
  // Built before the other stores and the AI are set up, so a site that is not built yet is refused here. runApply closes the
  // portal, and with it the browser, on every way out of the run.
  // Wellfound's notes are written by the AI, which is set up below; until then the portal's writer has nothing to call. Once a
  // note is asked for and no AI provider can write it, the run stops (notes.stopReason).
  let noteWriter: NoteWriter | undefined;
  const notes = runNotes(() => noteWriter);
  const portal = createPortal(context.portal, {
    config,
    log,
    profile,
    resume,
    waitForEnter: (message) => waitForEnter(message, prompt),
    writeNote: notes.writeNote,
    // Only AI_MATCH_JOBS decides applications: with only AI_MATCH_COMPANY_SITE_JOBS on, the jobs the run applies to are not scored.
    matchJob: config.ai.matchJobs ? matching?.matchJob : undefined,
    // With no provider nothing could score a company-site job, so none is tried.
    scoreCompanySite: scoreSite && config.ai.providers.length > 0 ? matching?.scoreCompanySite : undefined,
  });
  if (config.ai.providers.length > 0) {
    log.info(
      resume
        ? `the AI reads your resume text from ${config.resumePath}`
        : `the AI reads ${config.profilePath}; fill ${config.resumePath} from profile/resume.template.txt to give it your whole resume`,
    );
  }

  const applications = new ApplicationStore(join(dataDir, 'applications.jsonl'), log);
  const qaStore = new QaStore(join(dataDir, 'qa-log.jsonl'), log);
  const runs = new RunStore(join(dataDir, 'runs.jsonl'), log);
  const annotations = new AnnotationStore(join(dataDir, 'annotations.jsonl'), log);
  // The links and email addresses in the job descriptions the run reads, for the dashboard's Links and Emails pages.
  const jdContacts = new JdContactsStore(join(dataDir, 'jd-contacts.jsonl'), log);
  // The whole of each description that holds an email address, for the emails the Emails page writes to those addresses.
  const jdTexts = new JdTextStore(join(dataDir, 'jd-texts.jsonl'), log);
  // Each company-site job opened on its own site after the run's jobs (OPEN_COMPANY_SITE_JOBS), and what came of it.
  const companySites = new CompanySiteStore(join(dataDir, COMPANY_SITE_FILE), log);

  // The run's id is made inside runApply, after the chain is built, so each call reads it when it is made.
  let currentRunId: string | undefined;
  const chain = new ProviderChain(
    config.ai.providers,
    new OpenAiCompatibleClient(),
    new ProviderStateStore(join(dataDir, 'ai-state.json')),
    chainOptionsFromConfig(config.ai, log, {
      store: new AiUsageStore(join(dataDir, AI_USAGE_FILE), log),
      command: `apply:${context.portal}`,
      runId: () => currentRunId,
    }),
  );
  await chain.init();
  if (matching) matcher = new JobMatcher(chain, candidate, { log, shouldStop: () => interrupted });

  // Answers the owner flagged as wrong on the dashboard stay out of the cache, so the question is asked again.
  const latestAnnotations = await annotations.latestByJob();
  const flagged = flaggedAnswerPairs(latestAnnotations);
  // Jobs the owner applied to by hand after the tool skipped them: the run must never apply to them again.
  const appliedByHand = appliedByHandIds(latestAnnotations, context.portal);
  // Jobs the owner discarded: the run never applies to or opens them, and records a skip as `discarded` when it meets one.
  const discarded = discardedIds(latestAnnotations, context.portal);
  if (flagged.size > 0) log.info(`${flagged.size} answers you flagged as wrong are kept out of the answer cache`);
  const cache = new CacheAnswerer(await qaStore.latestByKey(flagged), config.ai.minConfidence, await qaStore.flaggedAnswers(flagged));
  const service = new AnswerService(buildAnswerTiers({ config, profile, resume, candidate, chain, cache, prompt, log }), log);
  const answer = buildAnswerer(service.answer, cache, log);
  if (config.ai.providers.length > 0) {
    // Every note written so far, so no job gets the same text as an earlier one.
    const earlierNotes = (await qaStore.readAll()).flatMap((record) => (record.answer.source === 'note' && typeof record.answer.text === 'string' ? [record.answer.text] : []));
    noteWriter = new NoteWriter(chain, candidate, earlierNotes, log);
  } else if (context.portal === 'wellfound') {
    log.warn('Wellfound notes are written by the AI and AI_PROVIDERS is none, so the run stops at the first job that asks for one');
  }

  process.once('SIGINT', () => {
    interrupted = true;
    log.warn('interrupt received, finishing the current job before stopping');
  });

  // With this site listed in AI_MATCH_COMPANY_SITE_JOBS, a live run presses "Apply on company site" only for an opening scored
  // at or above AI_MATCH_MIN_SCORE from the run's resume text, an AI provider or not; with a provider set, the company-site jobs
  // the run met are scored first, once its applications are done. With none, nothing is scored, so only a score an earlier run
  // made from the same resume text can open an opening: an unknown score never means a press.
  const companySiteScores = scoreSite ? matching : undefined;
  const companySiteScorer = companySiteScores && config.ai.providers.length > 0 ? companySiteScores : undefined;

  const summary = await runApply({
    config,
    portal,
    answer,
    onRunId: (runId) => {
      currentRunId = runId;
    },
    applications,
    qaStore,
    runs,
    runStatePath: statePath,
    jdContacts,
    jdTexts,
    companySites,
    log,
    appliedByHand,
    discarded,
    shouldStop: () => interrupted,
    // A job whose stored score is below AI_MATCH_MIN_SCORE is skipped before its page is opened, only when AI_MATCH_JOBS is on.
    knownLowMatch: config.ai.matchJobs ? matching?.knownLowMatch : undefined,
    // The job's stored score, recorded on an outcome a portal built without it (after a lost session, say). Only when AI_MATCH_JOBS
    // is on: with only AI_MATCH_COMPANY_SITE_JOBS on no gate runs, so no record of the run takes a stored score; a company-site
    // job's outcome carries its own.
    knownMatch: config.ai.matchJobs ? matching?.knownMatch : undefined,
    scoreCompanySite: companySiteScorer?.scoreCompanySite,
    companySiteLeft: companySiteScorer?.companySiteLeft,
    freshMatches: companySiteScores?.freshMatches,
    companySiteMinScore: companySiteScores ? config.ai.matchMinScore : undefined,
    // No AI provider can write Wellfound's notes, or score jobs: every later job would be opened only to be skipped as no_note
    // or match_unscored. Whichever stop is set first is the run's.
    stopReason: () => notes.stopReason() ?? matching?.stopReason(),
    // A rejected answer must not be replayed from the cache for the next job that asks the same question.
    onRejectedAnswer: (question) => cache.forget(question),
    // Naukri's own word on every application, pulled while the browser is still open. A dry run has submitted nothing, and an
    // interrupt means the person asked to stop, so neither syncs. A failure is a warning and never changes the outcome.
    afterRun: async (finishing) => {
      if (!config.run.syncAfterRun || site.dryRun || interrupted || !finishing.syncStatuses) return;
      const siteName = siteInfo(context.portal).name;
      log.info(`syncing what ${siteName} says about your applications (SYNC_AFTER_RUN=false turns this off)`);
      try {
        for (const line of syncSummaryLines(await finishing.syncStatuses(), context.portal)) log.info(line);
      } catch (err) {
        const again = context.portal === 'naukri' ? 'npm run sync' : `npm run sync:${context.portal}`;
        log.warn(`${context.portal}: the status sync failed (${describeFailure(err)}), ${again} tries it again`);
      }
    },
  });
  console.log('');
  console.log(`Run ${summary.runId}${site.dryRun ? ' (dry run)' : ''}: applied ${summary.applied}, skipped ${summary.skipped}, failed ${summary.failed}`);
  if (summary.stoppedBecause) console.log(`Stopped: ${summary.stoppedBecause}`);
  // The numbers the run's descriptions held, written to and sent in a window of WhatsApp's own once the site's work is done, only
  // with WHATSAPP_SEND_FROM_RUNS on. Never from a dry run (`site.dryRun`), after Ctrl+C (`interrupted`), after any stop but the run's
  // cap or the day's limit (`summary.completed`: false after a stop at a prompt, refusals or failures in a row, or a portal's own
  // stop), nor after an error: runApply throws it, so this line is not reached.
  if (config.whatsapp.sendFromRuns && !site.dryRun && summary.phones.length > 0) {
    if (interrupted || !summary.completed) {
      log.info('the run stopped, so its phone numbers are not messaged; they are on the Phones page');
    } else {
      const counts = await sendRunMessages({ config, runId: summary.runId, command: `apply:${context.portal}`, numbers: summary.phones, log, shouldStop: () => interrupted });
      console.log(whatsappClosingLine(counts));
    }
  }
  console.log(`Records: ${join(dataDir, 'applications.jsonl')}`);
}
