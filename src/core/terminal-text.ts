const ANSI_CSI_SEQUENCE = /\u001b\[[0-?]*[ -\/]*[@-~]/g;
const UNSAFE_CHARACTERS = /[\u0000-\u0008\u000b-\u001f\u007f-\u009f\u202a-\u202e\u2066-\u2069]/g;

/**
 * Replaces terminal escape sequences and control or bidi override characters with spaces, so untrusted text cannot
 * move the cursor, recolor output, or reorder what the operator reads. Newline and tab are kept so multi-line text stays
 * readable; carriage return is replaced, because it can overwrite what was already printed on the line. It does not
 * collapse whitespace or truncate.
 */
export function stripTerminalControls(text: string): string {
  return text.replace(ANSI_CSI_SEQUENCE, ' ').replace(UNSAFE_CHARACTERS, ' ');
}

/**
 * Starts every line after the first with a marker, so text from an untrusted source cannot begin a line that looks like
 * a new log entry. A newline, or a carriage return followed by a newline, becomes a newline followed by the prefix.
 */
export function markContinuationLines(text: string, prefix = '    | '): string {
  return text.replace(/\r?\n/g, () => `\n${prefix}`);
}

/** Makes untrusted text safe for a log line: terminal controls are stripped, then every continuation line is marked. */
export function sanitizeLogText(text: string): string {
  return markContinuationLines(stripTerminalControls(text));
}
