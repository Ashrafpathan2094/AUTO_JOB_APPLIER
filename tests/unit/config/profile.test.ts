import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { parseProfile, ProfileError, renderProfileForPrompt } from '../../../src/config/profile';

const example = readFileSync('profile/profile.example.yaml', 'utf8');

describe('parseProfile', () => {
  it('accepts the example profile and applies defaults', () => {
    const p = parseProfile(example);
    expect(p.personal.fullName).toBe('Jane Doe');
    expect(p.experience.noticePeriodDays).toBe(30);
    expect(p.defaultAnswers[0]).toEqual({ match: 'notice period', answer: '30 days' });
  });

  it('fills defaults for optional lists', () => {
    const p = parseProfile(`
personal:
  fullName: A
  email: a@example.com
  phone: "1"
  currentLocation: Pune
experience:
  totalYears: 1
`);
    expect(p.personal.preferredLocations).toEqual([]);
    expect(p.skills).toEqual([]);
    expect(p.defaultAnswers).toEqual([]);
  });

  it('lists every problem', () => {
    try {
      parseProfile('personal:\n  fullName: A\nexperience:\n  totalYears: two\n');
      throw new Error('expected ProfileError');
    } catch (err) {
      expect(err).toBeInstanceOf(ProfileError);
      const problems = (err as ProfileError).problems;
      expect(problems).toEqual(
        expect.arrayContaining([expect.stringContaining('personal.email'), expect.stringContaining('experience.totalYears')]),
      );
    }
  });

  it('rejects an invalid regex in defaultAnswers', () => {
    expect(() => parseProfile(example.replace('match: "notice period"', 'match: "(unclosed"'))).toThrowError(/defaultAnswers\.0\.match/);
  });
});

describe('renderProfileForPrompt', () => {
  it('omits email and phone and keeps the rest', () => {
    const text = renderProfileForPrompt(parseProfile(example));
    expect(text).not.toContain('jane@example.com');
    expect(text).not.toContain('9999999999');
    expect(text).toContain('fullName: Jane Doe');
    expect(text).toContain('noticePeriodDays: 30');
  });
});
