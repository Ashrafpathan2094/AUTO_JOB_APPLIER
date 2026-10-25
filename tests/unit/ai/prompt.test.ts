import { describe, expect, it } from 'vitest';
import { buildCorrection, buildMessages, SYSTEM_PROMPT } from '../../../src/ai/prompt';
import type { Question } from '../../../src/core/types';

const job = { title: 'Frontend Developer', company: 'Example Pvt Ltd' };
const profileYaml = 'experience:\n  noticePeriodDays: 30\n';

describe('buildMessages', () => {
  it('starts with the system prompt and includes profile, job, and question', () => {
    const q: Question = { key: 'k', text: 'Notice period?', type: 'single', options: ['Immediate', '30 days'], required: true };
    const [system, user] = buildMessages({ profileYaml, job, question: q });
    expect(system).toEqual({ role: 'system', content: SYSTEM_PROMPT });
    expect(user.role).toBe('user');
    expect(user.content).toContain('noticePeriodDays: 30');
    expect(user.content).toContain('Frontend Developer at Example Pvt Ltd');
    expect(user.content).toContain('Question: Notice period?');
    expect(user.content).toContain('0. Immediate');
    expect(user.content).toContain('1. 30 days');
    expect(user.content).toContain('"optionIndexes": [<exactly one index>]');
  });

  it('asks for one or more indexes for multi questions', () => {
    const q: Question = { key: 'k', text: 'Skills?', type: 'multi', options: ['React', 'Vue'], required: true };
    expect(buildMessages({ profileYaml, job, question: q })[1].content).toContain('<one or more indexes>');
  });

  it('asks for text with a type hint for text, number, and date questions', () => {
    const text = (q: Question) => buildMessages({ profileYaml, job, question: q })[1].content;
    expect(text({ key: 'k', text: 'Why us?', type: 'text', required: true })).toContain('"text": "<answer>"');
    expect(text({ key: 'k', text: 'Years?', type: 'number', required: true })).toContain('digits only');
    expect(text({ key: 'k', text: 'Join date?', type: 'date', required: true, dateFormat: 'DD/MM/YYYY' })).toContain('DD/MM/YYYY');
  });
});

describe('buildCorrection', () => {
  it('echoes the bad reply and states the problem', () => {
    const [assistant, user] = buildCorrection('nope', 'reply is not a JSON object');
    expect(assistant).toEqual({ role: 'assistant', content: 'nope' });
    expect(user.role).toBe('user');
    expect(user.content).toContain('reply is not a JSON object');
  });
});
