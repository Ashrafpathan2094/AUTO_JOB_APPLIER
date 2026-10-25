import { describe, expect, it } from 'vitest';
import { buildAnswerer } from '../../../src/commands/apply';
import { createLogger } from '../../../src/core/logger';
import { questionKey } from '../../../src/core/question-key';
import type { Answer, AnswerResult, JobRef, Question, QuestionAnswerer, QuestionType } from '../../../src/core/types';

const job: JobRef = { portal: 'naukri', id: '1', title: 'Dev', company: 'Co', url: 'https://www.naukri.com/job-listings-dev-co-1' };

function question(type: QuestionType, options?: string[]): Question {
  return { key: questionKey('Pick one', type, options), text: 'Pick one', type, options, required: true };
}

/** Stand-ins for the answer tiers and the cache, plus what they were asked and told to remember. */
function setup(result: AnswerResult = { kind: 'unanswered' }) {
  const asked: Question[] = [];
  const remembered: Array<{ question: Question; answer: Answer }> = [];
  const warnings: string[] = [];
  const service: QuestionAnswerer = async (q) => {
    asked.push(q);
    return result;
  };
  const warn = (...args: unknown[]) => void warnings.push(args.map(String).join(' '));
  const log = createLogger('debug', { debug() {}, info() {}, warn, error() {} });
  const answer = buildAnswerer(service, { remember: (q, a) => void remembered.push({ question: q, answer: a }) }, log);
  return { answer, asked, remembered, warnings };
}

describe('buildAnswerer', () => {
  it.each<[QuestionType, string[] | undefined]>([
    ['single', undefined],
    ['single', []],
    ['multi', undefined],
    ['multi', []],
    ['select', undefined],
    ['select', []],
  ])('reports a %s question with options %j as unanswered, without asking the tiers', async (type, options) => {
    const { answer, asked, remembered, warnings } = setup({ kind: 'answer', answer: { optionIndexes: [0], source: 'ai' } });
    expect(await answer(question(type, options), { job })).toEqual({ kind: 'unanswered' });
    expect(asked).toEqual([]);
    expect(remembered).toEqual([]);
    expect(warnings.join('\n')).toContain('Pick one');
  });

  it('asks the tiers about a choice question that has options and remembers the answer it gets', async () => {
    const given: AnswerResult = { kind: 'answer', answer: { optionIndexes: [1], source: 'ai', provider: 'groq', confidence: 0.9 } };
    const { answer, asked, remembered } = setup(given);
    const q = question('single', ['Yes', 'No']);
    expect(await answer(q, { job })).toBe(given);
    expect(asked).toEqual([q]);
    expect(remembered).toEqual([{ question: q, answer: given.answer }]);
  });

  it.each<AnswerResult>([{ kind: 'skip_job' }, { kind: 'stop_run' }, { kind: 'unanswered' }])(
    'passes a %j result through without remembering anything',
    async (result) => {
      const { answer, asked, remembered } = setup(result);
      expect(await answer(question('text'), { job })).toEqual(result);
      expect(asked).toHaveLength(1);
      expect(remembered).toEqual([]);
    },
  );

  it.each<QuestionType>(['text', 'number', 'date'])('does not treat a %s question without options as unfillable', async (type) => {
    const { answer, asked } = setup({ kind: 'answer', answer: { text: '5', source: 'rule' } });
    expect(await answer(question(type), { job })).toEqual({ kind: 'answer', answer: { text: '5', source: 'rule' } });
    expect(asked).toHaveLength(1);
  });
});
