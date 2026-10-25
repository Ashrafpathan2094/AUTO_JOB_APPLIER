import type { Logger } from '../core/logger';
import type { QuestionAnswerer } from '../core/types';
import type { Answerer } from './types';

export class AnswerService {
  constructor(
    private readonly tiers: Answerer[],
    private readonly log?: Logger,
  ) {}

  readonly answer: QuestionAnswerer = async (question, context) => {
    for (const tier of this.tiers) {
      const result = await tier.answer(question, context);
      if (result) {
        this.log?.debug(`answered by ${tier.name}: ${question.text}`);
        return result;
      }
    }
    this.log?.warn(`no tier could answer: ${question.text}`);
    return { kind: 'unanswered' };
  };
}
