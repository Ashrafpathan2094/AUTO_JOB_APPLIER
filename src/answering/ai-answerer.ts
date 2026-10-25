import { parseAnswer, type ParsedAnswer } from '../ai/parse-answer';
import { buildCorrection, buildMessages } from '../ai/prompt';
import { AllProvidersExhausted, type ChatMessage, type ChatResult } from '../ai/types';
import type { Logger } from '../core/logger';
import type { AnswerContext, AnswerResult, Question } from '../core/types';
import type { Answerer } from './types';

export interface ChainLike {
  complete(messages: ChatMessage[], options?: { exclude?: string[] }): Promise<ChatResult>;
  completeWith(providerName: string, messages: ChatMessage[]): Promise<ChatResult>;
}

const MAX_PROVIDERS_PER_QUESTION = 2;

export class AiAnswerer implements Answerer {
  readonly name = 'ai';
  private warnedExhausted = false;

  constructor(
    private readonly chain: ChainLike,
    private readonly profileYaml: string,
    private readonly minConfidence: number,
    private readonly log?: Logger,
  ) {}

  async answer(question: Question, context: AnswerContext): Promise<AnswerResult | undefined> {
    const messages = buildMessages({ profileYaml: this.profileYaml, job: context.job, question });
    const exclude: string[] = [];

    for (let attempt = 0; attempt < MAX_PROVIDERS_PER_QUESTION; attempt += 1) {
      let first: ChatResult;
      try {
        first = await this.chain.complete(messages, { exclude: [...exclude] });
      } catch (err) {
        if (err instanceof AllProvidersExhausted) {
          // Only an empty exclude list means every provider is unavailable. After a failed correction, the
          // exclusions alone can leave nothing to try, which says nothing about the other providers.
          if (exclude.length > 0) {
            this.log?.debug(`ai: no other provider could answer this question (excluded: ${exclude.join(', ')}): ${err.message}`);
          } else if (!this.warnedExhausted) {
            this.log?.warn(`ai: every provider is unavailable, questions will fall through: ${err.message}`);
            this.warnedExhausted = true;
          }
          return undefined;
        }
        throw err;
      }

      const parsed = parseAnswer(first.text, question);
      if (parsed.ok) return this.toResult(parsed, first);
      this.log?.debug(`ai: ${first.provider} gave an invalid reply (${parsed.problem}), asking it to correct`);

      try {
        const retry = await this.chain.completeWith(first.provider, [...messages, ...buildCorrection(first.text, parsed.problem)]);
        const reparsed = parseAnswer(retry.text, question);
        if (reparsed.ok) return this.toResult(reparsed, retry);
        this.log?.debug(`ai: ${first.provider} correction was still invalid (${reparsed.problem})`);
      } catch (err) {
        this.log?.debug(`ai: ${first.provider} correction failed: ${err instanceof Error ? err.message : String(err)}`);
      }
      exclude.push(first.provider);
    }
    return undefined;
  }

  private toResult(parsed: Extract<ParsedAnswer, { ok: true }>, result: ChatResult): AnswerResult | undefined {
    if (parsed.confidence < this.minConfidence) {
      this.log?.info(`ai: ${result.provider} answered with confidence ${parsed.confidence}, below ${this.minConfidence}`);
      return undefined;
    }
    return {
      kind: 'answer',
      answer: {
        optionIndexes: parsed.optionIndexes,
        text: parsed.text,
        source: 'ai',
        provider: result.provider,
        model: result.model,
        confidence: parsed.confidence,
      },
    };
  }
}
