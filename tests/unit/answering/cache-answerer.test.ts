import { describe, expect, it } from 'vitest';
import { CacheAnswerer } from '../../../src/answering/cache-answerer';
import type { Answer, QaRecord, Question } from '../../../src/core/types';

const context = { job: { portal: 'naukri' as const, id: '1', title: 'Dev', company: 'Co', url: 'https://x' } };

function record(question: Question, answer: Answer): QaRecord {
  return { applicationId: 'naukri:0', runId: 'r', question, answer, at: '2026-10-25T10:00:00Z' };
}

const choice: Question = { key: 'k1', text: 'Notice?', type: 'single', options: ['Immediate', '30 days'], required: true };
const text: Question = { key: 'k2', text: 'Why?', type: 'text', required: true };

describe('CacheAnswerer', () => {
  it('reuses rule and human answers and marks them as cache', async () => {
    const cache = new Map([[text.key, record(text, { text: 'Because', source: 'human' })]]);
    expect(await new CacheAnswerer(cache, 0.6).answer(text, context)).toEqual({ kind: 'answer', answer: { text: 'Because', source: 'cache' } });
  });

  it('reuses ai answers only at or above the minimum confidence', async () => {
    const low = new Map([[text.key, record(text, { text: 'Meh', source: 'ai', confidence: 0.5 })]]);
    const high = new Map([[text.key, record(text, { text: 'Sure', source: 'ai', confidence: 0.6 })]]);
    expect(await new CacheAnswerer(low, 0.6).answer(text, context)).toBeUndefined();
    expect(await new CacheAnswerer(high, 0.6).answer(text, context)).toMatchObject({ kind: 'answer' });
  });

  it('remaps option indexes by option text when the order differs', async () => {
    const cache = new Map([[choice.key, record(choice, { optionIndexes: [1], source: 'rule' })]]);
    const reordered: Question = { ...choice, options: ['30 days', 'Immediate'] };
    expect(await new CacheAnswerer(cache, 0.6).answer(reordered, context)).toEqual({ kind: 'answer', answer: { optionIndexes: [0], source: 'cache' } });
  });

  it('falls through when the cached option text is missing or the key is unknown', async () => {
    const cache = new Map([[choice.key, record(choice, { optionIndexes: [1], source: 'rule' })]]);
    const different: Question = { ...choice, options: ['Immediate', '45 days'] };
    expect(await new CacheAnswerer(cache, 0.6).answer(different, context)).toBeUndefined();
    expect(await new CacheAnswerer(new Map(), 0.6).answer(choice, context)).toBeUndefined();
  });

  it('falls through when a cached index is out of range and would map to a blank option', async () => {
    const cache = new Map([[choice.key, record(choice, { optionIndexes: [5], source: 'rule' })]]);
    const withBlank: Question = { ...choice, options: ['', 'A', 'B'] };
    expect(await new CacheAnswerer(cache, 0.6).answer(withBlank, context)).toBeUndefined();
  });

  it('forgets an answer, so the question goes to the other tiers again', async () => {
    const answerer = new CacheAnswerer(new Map([[text.key, record(text, { text: 'Because', source: 'human' })]]), 0.6);
    answerer.forget(text.key);
    expect(await answerer.answer(text, context)).toBeUndefined();
    expect(() => answerer.forget('never-seen')).not.toThrow();
  });

  it('remembers answers given during the run', async () => {
    const answerer = new CacheAnswerer(new Map(), 0.6);
    expect(await answerer.answer(text, context)).toBeUndefined();
    answerer.remember(text, { text: 'Because', source: 'ai', confidence: 0.9 });
    expect(await answerer.answer(text, context)).toEqual({ kind: 'answer', answer: { text: 'Because', source: 'cache' } });
    answerer.remember(text, { text: 'ignored', source: 'cache' });
    expect(await answerer.answer(text, context)).toEqual({ kind: 'answer', answer: { text: 'Because', source: 'cache' } });
  });
});
