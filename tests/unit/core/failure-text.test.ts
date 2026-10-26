import { describe, expect, it } from 'vitest';
import { describeFailure } from '../../../src/core/failure-text';

describe('describeFailure', () => {
  it('keeps the first line, drops the call log that echoes typed values, and strips terminal controls', () => {
    const error = new Error('\u001b[31mlocator.fill: Timeout 30000ms exceeded.\u001b[0m\nCall log:\n  - fill("secret-answer-42")');
    const text = describeFailure(error);
    expect(text).toContain('Timeout 30000ms exceeded');
    expect(text).not.toContain('secret-answer-42');
    expect(text).not.toContain('\n');
    expect(text).not.toContain('\u001b');
  });

  it('caps the text at 200 characters and accepts values that are not errors', () => {
    expect(describeFailure(new Error('x'.repeat(500)))).toHaveLength(200);
    expect(describeFailure('plain text')).toBe('plain text');
  });

  it('trims the first line and treats a lone carriage return as a line break', () => {
    expect(describeFailure(new Error('  padded  \nsecond line'))).toBe('padded');
    expect(describeFailure(new Error('before\rafter'))).toBe('before');
  });

  it('returns an empty string for an empty message', () => {
    expect(describeFailure(new Error(''))).toBe('');
  });
});
