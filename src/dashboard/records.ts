import type { Logger } from '../core/logger';
import type { ApplicationRecord, ApplicationStatus, QaRecord } from '../core/types';
import type { ApplicationStore } from '../storage/application-store';
import type { QaStore } from '../storage/qa-store';

// Record<ApplicationStatus, true> makes a new status a compile error here, instead of a silently dropped record.
const STATUS_FLAGS: Record<ApplicationStatus, true> = { applied: true, skipped: true, failed: true };
const APPLICATION_STATUSES: ReadonlySet<string> = new Set(Object.keys(STATUS_FLAGS));

export function isApplicationStatus(value: string): value is ApplicationStatus {
  return APPLICATION_STATUSES.has(value);
}

export function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function isDateString(value: unknown): boolean {
  return typeof value === 'string' && !Number.isNaN(Date.parse(value));
}

// Keeps only records the dashboard can compute with. Sorting, de-duplication, totals, and run grouping all assume
// these fields, so a record without them would throw or be miscounted. The page prints reason and questionsAsked as
// they are, so a value of another type there would show as undefined or [object Object].
export function isApplicationRecord(value: unknown): value is ApplicationRecord {
  return (
    isObject(value) &&
    typeof value.id === 'string' &&
    typeof value.runId === 'string' &&
    typeof value.dryRun === 'boolean' &&
    typeof value.status === 'string' &&
    isApplicationStatus(value.status) &&
    isDateString(value.startedAt) &&
    isDateString(value.finishedAt) &&
    isObject(value.job) &&
    typeof value.job.id === 'string' &&
    typeof value.job.title === 'string' &&
    typeof value.job.company === 'string' &&
    (value.reason === undefined || typeof value.reason === 'string') &&
    typeof value.questionsAsked === 'number'
  );
}

export function isQaRecord(value: unknown): value is QaRecord {
  return (
    isObject(value) &&
    typeof value.applicationId === 'string' &&
    isObject(value.question) &&
    isObject(value.answer) &&
    typeof value.answer.source === 'string'
  );
}

// Warns with the kind and the count only. The dropped records' own text must never reach the log.
function reportSkipped(logger: Logger | undefined, kind: 'application' | 'qa', skipped: number): void {
  if (skipped === 0) return;
  logger?.warn(`dashboard: skipped ${skipped} malformed ${kind} record${skipped === 1 ? '' : 's'}`);
}

export async function readApplications(store: Pick<ApplicationStore, 'readAll'>, logger?: Logger): Promise<ApplicationRecord[]> {
  const all = await store.readAll();
  const valid = all.filter(isApplicationRecord);
  reportSkipped(logger, 'application', all.length - valid.length);
  return valid;
}

export async function readQa(store: Pick<QaStore, 'readAll'>, logger?: Logger): Promise<QaRecord[]> {
  const all = await store.readAll();
  const valid = all.filter(isQaRecord);
  reportSkipped(logger, 'qa', all.length - valid.length);
  return valid;
}
