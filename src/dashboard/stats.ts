import type { ProviderStateFile } from '../ai/provider-state';
import type { ApplicationRecord, QaRecord } from '../core/types';
import { isObject } from './records';

export interface ApplicationFilter {
  status?: string;
  from?: string;
  to?: string;
  q?: string;
}

export interface DashboardStats {
  totals: { all: number; applied: number; skipped: number; failed: number };
  byDay: Array<{ day: string; applied: number; skipped: number; failed: number }>;
  bySource: Record<string, number>;
  byProvider: Record<string, number>;
  providers: Array<{ provider: string; cooldownUntil: string | null; calls: number; successes: number; rateLimits: number; failures: number }>;
}

export interface RunSummaryRow {
  runId: string;
  startedAt: string;
  dryRun: boolean;
  applied: number;
  skipped: number;
  failed: number;
}

// A hand-edited state file can hold anything as a total. The page prints these numbers, so a value that is not a
// finite number counts as 0.
const finiteOrZero = (value: unknown): number => (typeof value === 'number' && Number.isFinite(value) ? value : 0);

// Calendar day (YYYY-MM-DD) of an ISO timestamp in the given zone; undefined means the machine's zone.
// An unparseable timestamp keeps its raw date prefix instead of throwing, as the aggregates did before.
function dayKeyOf(timeZone?: string): (iso: string) => string {
  const format = new Intl.DateTimeFormat('en-CA', { timeZone, year: 'numeric', month: '2-digit', day: '2-digit' });
  return (iso) => {
    const date = new Date(iso);
    return Number.isNaN(date.getTime()) ? iso.slice(0, 10) : format.format(date);
  };
}

// One record per application id: the latest finishedAt wins, and on a tie the later record in the input wins.
export function latestPerJob(records: ApplicationRecord[]): ApplicationRecord[] {
  const latest = new Map<string, ApplicationRecord>();
  for (const r of records) {
    const current = latest.get(r.id);
    if (!current || r.finishedAt.localeCompare(current.finishedAt) >= 0) latest.set(r.id, r);
  }
  return [...latest.values()];
}

export function filterApplications(records: ApplicationRecord[], filter: ApplicationFilter, timeZone?: string): ApplicationRecord[] {
  const dayKey = dayKeyOf(timeZone);
  const q = filter.q?.trim().toLowerCase();
  return latestPerJob(records)
    .filter((r) => !filter.status || r.status === filter.status)
    .filter((r) => !filter.from || dayKey(r.finishedAt) >= filter.from)
    .filter((r) => !filter.to || dayKey(r.finishedAt) <= filter.to)
    .filter((r) => !q || `${r.job.title} ${r.job.company} ${r.reason ?? ''}`.toLowerCase().includes(q))
    .sort((a, b) => b.finishedAt.localeCompare(a.finishedAt));
}

export function computeStats(records: ApplicationRecord[], qa: QaRecord[], state: ProviderStateFile, timeZone?: string): DashboardStats {
  const dayKey = dayKeyOf(timeZone);
  const jobs = latestPerJob(records);
  const totals = { all: jobs.length, applied: 0, skipped: 0, failed: 0 };
  const days = new Map<string, { day: string; applied: number; skipped: number; failed: number }>();
  for (const r of jobs) {
    totals[r.status] += 1;
    const day = dayKey(r.finishedAt);
    const row = days.get(day) ?? { day, applied: 0, skipped: 0, failed: 0 };
    row[r.status] += 1;
    days.set(day, row);
  }

  // Null-prototype maps, so a name such as "constructor" counts like any other key.
  const bySource: Record<string, number> = Object.create(null);
  const byProvider: Record<string, number> = Object.create(null);
  for (const record of qa) {
    bySource[record.answer.source] = (bySource[record.answer.source] ?? 0) + 1;
    if (record.answer.provider) byProvider[record.answer.provider] = (byProvider[record.answer.provider] ?? 0) + 1;
  }

  // A hand-edited or partly written state file can hold entries with no totals object; skip them.
  const providers = Object.entries(state.providers)
    .filter(([, entry]) => isObject(entry) && isObject(entry.totals))
    .map(([provider, entry]) => ({
      provider,
      cooldownUntil: entry.cooldownUntil,
      calls: finiteOrZero(entry.totals.calls),
      successes: finiteOrZero(entry.totals.successes),
      rateLimits: finiteOrZero(entry.totals.rateLimits),
      failures: finiteOrZero(entry.totals.failures),
    }));

  return {
    totals,
    byDay: [...days.values()].sort((a, b) => a.day.localeCompare(b.day)),
    bySource,
    byProvider,
    providers,
  };
}

// Every record counts here, because each run row describes that run's attempts.
export function runSummaries(records: ApplicationRecord[]): RunSummaryRow[] {
  const runs = new Map<string, RunSummaryRow>();
  for (const r of records) {
    const row = runs.get(r.runId) ?? { runId: r.runId, startedAt: r.startedAt, dryRun: r.dryRun, applied: 0, skipped: 0, failed: 0 };
    row[r.status] += 1;
    if (r.startedAt < row.startedAt) row.startedAt = r.startedAt;
    runs.set(r.runId, row);
  }
  return [...runs.values()].sort((a, b) => b.startedAt.localeCompare(a.startedAt));
}
