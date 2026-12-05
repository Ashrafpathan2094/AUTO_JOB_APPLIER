import { parseAnswer, type ParsedAnswer } from '../ai/parse-answer';
import { buildCorrection, buildMessages, TYPED_ANSWER_STYLE, type CandidateProfile } from '../ai/prompt';
import { AllProvidersExhausted, type ChatMessage, type ChatResult } from '../ai/types';
import type { Logger } from '../core/logger';
import type { AnswerContext, AnswerResult, Question } from '../core/types';
import type { UsagePurpose } from '../storage/ai-usage-store';
import type { Answerer } from './types';

/** What a call tells the usage log: what it is for, which job or post it is about, and whether it asks again for a refused reply. */
export interface UsageLabel {
  purpose?: UsagePurpose;
  about?: string;
  correction?: boolean;
}

export interface ChainLike {
  complete(messages: ChatMessage[], options?: { exclude?: string[] } & UsageLabel): Promise<ChatResult>;
  completeWith(providerName: string, messages: ChatMessage[], options?: UsageLabel): Promise<ChatResult>;
}

const MAX_PROVIDERS_PER_QUESTION = 2;

/**
 * What the AI is told when no provider gave a valid answer and AI_GUESS_WHEN_UNSURE is on: it must give its single best guess,
 * so the application can go on rather than the job being dropped.
 */
const BEST_GUESS =
  'You must answer this question now. If the candidate profile does not say, give your single best guess: the most plausible ' +
  'answer for this candidate and this job, in the required JSON shape, with your real confidence. Never leave it empty and never refuse.';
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
    /** `guessWhenUnsure` (AI_GUESS_WHEN_UNSURE): an unsure or missing answer becomes the AI's best guess, marked as a guess. */
    private readonly options: { guessWhenUnsure?: boolean } = {},
  ) {}

  async answer(question: Question, context: AnswerContext): Promise<AnswerResult | undefined> {
    return this.ask(question, context, this.options.guessWhenUnsure === true);
  }

  /**
   * As `answer`, but never a guess: an answer the AI is sure of, or nothing. The answer cache asks this way when it has a
   * saved answer written again (see CacheAnswerer), since a guess is no reason to drop an answer that was sure.
   */
  readonly sure = (question: Question, context: AnswerContext): Promise<AnswerResult | undefined> => this.ask(question, context, false);

  private async ask(question: Question, context: AnswerContext, guessWhenUnsure: boolean): Promise<AnswerResult | undefined> {
    // An optional question is answered from the rules and the saved answers alone: no AI call is spent on it.
    if (!question.required) return undefined;
    const messages = buildMessages({ candidate: this.candidate, job: context.job, question });
    this.log?.debug(`ai: prompt for the question (after the system prompt and the profile):\n${promptWithoutProfile(messages)}`);
    const exclude: string[] = [];
    const about = `${context.job.portal}:${context.job.id}`;

    for (let attempt = 0; attempt < MAX_PROVIDERS_PER_QUESTION; attempt += 1) {
      let first: ChatResult;
      try {
        first = await this.chain.complete(messages, { exclude: [...exclude], purpose: 'answer', about });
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
      if (parsed.ok) return this.toResult(question, parsed, first, guessWhenUnsure);
      this.log?.debug(`ai: ${first.provider} gave an invalid reply (${parsed.problem}), asking it to correct`);

      try {
        const retry = await this.chain.completeWith(first.provider, [...messages, ...buildCorrection(first.text, parsed.problem)], {
          purpose: 'answer',
          about,
          correction: true,
        });
        this.log?.debug(`ai: ${retry.provider} (${retry.model}) replied to the correction: ${shortReply(retry.text)}`);
        const reparsed = parseAnswer(retry.text, question);
        if (reparsed.ok) return this.toResult(question, reparsed, retry, guessWhenUnsure);
        this.log?.debug(`ai: ${first.provider} correction was still invalid (${reparsed.problem})`);
      } catch (err) {
        this.log?.debug(`ai: ${first.provider} correction failed: ${err instanceof Error ? err.message : String(err)}`);
      }
      exclude.push(first.provider);
    }
    return guessWhenUnsure ? this.bestGuess(messages, question, about) : undefined;
  }

  /** One more request, asking for a best guess outright; its answer, whatever its confidence, is used as a guess. */
  private async bestGuess(messages: ChatMessage[], question: Question, about: string): Promise<AnswerResult | undefined> {
    try {
      const reply = await this.chain.complete([...messages, { role: 'user', content: BEST_GUESS }], { purpose: 'guess', about });
      this.log?.debug(`ai: ${reply.provider} (${reply.model}) gave its best guess: ${shortReply(reply.text)}`);
      const parsed = parseAnswer(reply.text, question);
      if (parsed.ok) return this.guessOf(parsed, reply);
      this.log?.debug(`ai: the best guess was still invalid (${parsed.problem})`);
    } catch (err) {
      this.log?.debug(`ai: no provider could give a best guess (${err instanceof Error ? err.message : String(err)})`);
    }
    return undefined;
  }

  private toResult(question: Question, parsed: Extract<ParsedAnswer, { ok: true }>, result: ChatResult, guessWhenUnsure: boolean): AnswerResult | undefined {
    if (parsed.confidence < this.minConfidence) {
      if (guessWhenUnsure) {
        this.log?.info(`ai: ${result.provider} answered with confidence ${parsed.confidence}, below ${this.minConfidence}: its answer is used as a guess`);
        return this.guessOf(parsed, result);
      }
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
        // A typed answer says which rules it was written under, so the answer cache can tell it from one saved before them.
        ...(question.type === 'text' ? { style: TYPED_ANSWER_STYLE } : {}),
      },
    };
  }

  /**
   * The AI's answer as a guess: marked `guess`, so it is never replayed from the answer cache and the dashboard lists its
   * question under Needs a rule, with the provider and confidence kept.
   */
  private guessOf(parsed: Extract<ParsedAnswer, { ok: true }>, result: ChatResult): AnswerResult {
    return {
      kind: 'answer',
      answer: {
        optionIndexes: parsed.optionIndexes,
        text: parsed.text,
        source: 'guess',
        provider: result.provider,
        model: result.model,
        confidence: parsed.confidence,
      },
    };
  }
}
