import { describe, expect, it } from 'vitest';
import { HumanAnswerer, parseHumanInput } from '../../../src/answering/human-answerer';
import type { Question } from '../../../src/core/types';

const context = { job: { portal: 'naukri' as const, id: '1', title: 'Dev', company: 'Co', url: 'https://x' } };
const single: Question = { key: 'k', text: 'Notice?', type: 'single', options: ['Immediate', '30 days'], required: true };
const multi: Question = { ...single, type: 'multi' };
const text: Question = { key: 'k', text: 'Why?', type: 'text', required: true };
const num: Question = { key: 'k', text: 'Years?', type: 'number', required: true };

function scripted(...replies: string[]) {
  const queue = [...replies];
  const prompts: string[] = [];
  const prompt = async (p: string) => {
    prompts.push(p);
    return queue.shift() ?? '';
  };
  return { prompt, prompts };
}

describe('parseHumanInput', () => {
  it('converts 1-based option numbers to indexes', () => {
    expect(parseHumanInput('2', single)).toEqual({ optionIndexes: [1] });
    expect(parseHumanInput('1, 2', multi)).toEqual({ optionIndexes: [0, 1] });
  });
  it('rejects bad option input', () => {
    expect(parseHumanInput('3', single)).toBeUndefined();
    expect(parseHumanInput('1,2', single)).toBeUndefined();
    expect(parseHumanInput('x', single)).toBeUndefined();
    expect(parseHumanInput('', multi)).toBeUndefined();
  });
  it('accepts text and validates numbers', () => {
    expect(parseHumanInput('Because', text)).toEqual({ text: 'Because' });
    expect(parseHumanInput('', text)).toBeUndefined();
    expect(parseHumanInput('3', num)).toEqual({ text: '3' });
    expect(parseHumanInput('three', num)).toBeUndefined();
  });
});

describe('HumanAnswerer', () => {
  it('does nothing when disabled', async () => {
    const { prompt, prompts } = scripted('1');
    expect(await new HumanAnswerer(prompt, false, () => {}).answer(single, context)).toBeUndefined();
    expect(prompts).toHaveLength(0);
  });

  it('prints the question with numbered options and returns a human answer', async () => {
    const lines: string[] = [];
    const { prompt } = scripted('2');
    const result = await new HumanAnswerer(prompt, true, (l) => lines.push(l)).answer(single, context);
    expect(result).toEqual({ kind: 'answer', answer: { optionIndexes: [1], source: 'human' } });
    expect(lines.join('\n')).toContain('Notice?');
    expect(lines.join('\n')).toContain('1. Immediate');
    expect(lines.join('\n')).toContain('2. 30 days');
  });

  it('re-prompts on invalid input', async () => {
    const { prompt, prompts } = scripted('9', '1');
    const result = await new HumanAnswerer(prompt, true, () => {}).answer(single, context);
    expect(result).toEqual({ kind: 'answer', answer: { optionIndexes: [0], source: 'human' } });
    expect(prompts).toHaveLength(2);
  });

  it('maps s and q to skip and stop', async () => {
    expect(await new HumanAnswerer(scripted('s').prompt, true, () => {}).answer(text, context)).toEqual({ kind: 'skip_job' });
    expect(await new HumanAnswerer(scripted('Q').prompt, true, () => {}).answer(text, context)).toEqual({ kind: 'stop_run' });
  });
});
