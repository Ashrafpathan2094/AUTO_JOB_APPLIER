import type { AnswerContext, AnswerResult, Question } from '../core/types';

export interface Answerer {
  readonly name: string;
  /** Resolve to undefined when this tier has no answer, so the next tier runs. */
  answer(question: Question, context: AnswerContext): Promise<AnswerResult | undefined>;
}
