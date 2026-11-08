import type { Logger } from '../core/logger';
import type { Answer, Question, QuestionAnswerer } from '../core/types';
import type { Answerer } from './types';

const MAX_SHOWN = 100;

/** A question or an answer on one log line: whitespace squashed and the text cut to MAX_SHOWN characters. */
export function shortText(text: string): string {
  const squashed = text.replace(/\s+/g, ' ').trim();
  return squashed.length > MAX_SHOWN ? `${squashed.slice(0, MAX_SHOWN - 1)}…` : squashed;
}

/** What an answer says: the chosen option texts for a choice question, the text otherwise. */
function describeAnswer(question: Question, answer: Answer): string {
  if (answer.optionIndexes && answer.optionIndexes.length > 0) {
    return answer.optionIndexes.map((index) => `"${shortText(question.options?.[index] ?? `option ${index}`)}"`).join(', ');
  }
  return `"${shortText(answer.text ?? '')}"`;
}

/** Where an answer came from, in plain words; for an AI answer the provider, its model and its confidence. */
function describeSource(answer: Answer): string {
  switch (answer.source) {
    case 'rule':
      return 'a profile rule';
    case 'cache':
      return 'an answer saved from an earlier run';
    case 'human':
      return 'you';
    case 'guess': {
      if (answer.provider === undefined) return 'a plain guess, since no rule, saved answer, or AI could answer it';
      const model = answer.model ? ` (${answer.model})` : '';
      const confidence = answer.confidence === undefined ? '' : `, confidence ${answer.confidence}`;
      return `the best guess of ${answer.provider}${model}${confidence}, as it was not sure`;
    }
    case 'ai': {
      const model = answer.model ? ` (${answer.model})` : '';
      const confidence = answer.confidence === undefined ? '' : `, confidence ${answer.confidence}`;
      return `${answer.provider ?? 'an AI provider'}${model}${confidence}`;
    }
    default:
      return answer.source;
  }
}

export class AnswerService {
  constructor(
    private readonly tiers: Answerer[],
    private readonly log?: Logger,
  ) {}

  readonly answer: QuestionAnswerer = async (question, context) => {
    for (const tier of this.tiers) {
      const result = await tier.answer(question, context);
      if (result) {
        // One line per answered question, so a run shows where each answer came from without the debug level.
        if (result.kind === 'answer') {
          this.log?.info(`answered "${shortText(question.text)}" with ${describeAnswer(question, result.answer)}, from ${describeSource(result.answer)}`);
        } else if (result.kind === 'skip_job') {
          this.log?.info(`you chose to skip this job at "${shortText(question.text)}"`);
        } else if (result.kind === 'stop_run') {
          this.log?.info(`you chose to stop after this job at "${shortText(question.text)}"`);
        }
        return result;
      }
    }
    this.log?.warn(`no tier could answer: ${question.text}`);
    return { kind: 'unanswered' };
  };
}
