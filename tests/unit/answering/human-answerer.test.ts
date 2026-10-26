import { PassThrough } from 'node:stream';
import { describe, expect, it } from 'vitest';
import { HumanAnswerer, parseHumanInput, sanitizeForTerminal } from '../../../src/answering/human-answerer';
import type { Question } from '../../../src/core/types';
import { createTerminalPrompt } from '../../../src/runner/pause';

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
    const reply = queue.shift();
    if (reply === undefined) throw new Error('input closed');
    return reply;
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

describe('HumanAnswerer input limits', () => {
  it('stops the run when the prompt rejects because input closed', async () => {
    const lines: string[] = [];
    const closed = async () => {
      throw new Error('input closed');
    };
    const result = await new HumanAnswerer(closed, true, (l) => lines.push(l)).answer(text, context);
    expect(result).toEqual({ kind: 'stop_run' });
    expect(lines).toContain('Input closed, stopping after this job.');
  });

  it('says it was interrupted, and stops the run, when the prompt rejects with interrupted', async () => {
    const lines: string[] = [];
    const interrupted = async () => {
      throw new Error('interrupted');
    };
    const result = await new HumanAnswerer(interrupted, true, (l) => lines.push(l)).answer(text, context);
    expect(result).toEqual({ kind: 'stop_run' });
    expect(lines).toContain('Interrupted, stopping after this job.');
    expect(lines).not.toContain('Input closed, stopping after this job.');
  });

  it('keeps the input-closed line for any other rejection', async () => {
    const lines: string[] = [];
    const broken = async () => {
      throw new Error('the stream broke');
    };
    const result = await new HumanAnswerer(broken, true, (l) => lines.push(l)).answer(text, context);
    expect(result).toEqual({ kind: 'stop_run' });
    expect(lines).toContain('Input closed, stopping after this job.');
    expect(lines).not.toContain('Interrupted, stopping after this job.');
  });

  it('prints the interrupted line when Ctrl+C is pressed at the real terminal prompt', async () => {
    const input = new PassThrough();
    const lines: string[] = [];
    const prompt = createTerminalPrompt(input, new PassThrough(), { terminal: true });
    const pending = new HumanAnswerer(prompt, true, (l) => lines.push(l)).answer(text, context);
    input.write('\u0003');
    expect(await pending).toEqual({ kind: 'stop_run' });
    expect(lines).toContain('Interrupted, stopping after this job.');
  });

  it('skips the job after five invalid replies in a row', async () => {
    const lines: string[] = [];
    const { prompt, prompts } = scripted('9', '9', '9', '9', '9', '1');
    const result = await new HumanAnswerer(prompt, true, (l) => lines.push(l)).answer(single, context);
    expect(result).toEqual({ kind: 'skip_job' });
    expect(prompts).toHaveLength(5);
    expect(lines).toContain('Too many invalid answers, skipping this job.');
  });
});

describe('sanitizeForTerminal', () => {
  it('removes escape sequences so the text reads as plain words', () => {
    const cleaned = sanitizeForTerminal('a\u001b[2Jb');
    expect(cleaned).not.toContain('\u001b');
    expect(cleaned).toBe('a b');
  });

  it('replaces other control and bidi override characters, collapses whitespace and trims', () => {
    expect(sanitizeForTerminal('  one\t\ttwo\u0007\n\u202ethree\u2069  ')).toBe('one two three');
  });

  it('truncates to 300 characters and appends an ellipsis', () => {
    expect(sanitizeForTerminal('x'.repeat(300))).toBe('x'.repeat(300));
    expect(sanitizeForTerminal('x'.repeat(400))).toBe(`${'x'.repeat(300)}\u2026`);
  });
});

describe('HumanAnswerer terminal output', () => {
  it('prints scraped question text without the escape sequence', async () => {
    const lines: string[] = [];
    const { prompt } = scripted('1');
    const hostile: Question = { ...single, text: 'Notice?\u001b[2J' };
    await new HumanAnswerer(prompt, true, (l) => lines.push(l)).answer(hostile, context);
    expect(lines.join('\n')).not.toContain('\u001b[2J');
    expect(lines).toContain('  Notice?');
  });

  it('prints scraped option labels without control characters and keeps the answer index', async () => {
    const lines: string[] = [];
    const { prompt } = scripted('1');
    const hostile: Question = { ...single, options: ['Immediate\u001b[31m', '30 days'] };
    const result = await new HumanAnswerer(prompt, true, (l) => lines.push(l)).answer(hostile, context);
    expect(lines.join('\n')).not.toContain('\u001b');
    expect(lines).toContain('  1. Immediate');
    expect(result).toEqual({ kind: 'answer', answer: { optionIndexes: [0], source: 'human' } });
  });
});
