import type { ApplicationRecord, ApplicationStatus, QaRecord } from '../core/types';
import type { ApplicationStore } from '../storage/application-store';
import type { QaStore } from '../storage/qa-store';

const APPLICATION_STATUSES: ReadonlySet<string> = new Set(['applied', 'skipped', 'failed']);

export function isApplicationStatus(value: string): value is ApplicationStatus {
  return APPLICATION_STATUSES.has(value);
}

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

// Drop malformed records before computing anything: filterApplications, computeStats, and runSummaries
// assume these shapes, and a bad record can throw or skew the counts.
export function isApplicationRecord(value: unknown): value is ApplicationRecord {
  return (
    isObject(value) &&
    typeof value.status === 'string' &&
    isApplicationStatus(value.status) &&
    typeof value.startedAt === 'string' &&
    typeof value.finishedAt === 'string' &&
    isObject(value.job) &&
    typeof value.job.title === 'string' &&
    typeof value.job.company === 'string'
  );
}

export function isQaRecord(value: unknown): value is QaRecord {
  return isObject(value) && isObject(value.question) && isObject(value.answer);
}

export async function readApplications(store: Pick<ApplicationStore, 'readAll'>): Promise<ApplicationRecord[]> {
  return (await store.readAll()).filter(isApplicationRecord);
}

export async function readQa(store: Pick<QaStore, 'readAll'>): Promise<QaRecord[]> {
  return (await store.readAll()).filter(isQaRecord);
}
