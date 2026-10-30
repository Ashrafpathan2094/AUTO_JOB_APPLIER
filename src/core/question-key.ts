import { createHash } from 'node:crypto';
import type { Answer, Question, QuestionType } from './types';

export function normalizeText(text: string): string {
  return text.toLowerCase().replace(/\s+/g, ' ').trim();
}

/**
 * What an answer says, whatever the option order: the chosen option texts for a choice question, the text otherwise. Two
 * answers to one question key compare equal this way even when the drawer listed the options in another order.
 */
export function answerFingerprint(question: Pick<Question, 'options'>, answer: Pick<Answer, 'optionIndexes' | 'text'>): string {
  if (answer.optionIndexes) {
    return JSON.stringify(answer.optionIndexes.map((index) => normalizeText(question.options?.[index] ?? '')).sort());
  }
  return JSON.stringify(normalizeText(answer.text ?? ''));
}

export function questionKey(text: string, type: QuestionType, options?: string[]): string {
  const normalizedOptions = (options ?? []).map(normalizeText).sort();
  const payload = JSON.stringify([normalizeText(text), type, normalizedOptions]);
  // SHA-1 is a non-security fingerprint for a local cache key, so its collision weaknesses do not matter here.
  return createHash('sha1').update(payload).digest('hex');
}
