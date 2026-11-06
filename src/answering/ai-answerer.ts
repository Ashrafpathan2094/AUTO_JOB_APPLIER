import { parseAnswer, type ParsedAnswer } from '../ai/parse-answer';
import { buildCorrection, buildMessages, type CandidateProfile } from '../ai/prompt';
import { AllProvidersExhausted, type ChatMessage, type ChatResult } from '../ai/types';
import type { Logger } from '../core/logger';
import type { AnswerContext, AnswerResult, Question } from '../core/types';
import type { Answerer } from './types';

export interface ChainLike {
  complete(messages: ChatMessage[], options?: { exclude?: string[] }): Promise<ChatResult>;
  completeWith(providerName: string, messages: ChatMessage[]): Promise<ChatResult>;
}

const MAX_PROVIDERS_PER_QUESTION = 2;
/** The most of a raw reply that goes into the debug log. */
const MAX_REPLY_SHOWN = 600;

/**
 * The prompt as sent, minus the candidate profile, for the debug log: the profile is the owner's personal data and is
 * the same for every question, so the log shows the part that changes, from the job line on.
 */
function promptWithoutProfile(messages: ChatMessage[]): string {
  const user = messages.find((message) => message.role === 'user')?.content ?? '';
  const start = user.indexOf('\nJob: ');
  return start === -1 ? '(the profile is left out)' : `(the profile is left out)${user.slice(start)}`;
}

/** A raw reply on one line, cut to MAX_REPLY_SHOWN characters. */
function shortReply(text: string): string {
  const squashed = text.replace(/\s+/g, ' ').trim();
  return squashed.length > MAX_REPLY_SHOWN ? `${squashed.slice(0, MAX_REPLY_SHOWN - 1)}…` : squashed;
}

export class AiAnswerer implements Answerer {
  readonly name = 'ai';
  private warnedExhausted = false;

  constructor(
    private readonly chain: ChainLike,
    private readonly candidate: CandidateProfile,
    private readonly minConfidence: number,
    private readonly log?: Logger,
  ) {}

  async answer(question: Question, context: AnswerContext): Promise<AnswerResult | undefined> {
    // An optional question is answered from the rules and the saved answers alone: no AI call is spent on it.
    if (!question.required) return undefined;
    const messages = buildMessages({ candidate: this.candidate, job: context.job, question });
    this.log?.debug(`ai: prompt for the question (after the system prompt and the profile):\n${promptWithoutProfile(messages)}`);
    const exclude: string[] = [];

    for (let attempt = 0; attempt < MAX_PROVIDERS_PER_QUESTION; attempt += 1) {
      let first: ChatResult;
      try {
        first = await this.chain.complete(messages, { exclude: [...exclude] });
        this.log?.debug(`ai: ${first.provider} (${first.model}) replied: ${shortReply(first.text)}`);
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
        this.log?.debug(`ai: ${retry.provider} (${retry.model}) replied to the correction: ${shortReply(retry.text)}`);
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
