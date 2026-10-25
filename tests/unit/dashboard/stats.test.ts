import { describe, expect, it } from 'vitest';
import type { ApplicationRecord, QaRecord } from '../../../src/core/types';
import { computeStats, filterApplications, runSummaries } from '../../../src/dashboard/stats';

function rec(id: string, status: ApplicationRecord['status'], finishedAt: string, extra: Partial<ApplicationRecord> = {}): ApplicationRecord {
  return {
    id: `naukri:${id}`,
    runId: 'run-1',
    portal: 'naukri',
    job: { portal: 'naukri', id, title: `Job ${id}`, company: `Company ${id}`, url: `https://x/${id}` },
    status,
    questionsAsked: 0,
    dryRun: false,
    startedAt: finishedAt,
    finishedAt,
    ...extra,
  };
}

const records = [
  rec('1', 'applied', '2026-10-24T09:00:00.000Z'),
  rec('2', 'failed', '2026-10-25T10:00:00.000Z', { reason: 'no_outcome' }),
  rec('3', 'applied', '2026-10-25T11:00:00.000Z', { runId: 'run-2', dryRun: true, job: { portal: 'naukri', id: '3', title: 'React Dev', company: 'Acme', url: 'https://x/3' } }),
  rec('4', 'skipped', '2026-10-25T12:00:00.000Z', { runId: 'run-2', reason: 'external_apply' }),
];

const qa: QaRecord[] = [
  { applicationId: 'naukri:1', runId: 'run-1', question: { key: 'a', text: 'Q', type: 'text', required: true }, answer: { text: 'x', source: 'rule' }, at: '2026-10-24T09:00:00Z' },
  { applicationId: 'naukri:3', runId: 'run-2', question: { key: 'b', text: 'Q', type: 'text', required: true }, answer: { text: 'y', source: 'ai', provider: 'groq' }, at: '2026-10-25T11:00:00Z' },
  { applicationId: 'naukri:3', runId: 'run-2', question: { key: 'c', text: 'Q', type: 'text', required: true }, answer: { text: 'z', source: 'ai', provider: 'gemini' }, at: '2026-10-25T11:00:00Z' },
];

describe('filterApplications', () => {
  it('sorts newest first and filters by status, date range, and text', () => {
    expect(filterApplications(records, {}).map((r) => r.job.id)).toEqual(['4', '3', '2', '1']);
    expect(filterApplications(records, { status: 'applied' }).map((r) => r.job.id)).toEqual(['3', '1']);
    expect(filterApplications(records, { from: '2026-10-25' }).map((r) => r.job.id)).toEqual(['4', '3', '2']);
    expect(filterApplications(records, { to: '2026-10-24' }).map((r) => r.job.id)).toEqual(['1']);
    expect(filterApplications(records, { q: 'acme' }).map((r) => r.job.id)).toEqual(['3']);
    expect(filterApplications(records, { q: 'react' }).map((r) => r.job.id)).toEqual(['3']);
  });
});

describe('computeStats', () => {
  it('counts totals, days, sources, providers, and provider state', () => {
    const stats = computeStats(records, qa, {
      providers: {
        groq: { cooldownUntil: '2026-10-25T12:00:00.000Z', consecutiveRateLimits: 1, lastSuccessAt: null, totals: { calls: 3, successes: 1, rateLimits: 2, failures: 0 } },
      },
    });
    expect(stats.totals).toEqual({ all: 4, applied: 2, skipped: 1, failed: 1 });
    expect(stats.byDay).toEqual([
      { day: '2026-10-24', applied: 1, skipped: 0, failed: 0 },
      { day: '2026-10-25', applied: 1, skipped: 1, failed: 1 },
    ]);
    expect(stats.bySource).toEqual({ rule: 1, ai: 2 });
    expect(stats.byProvider).toEqual({ groq: 1, gemini: 1 });
    expect(stats.providers).toEqual([
      { provider: 'groq', cooldownUntil: '2026-10-25T12:00:00.000Z', calls: 3, successes: 1, rateLimits: 2, failures: 0 },
    ]);
  });

  it('handles empty input', () => {
    const stats = computeStats([], [], { providers: {} });
    expect(stats.totals.all).toBe(0);
    expect(stats.byDay).toEqual([]);
  });
});

describe('runSummaries', () => {
  it('groups by run id, newest first', () => {
    expect(runSummaries(records)).toEqual([
      { runId: 'run-2', startedAt: '2026-10-25T11:00:00.000Z', dryRun: true, applied: 1, skipped: 1, failed: 0 },
      { runId: 'run-1', startedAt: '2026-10-24T09:00:00.000Z', dryRun: false, applied: 1, skipped: 0, failed: 1 },
    ]);
  });
});
