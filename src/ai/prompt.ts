import { CHOICE_TYPES, type JobRef, type Question } from '../core/types';
import type { ChatMessage } from './types';

export const SYSTEM_PROMPT = [
  'You answer job application screening questions on behalf of a candidate.',
  'Use only the candidate profile given to you.',
  'When the profile does not cover something, choose the answer most consistent with the profile.',
  'Never invent credentials, employers, or dates.',
  'Reply with a single JSON object and nothing else.',
].join(' ');

export interface PromptInput {
  profileYaml: string;
  job: Pick<JobRef, 'title' | 'company'>;
  question: Question;
}

export function buildMessages({ profileYaml, job, question }: PromptInput): ChatMessage[] {
  const lines: string[] = [
    'Candidate profile (YAML):',
    profileYaml.trim(),
    '',
    `Job: ${job.title} at ${job.company}`,
    '',
    `Question: ${question.text}`,
    `Question type: ${question.type}`,
  ];

  if (CHOICE_TYPES.has(question.type)) {
    lines.push('Options:');
    (question.options ?? []).forEach((option, index) => lines.push(`${index}. ${option}`));
    const shape = question.type === 'multi' ? '[<one or more indexes>]' : '[<exactly one index>]';
    lines.push('', `Reply as {"optionIndexes": ${shape}, "confidence": <number from 0 to 1>}`);
  } else {
    let hint = 'text must be short, at most 500 characters';
    if (question.type === 'number') hint = 'text must contain digits only';
    if (question.type === 'date' && question.dateFormat) hint = `text must be a date in the format ${question.dateFormat}`;
    lines.push('', `Reply as {"text": "<answer>", "confidence": <number from 0 to 1>} where ${hint}`);
  }

  return [
    { role: 'system', content: SYSTEM_PROMPT },
    { role: 'user', content: lines.join('\n') },
  ];
}

export function buildCorrection(previousReply: string, problem: string): ChatMessage[] {
  return [
    { role: 'assistant', content: previousReply },
    { role: 'user', content: `That reply was invalid: ${problem}. Reply again with only the JSON object in the required shape.` },
  ];
}
