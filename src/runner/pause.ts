import { createInterface } from 'node:readline/promises';
import type { Readable, Writable } from 'node:stream';

/** Resolves with the typed line; rejects when input closes before an answer arrives. */
export type PromptFn = (text: string) => Promise<string>;

export function createTerminalPrompt(input: Readable = process.stdin, output: Writable = process.stdout): PromptFn {
  return async (text) => {
    if (!input.readable) throw new Error('input closed');
    const rl = createInterface({ input, output });
    let onClose: () => void = () => {};
    const closed = new Promise<never>((_, reject) => {
      onClose = () => reject(new Error('input closed'));
      rl.once('close', onClose);
    });
    try {
      return await Promise.race([rl.question(text), closed]);
    } finally {
      rl.off('close', onClose);
      rl.close();
    }
  };
}

export async function waitForEnter(message: string, prompt: PromptFn): Promise<void> {
  await prompt(`${message}\nPress Enter to continue... `);
}
