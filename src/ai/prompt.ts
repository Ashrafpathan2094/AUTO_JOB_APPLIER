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

/**
 * How a typed answer is to be written: short, exact, and in the candidate's own voice, the way a person fills in a form. It
 * goes with each question whose answer is typed as free text, after the question, so the system prompt and the profile stay
 * the same from one question to the next and a provider that caches the start of a prompt keeps doing so. The one length it
 * names is the length an open answer should have. It names no limit, because a model writes up to the limit it is given: told
 * "at most 500 characters", the models wrote answers of 477. The limit is parseAnswer's to keep (MAX_TEXT_LENGTH).
 */
export const TYPED_ANSWER_RULES = [
  "How to write the text. It goes into the form as the candidate's own answer, so write what a person filling in the form by hand would type:",
  '- First person, plain everyday words, and no more of them than the answer needs. None of the words a brochure uses, such as leverage, passionate, cutting-edge, robust, seamless, or innovative.',
  '- A yes or no question: Yes or No, alone, or followed by the one fact the question is about. "Yes, 4 years", not "Yes, I have 4 years of experience in building".',
  '- A question asking for a fact (a figure, a date, a place, a name, a link, skills): the exact fact alone. "4 years", "Pune", "React, Node.js".',
  '- An open question (why, describe, detail, what would you bring): one plain sentence of about 15 words that starts with the fact and names at most two things, the ones that matter most for this job. A second sentence only when the question asks for two things.',
  '- Do not repeat the question, list every skill, give reasons nobody asked for, or open or close with a courtesy.',
  '- Do not mention the resume, the profile, or the candidate, and do not say that something is not stated. When the profile does not say: for a preference or a yes or no question type the likeliest answer, for a fact only the candidate knows type NA, and give a confidence of 0.4 or lower.',
  'The quoted examples show the form only. Take every fact from the profile.',
].join('\n');

/**
 * The version of TYPED_ANSWER_RULES. Each typed answer the AI writes is saved with it (Answer.style), and the answer cache
 * has a saved answer of the AI that was written under another version written again, the first time its question comes up
 * (CacheAnswerer.rewriteWith says which saved answers, and when the saved one is kept). Raise it with every change to the
 * rules that the saved answers should follow.
 */
export const TYPED_ANSWER_STYLE = 1;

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
    let hint = 'text is the answer, written as said above';
    if (question.type === 'number') hint = 'text must be a whole number written in digits only';
    if (question.type === 'date') hint = question.dateFormat ? `text must be a date in the format ${question.dateFormat}` : 'text must be the date alone';
    if (question.type === 'text') lines.push('', TYPED_ANSWER_RULES);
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
