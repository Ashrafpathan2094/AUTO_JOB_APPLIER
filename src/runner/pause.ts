import { createInterface } from 'node:readline/promises';
import type { Readable, Writable } from 'node:stream';

/** Resolves with the typed line; rejects when input closes or the person presses Ctrl+C before an answer arrives. */
export type PromptFn = (text: string) => Promise<string>;

/** `terminal` is passed to readline. Left unset it follows the output stream; tests set it to exercise Ctrl+C on plain streams. */
export function createTerminalPrompt(
  input: Readable = process.stdin,
  output: Writable = process.stdout,
  options: { terminal?: boolean } = {},
): PromptFn {
  return async (text) => {
    if (!input.readable) throw new Error('input closed');
    const rl = createInterface({ input, output, terminal: options.terminal });
    let onClose: () => void = () => {};
    let onSigint: () => void = () => {};
    const stopped = new Promise<never>((_, reject) => {
      onClose = () => reject(new Error('input closed'));
      // At a terminal prompt Ctrl+C reaches readline as a key press, not as a process signal, so it becomes a rejection here.
      onSigint = () => reject(new Error('interrupted'));
      rl.once('close', onClose);
      rl.once('SIGINT', onSigint);
    });
    try {
      return await Promise.race([rl.question(text), stopped]);
    } finally {
      rl.off('close', onClose);
      rl.off('SIGINT', onSigint);
      rl.close();
    }
  };
}

export async function waitForEnter(message: string, prompt: PromptFn): Promise<void> {
  await prompt(`${message}\nPress Enter to continue... `);
}
