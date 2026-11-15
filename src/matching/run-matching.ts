import { redactContacts } from '../core/contacts';
import { describeFailure } from '../core/failure-text';
import type { Logger } from '../core/logger';
import type { JobMatch, JobRef } from '../core/types';
import type { JobMatchLine, JobMatchStore } from '../storage/job-match-store';
import type { JobMatcher, MatchJob, MatchVerdict } from './job-matcher';

/** Why a job is left unscored when no AI provider could take its request; the run then stops. */
const NO_PROVIDER_REASON = 'no AI provider could score it';

/** What a run hands the portals to score each job (AI_MATCH_JOBS), what the runner skips before a page, and why the run stops. */
export interface RunMatching {
  matchJob: MatchJob;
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
  /** Why the run stops: set once no AI provider could score a job. */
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
 * other job is scored once and its score stored. The candidate text is never logged.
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
  log: Logger;
  now?: () => Date;
}): RunMatching {
  const { store, known, minScore, resumeHash, log } = deps;
  const now = deps.now ?? (() => new Date());
  let why: string | undefined;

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

  return {
    matchJob: async (request) => {
      const { job } = request;
      const stored = fresh(job);
      if (stored !== undefined) {
        logStored(job, stored);
        return verdictFor(matchOf(stored));
      }
      // The portals hand the description over as plain text: none left means the site gave none, so nothing can be judged.
      if (request.description.trim() === '') return unscored('no description was read');
      const matcher = deps.matcher();
      if (matcher === undefined) {
        why ??= 'AI_PROVIDERS is none';
        return unscored(NO_PROVIDER_REASON);
      }
      const outcome = await matcher.score(request);
      if (outcome.kind === 'invalid') return unscored(`no usable score from ${outcome.provider}`);
      if (outcome.kind === 'unavailable') {
        // The providers' own words, on one clean line: they are printed when the run ends.
        why ??= describeFailure(outcome.reason.replace(/^no provider could answer:\s*/i, ''));
        return unscored(NO_PROVIDER_REASON);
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
      log.info(`match ${match.score} of 100 for ${nameOf(job)} (${match.provider}): ${match.summary}`);
      return verdictFor(match);
    },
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
