import { speaksAboutTheCandidate } from '../ai/parse-answer';
import { TYPED_ANSWER_STYLE } from '../ai/prompt';
import { answerFingerprint, normalizeText, siblingKey } from '../core/question-key';
import { CHOICE_TYPES, type Answer, type AnswerContext, type AnswerResult, type QaRecord, type Question } from '../core/types';
import type { Answerer } from './types';

/** What a text answer must look like to serve a number box. */
const PLAIN_NUMBER = /^\d+(\.\d+)?$/;

/** A saved answer of at most this many words is short already: written again, it could only come to say something else. */
const SHORT_ALREADY_WORDS = 6;

/** A typed answer the AI wrote, as saved: the answers the rules for typed answers are for. */
const typedByAi = (record: QaRecord): boolean => record.answer.source === 'ai' && record.question.type === 'text';

/**
 * A typed answer the AI wrote under older rules than today's (TYPED_ANSWER_RULES in src/ai/prompt.ts), and long enough that
 * today's would have it shorter; an answer longer than today's replies may be is always one. The cache asks the AI for it
 * again before handing it back (see `rewriteWith`).
 */
function writtenUnderOlderRules(record: QaRecord): boolean {
  if (!typedByAi(record) || record.answer.style === TYPED_ANSWER_STYLE) return false;
  return (record.answer.text ?? '').trim().split(/\s+/).length > SHORT_ALREADY_WORDS;
}

/** Writes the answer to a question again: an answer the AI is sure of, or nothing (AiAnswerer.sure). */
export type RewriteAnswer = (question: Question, context: AnswerContext) => Promise<AnswerResult | undefined>;

export class CacheAnswerer implements Answerer {
  readonly name = 'cache';
  private rewrite?: RewriteAnswer;
  /** The questions whose saved answer the AI was asked for again in this run: once a run is enough. */
  private readonly askedAgain = new Set<string>();

  /**
   * `flagged` holds, by question key, what the answers the owner flagged as wrong said (see `flaggedContents`). An answer
   * that says the same is never remembered, so an AI that gives the same wrong answer again does not put it back.
   */
  constructor(
    private readonly latestByKey: Map<string, QaRecord>,
    private readonly minConfidence: number,
    private readonly flagged: ReadonlyMap<string, ReadonlySet<string>> = new Map(),
  ) {}

  /**
   * Has each saved typed answer that was written under older rules asked for again when its question comes up, once a run:
   * `rewrite` is asked, and the answer it gives takes the saved answer's place from then on. When it gives none (no provider
   * answers, or the AI is not sure), the saved answer is handed back as before, so asking again never costs an answer, and
   * the next run asks once more. The saved answer to an optional question stays: the AI is never asked an optional question.
   * Without this, as with no AI provider, every saved answer is handed back as it is.
   */
  rewriteWith(rewrite: RewriteAnswer): void {
    this.rewrite = rewrite;
  }

  remember(question: Question, answer: Answer): void {
    if (answer.source === 'cache') return;
    if (this.flagged.get(question.key)?.has(answerFingerprint(question, answer))) return;
    this.latestByKey.set(question.key, {
      applicationId: '',
      runId: '',
      question,
      answer,
      at: new Date().toISOString(),
    });
  }

  /**
   * Drops the answer held for a question, under its own key and under the other type's key of the same wording (see
   * `otherTypeMatch`), so the question goes to the other tiers again: the portal rejected it.
   */
  forget(question: Question): void {
    this.latestByKey.delete(question.key);
    const sibling = siblingKey(question);
    if (sibling !== undefined) this.latestByKey.delete(sibling);
  }

  /**
   * A saved answer to the same wording under the other of the number and text types. Naukri guesses a number box from the
   * question's words while Indeed's inputs say their own type, so one question can be `text` on one site and `number` on
   * the other. A text answer serves a number box only when it is a plain number, and an answer the owner flagged as wrong
   * for this question is refused whichever key it comes through.
   */
  private otherTypeMatch(question: Question): QaRecord | undefined {
    const sibling = siblingKey(question);
    if (sibling === undefined) return undefined;
    const previous = this.latestByKey.get(sibling);
    if (!previous) return undefined;
    if (question.type === 'number' && !PLAIN_NUMBER.test((previous.answer.text ?? '').trim())) return undefined;
    if (this.flagged.get(question.key)?.has(answerFingerprint(question, previous.answer))) return undefined;
    return previous;
  }

  async answer(question: Question, context: AnswerContext): Promise<AnswerResult | undefined> {
    const previous = this.latestByKey.get(question.key) ?? this.otherTypeMatch(question);
    if (!previous) return undefined;
    // The site has just refused this very answer: the next tier is asked instead.
    if (context.rejected && answerFingerprint(question, context.rejected) === answerFingerprint(previous.question, previous.answer)) return undefined;
    const { source, confidence } = previous.answer;
    const eligible = source === 'rule' || source === 'human' || (source === 'ai' && (confidence ?? 0) >= this.minConfidence);
    if (!eligible) return undefined;

    if (CHOICE_TYPES.has(question.type)) {
      const previousOptions = previous.question.options ?? [];
      const options = question.options ?? [];
      const chosenTexts = (previous.answer.optionIndexes ?? []).map((i) => normalizeText(previousOptions[i] ?? ''));
      const indexes = chosenTexts.map((text) => options.findIndex((option) => normalizeText(option) === text));
      if (chosenTexts.length === 0 || chosenTexts.some((t) => !t) || indexes.some((i) => i < 0)) return undefined;
      return { kind: 'answer', answer: { optionIndexes: indexes, source: 'cache' } };
    }

    if (!previous.answer.text) return undefined;
    if (typedByAi(previous)) {
      // An answer about the candidate instead of by them ("The candidate's resume does not specify...") is never handed back.
      if (speaksAboutTheCandidate(previous.answer.text)) return undefined;
      if (this.rewrite && question.required && writtenUnderOlderRules(previous) && !this.askedAgain.has(question.key)) {
        this.askedAgain.add(question.key);
        const fresh = await this.rewrite(question, context);
        if (fresh?.kind === 'answer') return fresh;
      }
    }
    // Handed back as it was saved, character for character: an answer a site refuses is matched to its saved one by its text.
    return { kind: 'answer', answer: { text: previous.answer.text, source: 'cache' } };
  }
}
