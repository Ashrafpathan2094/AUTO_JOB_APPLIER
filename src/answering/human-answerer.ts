import { CHOICE_TYPES, type Answer, type AnswerContext, type AnswerResult, type Question } from '../core/types';
import type { Answerer } from './types';

export type PromptFn = (text: string) => Promise<string>;

export function parseHumanInput(raw: string, question: Question): Pick<Answer, 'optionIndexes' | 'text'> | undefined {
  const input = raw.trim();
  if (CHOICE_TYPES.has(question.type)) {
    const options = question.options ?? [];
    const parts = input.split(',').map((s) => s.trim()).filter(Boolean);
    if (parts.length === 0 || !parts.every((p) => /^\d+$/.test(p))) return undefined;
    const indexes = [...new Set(parts.map((p) => Number(p) - 1))];
    if (indexes.some((i) => i < 0 || i >= options.length)) return undefined;
    if (question.type !== 'multi' && indexes.length !== 1) return undefined;
    return { optionIndexes: indexes };
  }
  if (!input) return undefined;
  if (question.type === 'number' && !/^-?\d+(\.\d+)?$/.test(input)) return undefined;
  return { text: input };
}

export class HumanAnswerer implements Answerer {
  readonly name = 'human';

  constructor(
    private readonly prompt: PromptFn,
    private readonly enabled: boolean,
    private readonly out: (line: string) => void = (line) => console.log(line),
  ) {}

  async answer(question: Question, _context: AnswerContext): Promise<AnswerResult | undefined> {
    if (!this.enabled) return undefined;

    this.out('');
    this.out('The bot could not answer this question:');
    this.out(`  ${question.text}`);
    const isChoice = CHOICE_TYPES.has(question.type);
    if (isChoice) (question.options ?? []).forEach((option, i) => this.out(`  ${i + 1}. ${option}`));
    const hint = isChoice ? (question.type === 'multi' ? 'option numbers separated by commas' : 'one option number') : 'your answer';

    for (;;) {
      const raw = await this.prompt(`Type ${hint}, s to skip this job, or q to stop after this job: `);
      const command = raw.trim().toLowerCase();
      if (command === 's') return { kind: 'skip_job' };
      if (command === 'q') return { kind: 'stop_run' };
      const parsed = parseHumanInput(raw, question);
      if (parsed) return { kind: 'answer', answer: { ...parsed, source: 'human' } };
      this.out('That answer is not valid for this question, try again.');
    }
  }
}
