import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { QaStore } from '../../../src/storage/qa-store';
import type { Answer, QaRecord, Question } from '../../../src/core/types';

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

  it('ignores a rejected answer and keeps the earlier accepted one', async () => {
    const store = new QaStore(join(dir, 'qa-log.jsonl'));
    await store.append(qa('naukri:1', 'k1', { text: 'accepted', source: 'human' }, '2026-10-25T10:00:00Z'));
    await store.append({ ...qa('naukri:2', 'k1', { text: 'turned down', source: 'ai', confidence: 0.9 }, '2026-10-25T10:01:00Z'), rejected: true });
    await store.append({ ...qa('naukri:2', 'k2', { text: 'turned down', source: 'rule' }, '2026-10-25T10:01:00Z'), rejected: true });
    const latest = await store.latestByKey();
    expect(latest.get('k1')?.answer.text).toBe('accepted');
    expect(latest.has('k2')).toBe(false);
  });

  it('drops the cached answer once a replay of it is rejected, so a later run asks again', async () => {
    const store = new QaStore(join(dir, 'qa-log.jsonl'));
    await store.append(qa('naukri:1', 'k1', { text: '30 days', source: 'ai', confidence: 0.9 }, '2026-10-25T10:00:00Z'));
    await store.append({ ...qa('naukri:2', 'k1', { text: '30 days', source: 'cache' }, '2026-10-25T10:01:00Z'), rejected: true });
    expect((await store.latestByKey()).has('k1')).toBe(false);
  });

  it('compares a rejected choice with the cached one by option text, whatever the option order', async () => {
    const store = new QaStore(join(dir, 'qa-log.jsonl'));
    const notice: Question = { key: 'k3', text: 'Notice?', type: 'single', options: ['Immediate', '30 days'], required: true };
    const reordered: Question = { ...notice, options: ['30 days', 'Immediate'] };
    const record = (question: Question, optionIndexes: number[], source: Answer['source'], at: string): QaRecord => ({
      applicationId: 'naukri:1',
      runId: 'run-1',
      question,
      answer: { optionIndexes, source },
      at,
    });
    await store.append(record(notice, [1], 'human', '2026-10-25T10:00:00Z'));
    // A different option was turned down, so the cached "30 days" stays.
    await store.append({ ...record(reordered, [1], 'ai', '2026-10-25T10:01:00Z'), rejected: true });
    expect((await store.latestByKey()).get('k3')?.answer.optionIndexes).toEqual([1]);
    // "30 days", listed first this time, was turned down: the cached answer goes.
    await store.append({ ...record(reordered, [0], 'cache', '2026-10-25T10:02:00Z'), rejected: true });
    expect((await store.latestByKey()).has('k3')).toBe(false);
  });

  it('breaks equal timestamps in favour of the later record in the file', async () => {
    const store = new QaStore(join(dir, 'qa-log.jsonl'));
    await store.append(qa('naukri:1', 'k1', { text: 'first', source: 'rule' }, '2026-10-25T10:00:00Z'));
    await store.append(qa('naukri:2', 'k1', { text: 'second', source: 'rule' }, '2026-10-25T10:00:00Z'));
    expect((await store.latestByKey()).get('k1')?.answer.text).toBe('second');
  });
});
