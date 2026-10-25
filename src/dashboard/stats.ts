import type { ProviderStateFile } from '../ai/provider-state';
import type { ApplicationRecord, QaRecord } from '../core/types';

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

const dayOf = (iso: string) => iso.slice(0, 10);

export function filterApplications(records: ApplicationRecord[], filter: ApplicationFilter): ApplicationRecord[] {
  const q = filter.q?.trim().toLowerCase();
  return records
    .filter((r) => !filter.status || r.status === filter.status)
    .filter((r) => !filter.from || dayOf(r.finishedAt) >= filter.from)
    .filter((r) => !filter.to || dayOf(r.finishedAt) <= filter.to)
    .filter((r) => !q || `${r.job.title} ${r.job.company} ${r.reason ?? ''}`.toLowerCase().includes(q))
    .sort((a, b) => b.finishedAt.localeCompare(a.finishedAt));
}

export function computeStats(records: ApplicationRecord[], qa: QaRecord[], state: ProviderStateFile): DashboardStats {
  const totals = { all: records.length, applied: 0, skipped: 0, failed: 0 };
  const days = new Map<string, { day: string; applied: number; skipped: number; failed: number }>();
  for (const r of records) {
    totals[r.status] += 1;
    const day = dayOf(r.finishedAt);
    const row = days.get(day) ?? { day, applied: 0, skipped: 0, failed: 0 };
    row[r.status] += 1;
    days.set(day, row);
  }

  const bySource: Record<string, number> = {};
  const byProvider: Record<string, number> = {};
  for (const record of qa) {
    bySource[record.answer.source] = (bySource[record.answer.source] ?? 0) + 1;
    if (record.answer.provider) byProvider[record.answer.provider] = (byProvider[record.answer.provider] ?? 0) + 1;
  }

  const providers = Object.entries(state.providers).map(([provider, entry]) => ({
    provider,
    cooldownUntil: entry.cooldownUntil,
    calls: entry.totals.calls,
    successes: entry.totals.successes,
    rateLimits: entry.totals.rateLimits,
    failures: entry.totals.failures,
  }));

  return {
    totals,
    byDay: [...days.values()].sort((a, b) => a.day.localeCompare(b.day)),
    bySource,
    byProvider,
    providers,
  };
}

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
