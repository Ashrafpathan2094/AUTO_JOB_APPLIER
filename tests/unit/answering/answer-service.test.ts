import { describe, expect, it } from 'vitest';
import { AnswerService } from '../../../src/answering/answer-service';
import type { Answerer } from '../../../src/answering/types';
import type { AnswerResult, Question } from '../../../src/core/types';

const question: Question = { key: 'k', text: 'Q?', type: 'text', required: true };
const context = { job: { portal: 'naukri' as const, id: '1', title: 'Dev', company: 'Co', url: 'https://x' } };

function tier(name: string, result: AnswerResult | undefined, calls: string[]): Answerer {
  return {
    name,
    async answer() {
      calls.push(name);
      return result;
    },
  };
}

describe('AnswerService', () => {
  it('returns the first tier that answers and stops there', async () => {
    const calls: string[] = [];
    const service = new AnswerService([
      tier('rule', undefined, calls),
      tier('cache', { kind: 'answer', answer: { text: 'cached', source: 'cache' } }, calls),
      tier('ai', { kind: 'answer', answer: { text: 'ai', source: 'ai' } }, calls),
    ]);
    expect(await service.answer(question, context)).toEqual({ kind: 'answer', answer: { text: 'cached', source: 'cache' } });
    expect(calls).toEqual(['rule', 'cache']);
  });

  it('passes through skip and stop signals', async () => {
    const service = new AnswerService([tier('human', { kind: 'stop_run' }, [])]);
    expect(await service.answer(question, context)).toEqual({ kind: 'stop_run' });
  });

  it('reports unanswered when no tier answers', async () => {
    const service = new AnswerService([tier('rule', undefined, []), tier('cache', undefined, [])]);
    expect(await service.answer(question, context)).toEqual({ kind: 'unanswered' });
  });
});
