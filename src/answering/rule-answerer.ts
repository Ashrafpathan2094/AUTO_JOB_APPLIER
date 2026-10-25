import type { Profile } from '../config/profile';
import { normalizeText } from '../core/question-key';
import { CHOICE_TYPES, type AnswerContext, type AnswerResult, type Question } from '../core/types';
import type { Answerer } from './types';

function escapeRegex(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function wholeWord(value: string): RegExp {
  return new RegExp(`(^|\\W)${escapeRegex(value)}(\\W|$)`);
}

export function matchOption(options: string[], answer: string): number | undefined {
  const wanted = normalizeText(answer);
  if (!wanted) return undefined;
  const normalized = options.map(normalizeText);
  const exact = normalized.findIndex((option) => option === wanted);
  if (exact >= 0) return exact;
  const wantedWord = wholeWord(wanted);
  const contained = normalized.flatMap((option, index) =>
    option !== '' && (wantedWord.test(option) || wholeWord(option).test(wanted)) ? [index] : [],
  );
  // An answer that fits several options is ambiguous: fall through instead of guessing one.
  return contained.length === 1 ? contained[0] : undefined;
}

export class RuleAnswerer implements Answerer {
  readonly name = 'rule';
  private readonly rules: Array<{ regex: RegExp; answer: string }>;

  constructor(defaultAnswers: Profile['defaultAnswers']) {
    this.rules = defaultAnswers.map((rule) => ({ regex: new RegExp(rule.match, 'i'), answer: rule.answer }));
  }

  async answer(question: Question, _context: AnswerContext): Promise<AnswerResult | undefined> {
    for (const rule of this.rules) {
      if (!rule.regex.test(question.text)) continue;
      if (CHOICE_TYPES.has(question.type)) {
        const index = matchOption(question.options ?? [], rule.answer);
        if (index === undefined) continue;
        return { kind: 'answer', answer: { optionIndexes: [index], source: 'rule' } };
      }
      return { kind: 'answer', answer: { text: rule.answer, source: 'rule' } };
    }
    return undefined;
  }
}
