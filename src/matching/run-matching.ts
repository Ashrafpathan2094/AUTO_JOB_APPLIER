import { redactContacts } from '../core/contacts';
import { describeFailure } from '../core/failure-text';
import type { Logger } from '../core/logger';
import type { JobMatch, JobRef } from '../core/types';
import type { JobDescriptionStore } from '../storage/job-description-store';
import type { JobMatchLine, JobMatchStore } from '../storage/job-match-store';
import type { JobMatcher, MatchJob, MatchRequest, MatchVerdict } from './job-matcher';

/** Why a job is left unscored when no AI provider could take its request; for a job the run applies to, the run then stops. */
const NO_PROVIDER_REASON = 'no AI provider could score it';

/** Why a company-site job is left unscored once the run has spent its AI_MATCH_COMPANY_SITE_MAX_PER_RUN requests on such jobs. */
export const COMPANY_SITE_LIMIT_REASON = "the run's company-site scores are used up";

/** Why a company-site job is left unscored when its request or its store write failed with an error. */
const SCORE_FAILED_REASON = 'the score could not be made';

/**
 * What a run hands the portals to score each job (AI_MATCH_JOBS) and each company-site job (AI_MATCH_COMPANY_SITE_JOBS), what the
 * runner skips before a page, and why the run stops.
 */
export interface RunMatching {
  matchJob: MatchJob;
  /**
   * Scores a company-site job as matchJob scores a job the run applies to, from the same stored scores into the same file. Each
   * request counts toward the run's company-site limit; with none left the job is unscored and no request is made. It never
   * stops the run and never throws: once no AI provider can score one, this and every later company-site job are left unscored
   * without a request, an error is a warning and an unscored job, and the applications go on.
   */
  scoreCompanySite: MatchJob;
  /** The company-site requests the run has left: Infinity with no limit, and 0 once no AI provider could score one. */
  companySiteLeft: () => number;
  /** The scores made from the run's resume text, by `<site>:<jobId>`, those made in this run included. */
  freshMatches: () => ReadonlyMap<string, JobMatchLine>;
  /**
   * The job's stored, fresh score (made from the run's resume text, in this run or an earlier one), whatever its value; else
   * undefined. For the runner, which records it on an outcome a portal built without one, as after a lost session.
   */
  knownMatch: (job: Pick<JobRef, 'portal' | 'id'>) => JobMatch | undefined;
  /**
   * A stored, fresh score below the threshold, for the runner to skip the job before its page is opened, logged as matchJob
   * logs a stored score; else undefined.
   */
  knownLowMatch: (job: Pick<JobRef, 'portal' | 'id' | 'title' | 'company'>) => JobMatch | undefined;
  /** Why the run stops: set once no AI provider could score a job the run applies to (never by a company-site job). */
  stopReason: () => string | undefined;
}

/** The id a job's score is kept under: `<site>:<jobId>`, the id of its records. */
const keyOf = (job: Pick<JobRef, 'portal' | 'id'>): string => `${job.portal}:${job.id}`;

/** The job as the log names it, without any contact detail a title or company name might hold. */
const nameOf = (job: Pick<JobRef, 'title' | 'company'>): string => redactContacts(`${job.title} at ${job.company}`);

/** The match a stored line holds, without what only the store keeps. */
function matchOf(line: JobMatchLine): JobMatch {
  return {
    score: line.score,
    summary: line.summary,
    ...(line.met === undefined ? {} : { met: line.met }),
    ...(line.gaps === undefined ? {} : { gaps: line.gaps }),
    provider: line.provider,
    model: line.model,
  };
}

/**
 * The match gate of one run (spec sections 4 and 5). A job with a fresh stored score, one made from the run's resume text, is
 * never scored again: the score is held against the run's threshold, so a changed AI_MATCH_MIN_SCORE needs no new request. Any
 * other job is scored once, its score stored, and its description kept. A company-site job is scored the same way, within its
 * own limit a run. The candidate text is never logged.
 */
