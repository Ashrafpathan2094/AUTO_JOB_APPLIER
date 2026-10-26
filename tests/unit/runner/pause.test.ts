import { describe, expect, it } from 'vitest';
import { once } from 'node:events';
import { PassThrough } from 'node:stream';
import { createTerminalPrompt, waitForEnter } from '../../../src/runner/pause';

describe('createTerminalPrompt', () => {
  it('writes the prompt and resolves with the typed line', async () => {
    const input = new PassThrough();
    const output = new PassThrough();
    let written = '';
    output.on('data', (chunk) => (written += chunk.toString()));
    const prompt = createTerminalPrompt(input, output);
    const pending = prompt('Answer? ');
    input.write('30 days\n');
    expect(await pending).toBe('30 days');
    expect(written).toContain('Answer? ');
  });

  it('rejects when input closes before an answer arrives', async () => {
    const input = new PassThrough();
    const output = new PassThrough();
    const prompt = createTerminalPrompt(input, output);
    const pending = prompt('Answer? ');
    input.end();
    await expect(pending).rejects.toThrow('input closed');
  });

  it('rejects when input has already ended before the prompt is called', async () => {
    const input = new PassThrough();
    const ended = once(input, 'end');
    input.end();
    input.resume();
    await ended;
    const prompt = createTerminalPrompt(input, new PassThrough());
    await expect(prompt('Answer? ')).rejects.toThrow('input closed');
  });

  it('rejects when input has been destroyed before the prompt is called', async () => {
    const input = new PassThrough();
    input.destroy();
    const prompt = createTerminalPrompt(input, new PassThrough());
    await expect(prompt('Answer? ')).rejects.toThrow('input closed');
  });

  it('rejects with "interrupted" when Ctrl+C is pressed at the prompt', async () => {
    const input = new PassThrough();
    const output = new PassThrough();
    const prompt = createTerminalPrompt(input, output, { terminal: true });
    const pending = prompt('Answer? ');
    input.write('\u0003');
    await expect(pending).rejects.toThrow('interrupted');
  });

  it('answers the next prompt normally after one was interrupted', async () => {
    const input = new PassThrough();
    const output = new PassThrough();
    const prompt = createTerminalPrompt(input, output, { terminal: true });
    const interrupted = prompt('First? ');
    input.write('\u0003');
    await expect(interrupted).rejects.toThrow('interrupted');

    const next = prompt('Second? ');
    input.write('30 days\n');
    expect(await next).toBe('30 days');
  });
});

describe('waitForEnter', () => {
  it('shows the message and resolves on any line', async () => {
    const seen: string[] = [];
    await waitForEnter('Log in now.', async (text) => {
      seen.push(text);
      return '';
    });
    expect(seen[0]).toContain('Log in now.');
    expect(seen[0]).toContain('Enter');
  });
});
