import { describe, expect, it } from 'vitest';
import { randomDelayMs, sleep } from '../../../src/runner/delays';

describe('randomDelayMs', () => {
  it('spans the inclusive range', () => {
    expect(randomDelayMs(100, 200, () => 0)).toBe(100);
    expect(randomDelayMs(100, 200, () => 0.999999)).toBe(200);
    expect(randomDelayMs(100, 200, () => 0.5)).toBe(150);
  });
  it('tolerates swapped bounds', () => {
    expect(randomDelayMs(200, 100, () => 0)).toBe(100);
  });
});

describe('sleep', () => {
  it('resolves after the delay', async () => {
    const start = Date.now();
    await sleep(20);
    expect(Date.now() - start).toBeGreaterThanOrEqual(15);
  });
});
