import { describe, expect, it } from 'vitest';
import type { ProviderStateFile } from '../../../src/ai/provider-state';
import type { ApplicationRecord, QaRecord } from '../../../src/core/types';
import { computeStats, filterApplications, latestPerJob, runSummaries } from '../../../src/dashboard/stats';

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
  rec('4', 'skipped', '2026-10-25T12:00:00.000Z', { runId: 'run-2', dryRun: true, reason: 'external_apply' }),
  // Appended after the rest of the input, but it started before the other run-2 records.
  rec('5', 'skipped', '2026-10-25T13:00:00.000Z', { runId: 'run-2', dryRun: true, startedAt: '2026-10-25T08:00:00.000Z', reason: 'external_apply' }),
  // Appended last, but it finished on an earlier day than every other record.
  rec('6', 'applied', '2026-10-23T15:00:00.000Z', { runId: 'run-0' }),
];

const qa: QaRecord[] = [
  { applicationId: 'naukri:1', runId: 'run-1', question: { key: 'a', text: 'Q', type: 'text', required: true }, answer: { text: 'x', source: 'rule' }, at: '2026-10-24T09:00:00Z' },
  { applicationId: 'naukri:3', runId: 'run-2', question: { key: 'b', text: 'Q', type: 'text', required: true }, answer: { text: 'y', source: 'ai', provider: 'groq' }, at: '2026-10-25T11:00:00Z' },
  { applicationId: 'naukri:3', runId: 'run-2', question: { key: 'c', text: 'Q', type: 'text', required: true }, answer: { text: 'z', source: 'ai', provider: 'gemini' }, at: '2026-10-25T11:00:00Z' },
];

const validGroq = { cooldownUntil: null, consecutiveRateLimits: 0, lastSuccessAt: null, totals: { calls: 1, successes: 1, rateLimits: 0, failures: 0 } };

describe('latestPerJob', () => {
  it('keeps the latest record per job, and on a tie the one later in the input', () => {
    const kept = latestPerJob([
      rec('7', 'failed', '2026-10-25T10:00:00.000Z'),
      rec('7', 'skipped', '2026-10-25T10:00:00.000Z'),
      rec('7', 'applied', '2026-10-24T10:00:00.000Z'),
      rec('8', 'failed', '2026-10-25T10:00:00.000Z'),
    ]);
    expect(kept.map((r) => [r.id, r.status])).toEqual([
      ['naukri:7', 'skipped'],
      ['naukri:8', 'failed'],
    ]);
  });
});

describe('filterApplications', () => {
  it('sorts newest first and filters by status, date range, and text', () => {
    expect(filterApplications(records, {}, 'UTC').map((r) => r.job.id)).toEqual(['5', '4', '3', '2', '1', '6']);
    expect(filterApplications(records, { status: 'applied' }, 'UTC').map((r) => r.job.id)).toEqual(['3', '1', '6']);
    expect(filterApplications(records, { from: '2026-10-25' }, 'UTC').map((r) => r.job.id)).toEqual(['5', '4', '3', '2']);
    expect(filterApplications(records, { to: '2026-10-24' }, 'UTC').map((r) => r.job.id)).toEqual(['1', '6']);
    expect(filterApplications(records, { q: 'acme' }, 'UTC').map((r) => r.job.id)).toEqual(['3']);
    expect(filterApplications(records, { q: 'react' }, 'UTC').map((r) => r.job.id)).toEqual(['3']);
  });
});

describe('counting jobs, not attempts', () => {
  // The same job failed in run-1, then was applied to in run-2 on a later day.
  const retried = [
    rec('7', 'failed', '2026-10-25T10:00:00.000Z', { reason: 'no_outcome' }),
    rec('7', 'applied', '2026-10-26T09:00:00.000Z', { runId: 'run-2' }),
  ];

  it('lists the job once, as its latest outcome', () => {
    expect(filterApplications(retried, {}, 'UTC').map((r) => r.status)).toEqual(['applied']);
    expect(filterApplications(retried, { status: 'failed' }, 'UTC')).toEqual([]);
  });

  it('counts the job once in totals and in its latest day', () => {
    const stats = computeStats(retried, [], { providers: {} }, 'UTC');
    expect(stats.totals).toEqual({ all: 1, applied: 1, skipped: 0, failed: 0 });
    expect(stats.byDay).toEqual([{ day: '2026-10-26', applied: 1, skipped: 0, failed: 0 }]);
  });

  it('still counts the failed attempt in its own run', () => {
    expect(runSummaries(retried)).toEqual([
      { runId: 'run-2', startedAt: '2026-10-26T09:00:00.000Z', dryRun: false, applied: 1, skipped: 0, failed: 0 },
      { runId: 'run-1', startedAt: '2026-10-25T10:00:00.000Z', dryRun: false, applied: 0, skipped: 0, failed: 1 },
    ]);
  });
});

