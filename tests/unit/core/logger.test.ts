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
});
