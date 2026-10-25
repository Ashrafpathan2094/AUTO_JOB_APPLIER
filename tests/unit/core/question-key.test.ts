import { describe, expect, it } from 'vitest';
import { normalizeText, questionKey } from '../../../src/core/question-key';

describe('normalizeText', () => {
  it('lowercases, collapses whitespace, and trims', () => {
    expect(normalizeText('  What IS   your\tNotice period? ')).toBe('what is your notice period?');
  });
});

describe('questionKey', () => {
  it('is stable across whitespace and option order', () => {
    const a = questionKey('What is your notice period?', 'single', ['30 days', 'Immediate']);
    const b = questionKey('  what is your   notice period? ', 'single', ['immediate', '30 Days']);
    expect(a).toBe(b);
    expect(a).toMatch(/^[0-9a-f]{40}$/);
  });

  it('changes when the type or options change', () => {
    const base = questionKey('Notice period?', 'single', ['A', 'B']);
    expect(questionKey('Notice period?', 'multi', ['A', 'B'])).not.toBe(base);
    expect(questionKey('Notice period?', 'single', ['A', 'C'])).not.toBe(base);
    expect(questionKey('Notice period?', 'text')).not.toBe(base);
  });

  it('keeps producing the same digest, so persisted cache keys stay valid', () => {
    // Cached answers are stored under this key; a change to the payload shape would orphan them silently.
    expect(questionKey('What is your notice period?', 'single', ['30 days', 'Immediate'])).toBe(
      'ed228a221419ea84d6473e2571c590537ba4ac0a',
    );
  });
});
