import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { QaStore } from '../../../src/storage/qa-store';
import type { Answer, QaRecord } from '../../../src/core/types';

let dir: string;
beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), 'jaa-qa-'));
});
afterEach(async () => {
  await rm(dir, { recursive: true, force: true });
});

function qa(applicationId: string, key: string, answer: Answer, at: string): QaRecord {
  return {
    applicationId,
    runId: 'run-1',
    question: { key, text: 'Q?', type: 'text', required: true },
    answer,
    at,
  };
}

describe('QaStore', () => {
  it('filters by application', async () => {
    const store = new QaStore(join(dir, 'qa-log.jsonl'));
    await store.append(qa('naukri:1', 'k1', { text: 'a', source: 'rule' }, '2026-10-25T10:00:00Z'));
    await store.append(qa('naukri:2', 'k1', { text: 'b', source: 'rule' }, '2026-10-25T10:01:00Z'));
    expect((await store.forApplication('naukri:2')).map((r) => r.answer.text)).toEqual(['b']);
  });

  it('keeps the latest record per key and ignores cache-sourced records', async () => {
    const store = new QaStore(join(dir, 'qa-log.jsonl'));
    await store.append(qa('naukri:1', 'k1', { text: 'old', source: 'ai', confidence: 0.9 }, '2026-10-25T10:00:00Z'));
    await store.append(qa('naukri:2', 'k1', { text: 'new', source: 'human' }, '2026-10-25T10:01:00Z'));
    await store.append(qa('naukri:3', 'k1', { text: 'new', source: 'cache' }, '2026-10-25T10:02:00Z'));
    await store.append(qa('naukri:3', 'k2', { text: 'x', source: 'rule' }, '2026-10-25T10:02:00Z'));
    const latest = await store.latestByKey();
    expect(latest.get('k1')?.answer).toEqual({ text: 'new', source: 'human' });
    expect(latest.get('k2')?.answer.text).toBe('x');
  });

  it('prefers the later timestamp when precisions differ', async () => {
    const store = new QaStore(join(dir, 'qa-log.jsonl'));
    await store.append(qa('naukri:1', 'k1', { text: 'older', source: 'rule' }, '2026-10-25T10:00:00Z'));
    await store.append(qa('naukri:2', 'k1', { text: 'newer', source: 'rule' }, '2026-10-25T10:00:00.500Z'));
    expect((await store.latestByKey()).get('k1')?.answer.text).toBe('newer');
  });

  it('keeps the newest record when appends arrive out of order', async () => {
    const store = new QaStore(join(dir, 'qa-log.jsonl'));
    await store.append(qa('naukri:2', 'k1', { text: 'newer', source: 'rule' }, '2026-10-25T10:00:00.500Z'));
    await store.append(qa('naukri:1', 'k1', { text: 'older', source: 'rule' }, '2026-10-25T10:00:00Z'));
    expect((await store.latestByKey()).get('k1')?.answer.text).toBe('newer');
  });

  it('breaks equal timestamps in favour of the later record in the file', async () => {
    const store = new QaStore(join(dir, 'qa-log.jsonl'));
    await store.append(qa('naukri:1', 'k1', { text: 'first', source: 'rule' }, '2026-10-25T10:00:00Z'));
    await store.append(qa('naukri:2', 'k1', { text: 'second', source: 'rule' }, '2026-10-25T10:00:00Z'));
    expect((await store.latestByKey()).get('k1')?.answer.text).toBe('second');
  });
});
