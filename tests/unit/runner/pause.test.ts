import { describe, expect, it } from 'vitest';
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
