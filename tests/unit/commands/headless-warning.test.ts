import { describe, expect, it } from 'vitest';
import { HEADLESS_WARNING, warnIfHeadless } from '../../../src/commands/headless-warning';
import { createLogger } from '../../../src/core/logger';

function capture() {
  const warnings: string[] = [];
  const warn = (...args: unknown[]) => void warnings.push(args.map(String).join(' '));
  return { warnings, log: createLogger('debug', { debug() {}, info() {}, warn, error() {} }) };
}

describe('warnIfHeadless', () => {
  it('warns once with the shared line when the browser is headless', () => {
    const { log, warnings } = capture();
    warnIfHeadless(true, log);
    expect(warnings).toHaveLength(1);
    expect(warnings[0]).toContain(HEADLESS_WARNING);
    expect(HEADLESS_WARNING).toContain('HEADLESS=true');
  });

  it('stays silent when the browser is visible', () => {
    const { log, warnings } = capture();
    warnIfHeadless(false, log);
    expect(warnings).toEqual([]);
  });
});
