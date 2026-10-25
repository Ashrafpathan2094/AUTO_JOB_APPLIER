import { describe, expect, it, vi } from 'vitest';
import { createLogger } from '../../../src/core/logger';

function sink() {
  return { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() };
}

describe('createLogger', () => {
  it('drops messages below the configured level', () => {
    const s = sink();
    const log = createLogger('warn', s);
    log.debug('a');
    log.info('b');
    log.warn('c');
    log.error('d');
    expect(s.debug).not.toHaveBeenCalled();
    expect(s.info).not.toHaveBeenCalled();
    expect(s.warn).toHaveBeenCalledTimes(1);
    expect(s.error).toHaveBeenCalledTimes(1);
  });

  it('prefixes with an ISO timestamp and the level', () => {
    const s = sink();
    createLogger('debug', s).info('hello', 42);
    const [prefix, ...rest] = s.info.mock.calls[0];
    expect(prefix).toMatch(/^\d{4}-\d{2}-\d{2}T.*\[info\]$/);
    expect(rest).toEqual(['hello', 42]);
  });

  it('strips terminal control sequences from string arguments before they reach the sink', () => {
    const s = sink();
    createLogger('debug', s).info('x\u001b[2Jy');
    const [, message] = s.info.mock.calls[0];
    expect(message).not.toContain('\u001b');
    expect(message).toMatch(/^x +y$/);
  });

  it('marks the continuation lines of a multi-line string argument', () => {
    const s = sink();
    createLogger('debug', s).info('first line\nsecond line');
    const [, message] = s.info.mock.calls[0];
    expect(message).toBe('first line\n    | second line');
  });

  it('marks every line after the first, so untrusted text cannot start what looks like a new entry', () => {
    const s = sink();
    createLogger('debug', s).warn('answer failed\n2026-10-25T00:00:00.000Z [info] forged entry');
    const [, message] = s.warn.mock.calls[0];
    expect(message).toBe('answer failed\n    | 2026-10-25T00:00:00.000Z [info] forged entry');
  });

  it('leaves non-string arguments untouched', () => {
    const s = sink();
    const detail = { note: 'kept' };
    createLogger('debug', s).warn('x', 42, detail);
    const [, , count, passedThrough] = s.warn.mock.calls[0];
    expect(count).toBe(42);
    expect(passedThrough).toBe(detail);
  });
});
