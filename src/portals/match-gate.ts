import type { JobMatch, JobRef } from '../core/types';
import type { MatchJob, MatchVerdict } from '../matching/job-matcher';
import { EXTERNAL_APPLY_REASON, LOW_MATCH_REASON, MATCH_UNSCORED_REASON, type ApplyOutcome, type QaPair } from './portal';

/** The reason a job whose score is below the threshold is skipped with: `low_match:<score>`. */
export function lowMatchReason(score: number): string {
  return `${LOW_MATCH_REASON}:${score}`;
}

/** The reason a job the gate could not score is skipped with: `match_unscored: <why>`. */
export function unscoredReason(why: string): string {
  return `${MATCH_UNSCORED_REASON}: ${why}`;
}

/** The skipped outcome a verdict calls for (nothing clicked or filled), or undefined when the application goes on. */
export function skipForMatch(verdict: MatchVerdict, job: JobRef, qa?: QaPair[]): ApplyOutcome | undefined {
  if (verdict.kind === 'apply') return undefined;
  if (verdict.kind === 'skip') {
    return { status: 'skipped', reason: lowMatchReason(verdict.match.score), qa: qa ?? [], job, match: verdict.match };
  }
  return { status: 'skipped', reason: unscoredReason(verdict.reason), qa: qa ?? [], job };
}

/**
 * The skipped outcome of a job applied to on the company's own site, scored on the way when its site is listed in
 * AI_MATCH_COMPANY_SITE_JOBS (`score`, the run's scoreCompanySite, which never throws). Such a job is never applied to, so it is
 * skipped as `external_apply` whatever its score, and nothing on its page is pressed to score it. A match handed in (the gate's,
 * made before the page showed the job is one) is kept and no second score is asked for. A job left unscored is skipped the same
 * way, without a match. The description is plain text, as the gate is handed it; `minYears` is the years the site says the job
 * asks, when it says (Wellfound's), as in the gate's request.
 */
export async function companySiteSkip(input: {
  job: JobRef;
  description: string;
  runId: string;
  score?: MatchJob;
  qa?: QaPair[];
  match?: JobMatch;
  minYears?: number;
}): Promise<ApplyOutcome> {
  const { job, description, runId, score, minYears } = input;
  let match = input.match;
  if (match === undefined && score !== undefined) {
    const verdict = await score({ job, description, runId, ...(minYears === undefined ? {} : { minYears }) });
    // `apply` and `skip` only say how the score sits against the threshold; for this job either one is just its score.
    if (verdict.kind !== 'unscored') match = verdict.match;
  }
  return { status: 'skipped', reason: EXTERNAL_APPLY_REASON, qa: input.qa ?? [], job, ...(match === undefined ? {} : { match }) };
}
