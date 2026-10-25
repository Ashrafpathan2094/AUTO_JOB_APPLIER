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
