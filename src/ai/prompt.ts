import { renderProfileForPrompt, type Profile } from '../config/profile';
import type { ResumeText } from '../config/resume';
import { CHOICE_TYPES, type JobRef, type Question } from '../core/types';
import type { ChatMessage } from './types';

export const SYSTEM_PROMPT = [
  'You answer job application screening questions on behalf of a candidate.',
  'Use only the candidate profile given to you.',
  'Facts the profile states or implies can be answered with high confidence: skills, employers, employment dates,',
  'education, locations, salary, notice period, and years of experience, which you work out from the employment dates',
  'and the skills listed.',
  'For a number question, give the actual figure. When a question asks whether the candidate has at least some years',
  'of experience with a skill, reply with the number of years the profile supports, not 0 or 1 as a yes or no.',
  'Use 0 only when the profile shows no experience with the skill at all.',
  'For a preference or availability the profile does not cover, such as shifts, contract work, service bonds, travel,',
  'background checks, or relocation to a place the profile does not list, do not guess: give your best reading with a',
  'confidence of 0.4 or lower, so the question is passed to a person.',
  'Never invent credentials, employers, or dates.',
  'Reply with a single JSON object and nothing else.',
].join(' ');

/** What the AI is told about the candidate: a heading line, and the text under it. */
export interface CandidateProfile {
  label: string;
  text: string;
}

/** The profile file, as YAML. */
export const yamlCandidate = (yaml: string): CandidateProfile => ({ label: 'Candidate profile (YAML):', text: yaml });
/** The owner's filled resume text, contact details removed (see config/resume.ts). */
export const resumeCandidate = (text: string): CandidateProfile => ({ label: 'Candidate resume:', text });

/** What the AI reads about the owner: the filled resume text (contacts removed) when there is one, else the profile. */
export function candidateFor(profile: Profile, resume?: ResumeText): CandidateProfile {
  return resume ? resumeCandidate(resume.text) : yamlCandidate(renderProfileForPrompt(profile));
}

export interface PromptInput {
  candidate: CandidateProfile;
  job: Pick<JobRef, 'title' | 'company'>;
  question: Question;
}

export function buildMessages({ candidate, job, question }: PromptInput): ChatMessage[] {
  const lines: string[] = [
    candidate.label,
    candidate.text.trim(),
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
    if (question.type === 'number') hint = 'text must be a whole number written in digits only';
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
