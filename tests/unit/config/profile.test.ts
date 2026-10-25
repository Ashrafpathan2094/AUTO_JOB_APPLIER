import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { loadProfile, parseProfile, ProfileError, renderProfileForPrompt } from '../../../src/config/profile';

const example = readFileSync('profile/profile.example.yaml', 'utf8');

function problemsFrom(load: () => unknown): string[] {
  try {
    load();
  } catch (err) {
    expect(err).toBeInstanceOf(ProfileError);
    return (err as ProfileError).problems;
  }
  throw new Error('expected ProfileError');
}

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

  it('rejects unknown keys at the root and inside personal', () => {
    const problems = problemsFrom(() =>
      parseProfile(`
personal:
  fullName: A
  email: a@example.com
  phone: "1"
  currentLocation: Pune
  nickname: J
experience:
  totalYears: 1
notes: hello
`),
    );
    expect(problems).toEqual(
      expect.arrayContaining([expect.stringMatching(/^\(root\): .*notes/), expect.stringMatching(/^personal: .*nickname/)]),
    );
  });

  it('keeps only the first line of a YAML syntax error', () => {
    const problems = problemsFrom(() => parseProfile('personal: [unclosed'));
    expect(problems).toHaveLength(1);
    expect(problems[0]).toMatch(/^not valid YAML:/);
    expect(problems[0]).not.toContain('\n');
    expect(problems[0]).not.toContain('personal: [unclosed');
  });
});

describe('loadProfile', () => {
  it('suggests copying the example when the file does not exist', () => {
    const problems = problemsFrom(() => loadProfile('profile/does-not-exist.yaml'));
    expect(problems.join('\n')).toContain('profile.example.yaml');
  });

  it('reports the error code, not the copy hint, when the path cannot be read for another reason', () => {
    const problems = problemsFrom(() => loadProfile('profile'));
    expect(problems).toHaveLength(1);
    expect(problems[0]).toMatch(/^cannot read profile at profile: EISDIR/);
    expect(problems[0]).not.toContain('profile.example.yaml');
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
