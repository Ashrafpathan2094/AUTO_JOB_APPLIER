import { answerFingerprint, normalizeText } from '../core/question-key';
import { CHOICE_TYPES, type Answer, type AnswerContext, type AnswerResult, type QaRecord, type Question } from '../core/types';
import type { Answerer } from './types';

export class CacheAnswerer implements Answerer {
  readonly name = 'cache';

  /**
   * `flagged` holds, by question key, what the answers the owner flagged as wrong said (see `flaggedContents`). An answer
   * that says the same is never remembered, so an AI that gives the same wrong answer again does not put it back.
   */
  constructor(
    private readonly latestByKey: Map<string, QaRecord>,
    private readonly minConfidence: number,
    private readonly flagged: ReadonlyMap<string, ReadonlySet<string>> = new Map(),
  ) {}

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

  /** Drops the answer held for a question key, so the question goes to the other tiers again: the portal rejected it. */
  forget(key: string): void {
    this.latestByKey.delete(key);
  }

  async answer(question: Question, _context: AnswerContext): Promise<AnswerResult | undefined> {
    const previous = this.latestByKey.get(question.key);
    if (!previous) return undefined;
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
    return { kind: 'answer', answer: { text: previous.answer.text, source: 'cache' } };
  }
}
