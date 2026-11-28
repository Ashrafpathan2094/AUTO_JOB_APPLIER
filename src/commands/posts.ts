import type { CommandContext } from '../cli';

/** `npm run posts`: reads the newest LinkedIn posts for the search lines. Not built yet, so it says so and ends with exit code 2. */
export async function run(_context: CommandContext): Promise<number> {
  console.error('not built yet');
  return 2;
}