describe('computeStats', () => {
  it('counts totals, days, sources, providers, and provider state', () => {
    const stats = computeStats(
      records,
      qa,
      {
        providers: {
          groq: { cooldownUntil: '2026-10-25T12:00:00.000Z', consecutiveRateLimits: 1, lastSuccessAt: null, totals: { calls: 3, successes: 1, rateLimits: 2, failures: 0 } },
        },
      },
      'UTC',
    );
    expect(stats.totals).toEqual({ all: 6, applied: 3, skipped: 2, failed: 1 });
    expect(stats.byDay).toEqual([
      { day: '2026-10-23', applied: 1, skipped: 0, failed: 0 },
      { day: '2026-10-24', applied: 1, skipped: 0, failed: 0 },
      { day: '2026-10-25', applied: 1, skipped: 2, failed: 1 },
    ]);
    expect(stats.bySource).toEqual({ rule: 1, ai: 2 });
    expect(stats.byProvider).toEqual({ groq: 1, gemini: 1 });
    expect(stats.providers).toEqual([
      { provider: 'groq', cooldownUntil: '2026-10-25T12:00:00.000Z', calls: 3, successes: 1, rateLimits: 2, failures: 0 },
    ]);
  });

  it('handles empty input', () => {
    const stats = computeStats([], [], { providers: {} }, 'UTC');
    expect(stats.totals.all).toBe(0);
    expect(stats.byDay).toEqual([]);
  });

  it('skips a provider entry that has no totals object', () => {
    const state = {
      providers: {
        groq: validGroq,
        partial: { cooldownUntil: null },
      },
    } as unknown as ProviderStateFile;
    expect(computeStats([], [], state, 'UTC').providers.map((p) => p.provider)).toEqual(['groq']);
  });

  it('skips provider entries that are null, primitives, arrays, or have a non-object totals', () => {
    const state = {
      providers: {
        groq: validGroq,
        nothing: null,
        text: 'oops',
        list: [],
        badTotals: { cooldownUntil: null, totals: 'x' },
      },
    } as unknown as ProviderStateFile;
    expect(computeStats([], [], state, 'UTC').providers.map((p) => p.provider)).toEqual(['groq']);
  });

  it('counts a provider total that is not a finite number as 0, so the page never shows undefined or [object Object]', () => {
    const state = {
      providers: {
        groq: validGroq,
        broken: { cooldownUntil: null, totals: { calls: 'x', successes: undefined, rateLimits: null, failures: { n: 1 } } },
        unbounded: { cooldownUntil: null, totals: { calls: Infinity, successes: Number.NaN, rateLimits: -Infinity, failures: 2 } },
      },
    } as unknown as ProviderStateFile;
    expect(computeStats([], [], state, 'UTC').providers).toEqual([
      { provider: 'groq', cooldownUntil: null, calls: 1, successes: 1, rateLimits: 0, failures: 0 },
      { provider: 'broken', cooldownUntil: null, calls: 0, successes: 0, rateLimits: 0, failures: 0 },
      { provider: 'unbounded', cooldownUntil: null, calls: 0, successes: 0, rateLimits: 0, failures: 2 },
    ]);
  });

  it('counts a provider named like an inherited key', () => {
    const named: QaRecord[] = [
      { applicationId: 'naukri:9', runId: 'run-1', question: { key: 'd', text: 'Q', type: 'text', required: true }, answer: { text: 'w', source: 'ai', provider: 'constructor' }, at: '2026-10-25T11:00:00Z' },
    ];
    const stats = computeStats([], named, { providers: {} }, 'UTC');
    expect(stats.byProvider['constructor']).toBe(1);
    expect(Object.keys(stats.byProvider)).toEqual(['constructor']);
  });

  it('does not throw on a timestamp that does not parse', () => {
    const malformed = [rec('11', 'applied', 'not-a-date')];
    expect(computeStats(malformed, [], { providers: {} }, 'UTC').totals.all).toBe(1);
    expect(() => filterApplications(malformed, { from: '2026-10-25' }, 'UTC')).not.toThrow();
  });
});

describe('local calendar days', () => {
  // 19:00 UTC on 24 October is 00:30 on 25 October in India.
  const lateNight = [rec('10', 'applied', '2026-10-24T19:00:00.000Z')];

  it('buckets and filters by the given time zone', () => {
    expect(computeStats(lateNight, [], { providers: {} }, 'Asia/Kolkata').byDay).toEqual([{ day: '2026-10-25', applied: 1, skipped: 0, failed: 0 }]);
    expect(filterApplications(lateNight, { from: '2026-10-25' }, 'Asia/Kolkata').map((r) => r.job.id)).toEqual(['10']);
    expect(filterApplications(lateNight, { from: '2026-10-25' }, 'UTC')).toEqual([]);
  });
});

describe('runSummaries', () => {
  it('groups by run id, newest first, with the earliest start per run', () => {
    expect(runSummaries(records)).toEqual([
      { runId: 'run-2', startedAt: '2026-10-25T08:00:00.000Z', dryRun: true, applied: 1, skipped: 2, failed: 0 },
      { runId: 'run-1', startedAt: '2026-10-24T09:00:00.000Z', dryRun: false, applied: 1, skipped: 0, failed: 1 },
      { runId: 'run-0', startedAt: '2026-10-23T15:00:00.000Z', dryRun: false, applied: 1, skipped: 0, failed: 0 },
    ]);
  });
});
