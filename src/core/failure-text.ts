import { stripTerminalControls } from './terminal-text';

const FAILURE_TEXT_MAX_LENGTH = 200;

/**
 * A short, single-line text for a failure. Playwright messages can carry a multi-line call log that echoes what was typed
 * into a field, so only the first line is kept, with terminal controls removed and the length capped.
 */
export function describeFailure(err: unknown): string {
  const message = err instanceof Error ? err.message : String(err);
  const [firstLine = ''] = message.split(/\r\n|\r|\n/, 1);
  return stripTerminalControls(firstLine).trim().slice(0, FAILURE_TEXT_MAX_LENGTH);
}
