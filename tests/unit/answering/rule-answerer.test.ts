import { describe, expect, it } from 'vitest';
import { matchOption, RuleAnswerer } from '../../../src/answering/rule-answerer';
import type { Question } from '../../../src/core/types';

const context = { job: { portal: 'naukri' as const, id: '1', title: 'Dev', company: 'Co', url: 'https://x' } };
const rules = [
  { match: 'notice period', answer: '30 days' },
  { match: 'current (ctc|salary)', answer: '6' },
  { match: '(willing|ready) to relocate', answer: 'Yes' },
];

describe('matchOption', () => {
  it('prefers an exact match, then a whole-word containment', () => {
    expect(matchOption(['Immediate', '30 Days', '60 days'], '30 days')).toBe(1);
    expect(matchOption(['Yes, I can', 'No'], 'yes')).toBe(0);
    expect(matchOption(['Immediate', '30 days or more'], '30 days')).toBe(1);
    expect(matchOption(['30 days or more', '30 days'], '30 days')).toBe(1);
  });

  it('returns undefined when nothing matches, the match is ambiguous, or the answer is blank', () => {
    expect(matchOption(['Immediate', '30 days'], '45 days')).toBeUndefined();
    expect(matchOption(['Notice', 'None'], 'no')).toBeUndefined();
    expect(matchOption(['A'], '  ')).toBeUndefined();
    expect(matchOption(['3-6 Lakhs', '6-10 Lakhs'], '6')).toBeUndefined();
    expect(matchOption(['Less than 30 days', '30 days or more'], '30 days')).toBeUndefined();
  });

  it('ignores blank option text when matching by containment', () => {
    expect(matchOption(['', 'Yes', 'No'], 'Yes, I am willing')).toBe(1);
    expect(matchOption(['', '30 days'], '30 days.')).toBe(1);
    expect(matchOption(['  '], 'a, b')).toBeUndefined();
  });

  it('matches an answer that is contained by an option, in option order', () => {
    expect(matchOption(['Yes', 'No'], 'Yes, definitely')).toBe(0);
    expect(matchOption(['No', 'Yes'], 'Yes, definitely')).toBe(1);
  });
});

describe('RuleAnswerer', () => {
  const answerer = new RuleAnswerer(rules);

  it('answers text questions with the rule text', async () => {
    const q: Question = { key: 'k', text: 'What is your current CTC in lakhs?', type: 'number', required: true };
    expect(await answerer.answer(q, context)).toEqual({ kind: 'answer', answer: { text: '6', source: 'rule' } });
  });

  it('maps the rule text onto an option for choice questions', async () => {
    const q: Question = { key: 'k', text: 'Notice period?', type: 'single', options: ['Immediate', '15 days', '30 days'], required: true };
    expect(await answerer.answer(q, context)).toEqual({ kind: 'answer', answer: { optionIndexes: [2], source: 'rule' } });
  });

  it('falls through when a matching rule cannot be mapped to an option', async () => {
    const q: Question = { key: 'k', text: 'Notice period?', type: 'single', options: ['Immediate', '90 days'], required: true };
    expect(await answerer.answer(q, context)).toBeUndefined();
  });

  it('falls through when no rule matches', async () => {
    const q: Question = { key: 'k', text: 'Why do you want this job?', type: 'text', required: true };
    expect(await answerer.answer(q, context)).toBeUndefined();
  });

  it('uses the first matching rule when several rules match a text question', async () => {
    const ordered = new RuleAnswerer([
      { match: 'notice', answer: '30 days' },
      { match: 'period', answer: '60 days' },
    ]);
    const q: Question = { key: 'k', text: 'What is your notice period?', type: 'text', required: true };
    expect(await ordered.answer(q, context)).toEqual({ kind: 'answer', answer: { text: '30 days', source: 'rule' } });
  });

  it('tries later matching rules when the first cannot be mapped to an option', async () => {
    const ordered = new RuleAnswerer([
      { match: 'notice', answer: '45 days' },
      { match: 'period', answer: '30 days' },
    ]);
    const q: Question = { key: 'k', text: 'Notice period?', type: 'single', options: ['Immediate', '15 days', '30 days'], required: true };
    expect(await ordered.answer(q, context)).toEqual({ kind: 'answer', answer: { optionIndexes: [2], source: 'rule' } });
  });
});