export function runMatching(deps: {
  /** The run's JobMatcher once the AI is set up, and undefined before: the portal is built before the AI is, as for runNotes. */
  matcher: () => JobMatcher | undefined;
  store: Pick<JobMatchStore, 'append'>;
  /** The newest stored score per job (`latestById()`) at the run's start; each score made in the run is added to it. */
  known: Map<string, JobMatchLine>;
  minScore: number;
  /** The hash of the candidate text the run scores from; a stored score with another hash is stale and is not reused. */
  resumeHash: string;
  /** The most requests the run spends scoring company-site jobs (AI_MATCH_COMPANY_SITE_MAX_PER_RUN); 0 or undefined is no limit. */
  companySiteMaxPerRun?: number;
  /** Where each newly scored job's description is kept (AI_MATCH_KEEP_DESCRIPTIONS); left out, none is kept. */
  descriptions?: Pick<JobDescriptionStore, 'keep'>;
  log: Logger;
  now?: () => Date;
}): RunMatching {
  const { store, known, minScore, resumeHash, descriptions, log } = deps;
  const now = deps.now ?? (() => new Date());
  const companySiteMax = deps.companySiteMaxPerRun === undefined || deps.companySiteMaxPerRun <= 0 ? Infinity : deps.companySiteMaxPerRun;
  let why: string | undefined;
  /** The company-site requests made so far in the run. */
  let companySiteAsked = 0;
  /** Set once no AI provider could score a company-site job: no later one is asked for, and the run goes on. */
  let companySiteDown = false;
  /** Set once a description could not be kept, so a run logs only its first such failure. */
  let keepFailed = false;

  /** The job's stored score when it was made from the run's resume text; else undefined. */
  const fresh = (job: Pick<JobRef, 'portal' | 'id'>): JobMatchLine | undefined => {
    const line = known.get(keyOf(job));
    return line !== undefined && line.resumeHash === resumeHash ? line : undefined;
  };
  const knownMatch = (job: Pick<JobRef, 'portal' | 'id'>): JobMatch | undefined => {
    const stored = fresh(job);
    return stored === undefined ? undefined : matchOf(stored);
  };
  /** The line for a score the store held (spec section 5): its score, and that it came from an earlier run. */
  const logStored = (job: Pick<JobRef, 'title' | 'company'>, stored: JobMatchLine): void =>
    log.info(`match ${stored.score} of 100 for ${nameOf(job)} from an earlier run`);
  const verdictFor = (match: JobMatch): MatchVerdict => (match.score >= minScore ? { kind: 'apply', match } : { kind: 'skip', match });
  const unscored = (reason: string): MatchVerdict => ({ kind: 'unscored', reason });
  const companySiteLeft = (): number => (companySiteDown ? 0 : Math.max(0, companySiteMax - companySiteAsked));

  /**
   * No AI provider could take the job's request. A job the run applies to stops the run, with the first reason given; a
   * company-site job only ends the run's company-site scores, which one warning says, with the providers' own words.
   */
  const noProvider = (companySite: boolean, reason: () => string): MatchVerdict => {
    if (!companySite) why ??= reason();
    else if (!companySiteDown) {
      companySiteDown = true;
      log.warn(`company-site jobs are not scored for the rest of this run: no AI provider could score one (${reason()})`);
    }
    return unscored(NO_PROVIDER_REASON);
  };

  /**
   * Keeps a newly scored job's description, as the site gave it, beside its score. One that cannot be kept (a full disk, say)
   * never loses the score: the run's first such failure is a warning, and later ones are not logged again.
   */
  const keepDescription = async (job: JobRef, text: string, at: string): Promise<void> => {
    if (descriptions === undefined) return;
    try {
      await descriptions.keep(job, text, at);
    } catch (err) {
      if (keepFailed) return;
      keepFailed = true;
      log.warn(`a job description could not be kept (${describeFailure(err)}); the scores are not affected`);
    }
  };

  /** One job's verdict, for either entry: only the company-site limit, what no provider means, and the log line differ. */
  const score = async (request: MatchRequest, companySite: boolean): Promise<MatchVerdict> => {
    const { job } = request;
    const stored = fresh(job);
    if (stored !== undefined) {
      logStored(job, stored);
      return verdictFor(matchOf(stored));
    }
    // The portals hand the description over as plain text: none left means the site gave none, so nothing can be judged.
    if (request.description.trim() === '') return unscored('no description was read');
    if (companySite && companySiteDown) return unscored(NO_PROVIDER_REASON);
    if (companySite && companySiteLeft() === 0) return unscored(COMPANY_SITE_LIMIT_REASON);
    const matcher = deps.matcher();
    if (matcher === undefined) return noProvider(companySite, () => 'AI_PROVIDERS is none');
    if (companySite) companySiteAsked += 1;
    const outcome = await matcher.score(companySite ? { ...request, companySite: true } : request);
    if (outcome.kind === 'invalid') return unscored(`no usable score from ${outcome.provider}`);
    if (outcome.kind === 'unavailable') {
      // The providers' own words, on one clean line: they are printed when the run ends.
      return noProvider(companySite, () => describeFailure(outcome.reason.replace(/^no provider could answer:\s*/i, '')));
    }
    const { match } = outcome;
    const line: JobMatchLine = {
      applicationId: keyOf(job),
      portal: job.portal,
      jobId: job.id,
      ...match,
      resumeHash,
      runId: request.runId,
      at: now().toISOString(),
    };
    await store.append(line);
    known.set(line.applicationId, line);
    await keepDescription(job, request.description, line.at);
    log.info(`match ${match.score} of 100 for ${nameOf(job)} (${match.provider})${companySite ? ', a company-site job' : ''}: ${match.summary}`);
    return verdictFor(match);
  };

  return {
    matchJob: (request) => score(request, false),
    // A company-site job is scored inside the portals' apply code, where a throw would become a failed job and could stop the
    // run's applications: any error in its request or its store write is a warning, and the job is left unscored. A score whose
    // line could not be stored is neither known to the run nor has its description kept.
    scoreCompanySite: async (request) => {
      try {
        return await score(request, true);
      } catch (err) {
        log.warn(`a company-site job could not be scored (${redactContacts(describeFailure(err))})`);
        return unscored(SCORE_FAILED_REASON);
      }
    },
    companySiteLeft,
    freshMatches: () => new Map([...known].filter(([, line]) => line.resumeHash === resumeHash)),
    knownMatch,
    knownLowMatch: (job) => {
      const stored = fresh(job);
      if (stored === undefined || stored.score >= minScore) return undefined;
      logStored(job, stored);
      return matchOf(stored);
    },
    stopReason: () => (why === undefined ? undefined : `no AI provider can score jobs (${why}), so the jobs are left for a later run`),
  };
}
