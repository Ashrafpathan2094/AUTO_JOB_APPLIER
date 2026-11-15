import type { JobRef } from '../core/types';
import type { MatchVerdict } from '../matching/job-matcher';
import { LOW_MATCH_REASON, MATCH_UNSCORED_REASON, type ApplyOutcome, type QaPair } from './portal';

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
