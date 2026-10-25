import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { ApplicationStore } from '../../../src/storage/application-store';
import type { ApplicationRecord } from '../../../src/core/types';

let dir: string;
beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), 'jaa-apps-'));
});
afterEach(async () => {
  await rm(dir, { recursive: true, force: true });
});

function record(id: string, status: ApplicationRecord['status']): ApplicationRecord {
  return {
    id: `naukri:${id}`,
    runId: 'run-1',
    portal: 'naukri',
    job: { portal: 'naukri', id, title: 'Dev', company: 'Co', url: `https://example.com/${id}` },
    status,
    questionsAsked: 0,
    dryRun: false,
    startedAt: '2026-10-25T10:00:00.000Z',
    finishedAt: '2026-10-25T10:00:05.000Z',
  };
}

describe('ApplicationStore', () => {
  it('round-trips records', async () => {
    const store = new ApplicationStore(join(dir, 'applications.jsonl'));
    await store.append(record('1', 'applied'));
    await store.append(record('2', 'failed'));
    const all = await store.readAll();
    expect(all.map((r) => r.id)).toEqual(['naukri:1', 'naukri:2']);
  });

  it('indexes only applied job ids for the given portal', async () => {
    const store = new ApplicationStore(join(dir, 'applications.jsonl'));
    await store.append(record('1', 'applied'));
    await store.append(record('2', 'skipped'));
    await store.append(record('3', 'failed'));
    await store.append({ ...record('4', 'applied'), portal: 'indeed' });
    expect(await store.appliedIds('naukri')).toEqual(new Set(['1']));
    expect(await store.appliedIds('indeed')).toEqual(new Set(['4']));
  });

  it('also indexes failures whose outcome is unknown after the Apply click, so they are not tried again', async () => {
    const store = new ApplicationStore(join(dir, 'applications.jsonl'));
    await store.append({ ...record('1', 'failed'), submitAttempted: true });
    await store.append(record('2', 'failed'));
    await store.append({ ...record('3', 'skipped'), submitAttempted: true });
    await store.append({ ...record('4', 'failed'), submitAttempted: true, portal: 'indeed' });
    expect(await store.appliedIds('naukri')).toEqual(new Set(['1']));
  });
});
