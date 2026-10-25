import { describe, expect, it } from 'vitest';
import { extractJson, matchesDateFormat, parseAnswer } from '../../../src/ai/parse-answer';
import type { Question } from '../../../src/core/types';

const single: Question = { key: 'k', text: 'Notice?', type: 'single', options: ['Immediate', '30 days', '60 days'], required: true };
const multi: Question = { ...single, type: 'multi' };
const text: Question = { key: 'k', text: 'Why?', type: 'text', required: true };
const num: Question = { key: 'k', text: 'Years?', type: 'number', required: true };
const date: Question = { key: 'k', text: 'When?', type: 'date', required: true, dateFormat: 'DD/MM/YYYY' };

describe('extractJson', () => {
  it('handles fences and surrounding prose', () => {
    expect(extractJson('```json\n{"a":1}\n```')).toEqual({ a: 1 });
    expect(extractJson('Sure! {"a":1} hope that helps')).toEqual({ a: 1 });
    expect(extractJson('no json here')).toBeUndefined();
  });
});

describe('matchesDateFormat', () => {
  it('turns D, M, Y into digits and escapes separators', () => {
    expect(matchesDateFormat('25/10/2026', 'DD/MM/YYYY')).toBe(true);
    expect(matchesDateFormat('2026-10-25', 'DD/MM/YYYY')).toBe(false);
    expect(matchesDateFormat('2026-10-25', 'YYYY-MM-DD')).toBe(true);
  });
});

describe('parseAnswer', () => {
  it('accepts a valid single choice', () => {
    expect(parseAnswer('{"optionIndexes":[1],"confidence":0.9}', single)).toEqual({ ok: true, optionIndexes: [1], confidence: 0.9 });
  });

  it('rejects out of range, wrong count, and non-integer indexes', () => {
    expect(parseAnswer('{"optionIndexes":[3],"confidence":0.9}', single)).toMatchObject({ ok: false, problem: expect.stringContaining('between 0 and 2') });
    expect(parseAnswer('{"optionIndexes":[0,1],"confidence":0.9}', single)).toMatchObject({ ok: false, problem: expect.stringContaining('exactly one') });
    expect(parseAnswer('{"optionIndexes":[],"confidence":0.9}', multi)).toMatchObject({ ok: false, problem: expect.stringContaining('at least one') });
    expect(parseAnswer('{"optionIndexes":["1"],"confidence":0.9}', single)).toMatchObject({ ok: false, problem: expect.stringContaining('integers') });
  });

  it('deduplicates multi indexes', () => {
    expect(parseAnswer('{"optionIndexes":[0,2,0],"confidence":0.7}', multi)).toEqual({ ok: true, optionIndexes: [0, 2], confidence: 0.7 });
  });

  it('requires a confidence between 0 and 1', () => {
    expect(parseAnswer('{"optionIndexes":[1]}', single)).toMatchObject({ ok: false, problem: expect.stringContaining('confidence') });
    expect(parseAnswer('{"optionIndexes":[1],"confidence":2}', single)).toMatchObject({ ok: false });
  });

  it('accepts and trims text, rejects empty or too long text', () => {
    expect(parseAnswer('{"text":"  I like the stack. ","confidence":0.8}', text)).toEqual({ ok: true, text: 'I like the stack.', confidence: 0.8 });
    expect(parseAnswer('{"text":"","confidence":0.8}', text)).toMatchObject({ ok: false, problem: expect.stringContaining('non-empty') });
    expect(parseAnswer(`{"text":"${'x'.repeat(501)}","confidence":0.8}`, text)).toMatchObject({ ok: false, problem: expect.stringContaining('500') });
  });

  it('validates numbers and dates', () => {
    expect(parseAnswer('{"text":"2","confidence":0.8}', num)).toEqual({ ok: true, text: '2', confidence: 0.8 });
    expect(parseAnswer('{"text":"2 years","confidence":0.8}', num)).toMatchObject({ ok: false, problem: expect.stringContaining('number') });
    expect(parseAnswer('{"text":"25/10/2026","confidence":0.8}', date)).toEqual({ ok: true, text: '25/10/2026', confidence: 0.8 });
    expect(parseAnswer('{"text":"Oct 25","confidence":0.8}', date)).toMatchObject({ ok: false, problem: expect.stringContaining('DD/MM/YYYY') });
  });

  it('rejects non-JSON', () => {
    expect(parseAnswer('I think option 1', single)).toMatchObject({ ok: false, problem: expect.stringContaining('JSON') });
  });
});
