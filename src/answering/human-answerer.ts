import { stripTerminalControls } from '../core/terminal-text';
import { CHOICE_TYPES, type Answer, type AnswerContext, type AnswerResult, type Question } from '../core/types';
import type { Answerer } from './types';

/**
 * Asks the operator one question and resolves with the raw line they typed.
 * It must reject when input closes (for example at end of stdin), so the answerer can stop instead of waiting forever.
 */
export type PromptFn = (text: string) => Promise<string>;

const MAX_INVALID_REPLIES = 5;
const MAX_DISPLAY_LENGTH = 300;

/**
 * Makes scraped text safe to print: escape sequences and control or bidi override characters become spaces,
 * whitespace is collapsed, and text longer than 300 characters is cut to 300 and followed by an ellipsis.
 */
export function sanitizeForTerminal(text: string): string {
  const cleaned = stripTerminalControls(text).replace(/\s+/g, ' ').trim();
  const characters = [...cleaned];
  if (characters.length <= MAX_DISPLAY_LENGTH) return cleaned;
  return `${characters.slice(0, MAX_DISPLAY_LENGTH).join('')}\u2026`;
}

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
    // An optional question is left empty rather than put to the person.
    if (!question.required) return undefined;

    this.out('');
    this.out('The bot could not answer this question:');
    this.out(`  ${sanitizeForTerminal(question.text)}`);
    const isChoice = CHOICE_TYPES.has(question.type);
    if (isChoice) (question.options ?? []).forEach((option, i) => this.out(`  ${i + 1}. ${sanitizeForTerminal(option)}`));
    const hint = isChoice ? (question.type === 'multi' ? 'option numbers separated by commas' : 'one option number') : 'your answer';

    let invalid = 0;
    for (;;) {
      let raw: string;
      try {
        raw = await this.prompt(`Type ${hint}, s to skip this job, or q to stop after this job: `);
      } catch (err) {
        // Ctrl+C at the prompt rejects with "interrupted"; any other rejection means the input went away.
        const interrupted = (err instanceof Error ? err.message : String(err)).includes('interrupted');
        this.out(interrupted ? 'Interrupted, stopping after this job.' : 'Input closed, stopping after this job.');
        return { kind: 'stop_run' };
      }
      const command = raw.trim().toLowerCase();
      if (command === 's') return { kind: 'skip_job' };
      if (command === 'q') return { kind: 'stop_run' };
      const parsed = parseHumanInput(raw, question);
      if (parsed) return { kind: 'answer', answer: { ...parsed, source: 'human' } };
      invalid += 1;
      if (invalid >= MAX_INVALID_REPLIES) {
        this.out('Too many invalid answers, skipping this job.');
        return { kind: 'skip_job' };
      }
      this.out('That answer is not valid for this question, try again.');
    }
  }
}
