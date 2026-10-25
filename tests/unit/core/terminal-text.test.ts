import { describe, expect, it } from 'vitest';
import { stripTerminalControls } from '../../../src/core/terminal-text';

describe('stripTerminalControls', () => {
  it('replaces a whole escape sequence with spaces so the words around it stay apart', () => {
    const cleaned = stripTerminalControls('a\u001b[2Jb');
    expect(cleaned).not.toContain('\u001b');
    expect(cleaned).toMatch(/^a +b$/);
  });

  it('removes bidi override characters', () => {
    const cleaned = stripTerminalControls('before\u202eafter');
    expect(cleaned).not.toContain('\u202e');
    expect(cleaned).toMatch(/^before +after$/);
  });

  it('replaces other control characters, including the C1 range and bidi isolates', () => {
    const cleaned = stripTerminalControls('a\u0007b\u007fc\u009bd\u2066e\u2069f');
    expect(cleaned).toMatch(/^a +b +c +d +e +f$/);
  });

  it('keeps newline and tab so multi-line text stays readable', () => {
    expect(stripTerminalControls('a\nb\tc')).toBe('a\nb\tc');
  });

  it('replaces carriage return and the other C0 bytes around the kept newline and tab', () => {
    const afterCarriageReturn = stripTerminalControls('a\rb');
    expect(afterCarriageReturn).not.toContain('\r');
    expect(afterCarriageReturn).toMatch(/^a +b$/);
    expect(stripTerminalControls('a\u0008b\u000bc\u000cd\u001be')).toMatch(/^a +b +c +d +e$/);
  });

  it('leaves plain text unchanged and neither collapses whitespace nor truncates', () => {
    expect(stripTerminalControls('Plain text, 100% fine: yes/no?')).toBe('Plain text, 100% fine: yes/no?');
    expect(stripTerminalControls('two  spaces')).toBe('two  spaces');
    const long = 'x'.repeat(500);
    expect(stripTerminalControls(long)).toBe(long);
  });
});
