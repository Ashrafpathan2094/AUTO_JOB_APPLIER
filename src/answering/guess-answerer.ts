import { CHOICE_TYPES, type AnswerContext, type AnswerResult, type Question } from '../core/types';
import type { Answerer } from './types';

/** What a text box gets when nothing else can answer its question. */
export const GUESS_TEXT = 'Yes';

/** The date format a date widget is filled in when the read gave none. */
const DEFAULT_DATE_FORMAT = 'DD/MM/YYYY';

/** A question asked as yes or no ("Are you okay with a 2 year bond?"), which gets "Yes" even when its box looks numeric. */
const YES_NO_QUESTION = /^\s*(are|is|was|were|do|does|did|have|has|had|will|would|can|could|shall|should)\b/i;

/** A date in a widget's format, such as DD/MM/YYYY or YYYY-MM-DD. */
export function formatDate(date: Date, format: string): string {
  const day = String(date.getDate()).padStart(2, '0');
  const month = String(date.getMonth() + 1).padStart(2, '0');
  return format.replace(/yyyy/i, String(date.getFullYear())).replace(/mm/i, month).replace(/dd/i, day);
}

/**
 * The last answer tier, used instead of asking at the terminal (GUESS_UNKNOWN_ANSWERS): it answers every question the
 * rules, the answer cache, and the AI could not. A choice gets one option picked at random, a text box "Yes", a number box
 * the profile's total years of experience (or "Yes" when the question is a yes-or-no question), and a date box today's
 * date. Its answers carry the source `guess`, so they are never replayed from the cache and the dashboard marks them.
 */
export class GuessAnswerer implements Answerer {
  readonly name = 'guess';

  constructor(
    private readonly totalYears: number,
    private readonly random: () => number = Math.random,
    private readonly now: () => Date = () => new Date(),
  ) {}

  async answer(question: Question, _context: AnswerContext): Promise<AnswerResult | undefined> {
    // An optional question is never guessed: left empty, it costs nothing, while a random answer could count against the person.
    if (!question.required) return undefined;
    if (CHOICE_TYPES.has(question.type)) {
      const count = question.options?.length ?? 0;
      if (count === 0) return undefined;
      const index = Math.min(count - 1, Math.floor(this.random() * count));
      return { kind: 'answer', answer: { optionIndexes: [index], source: 'guess' } };
    }
    if (question.type === 'date') {
      return { kind: 'answer', answer: { text: formatDate(this.now(), question.dateFormat ?? DEFAULT_DATE_FORMAT), source: 'guess' } };
    }
    if (question.type === 'number' && !YES_NO_QUESTION.test(question.text)) {
      return { kind: 'answer', answer: { text: String(Math.max(0, Math.floor(this.totalYears))), source: 'guess' } };
    }
    return { kind: 'answer', answer: { text: GUESS_TEXT, source: 'guess' } };
  }
}
