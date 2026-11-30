import { CHOICE_TYPES, type Question } from '../core/types';
import { plainTyped } from '../core/typed-text';

export type ParsedAnswer =
  | { ok: true; optionIndexes?: number[]; text?: string; confidence: number }
  | { ok: false; problem: string };

/** The most a typed answer may hold: room for two plain sentences, none for a paragraph. */
export const MAX_TEXT_LENGTH = 300;

/**
 * The marks of an answer written about the candidate, not by them. A person filling in a form about themselves writes none
 * of these, and an answer holding one was typed into an application as "The candidate's resume does not specify...".
 */
const ABOUT_THE_CANDIDATE: readonly RegExp[] = [
  // The candidate in the third person: "the candidate has", "the applicant's".
  /\bthe (?:candidate|applicant)(?:'s|\s+(?:has|have|had|is|was|does|did|do|would|can|could|will|should|may|might)\b)/i,
  // The resume or the profile as what does not say something: "the resume does not specify", "resume and profile do not contain".
  /\b(?:resume|cv|profile)\b[^.!?]{0,30}\b(?:does|do|did)(?:n't| not)\b/i,
  // The resume, the profile, or the preferences as where the answer comes from: "based on the resume", "as indicated in my preferences".
  /\b(?:based on|according to|as (?:indicated|stated|mentioned|listed|shown|noted|given) in)\s+(?:the|my|this)\s+(?:resume|cv|profile|preferences|information)\b/i,
  // A remark that something is not stated: "not specified", "no information about", "information is not available".
  /\bnot (?:specified|stated|mentioned|indicated)\b|\bno (?:information|details?) (?:about|on|regarding|is|are)\b|\binformation (?:is )?not (?:available|provided)\b/i,
];

/**
 * Why a typed answer cannot go into a form as the candidate's own, or undefined when it can: it is longer than
 * MAX_TEXT_LENGTH, or it speaks about the candidate instead of as them. Every reply of the AI is held to it, and so is a
 * saved answer of the AI before the answer cache hands it back (see CacheAnswerer).
 */
export function typedAnswerProblem(text: string): string | undefined {
  if (text.length > MAX_TEXT_LENGTH) return `text must be at most ${MAX_TEXT_LENGTH} characters`;
  if (ABOUT_THE_CANDIDATE.some((pattern) => pattern.test(text))) {
    return 'text must be the candidate\'s own answer, as they would type it: it must not mention the resume, the profile, or the candidate, or say that something is not stated (the text is "NA" when the answer is not known)';
  }
  return undefined;
}

export function extractJson(raw: string): unknown {
  const unfenced = raw.trim().replace(/^```(?:json)?\s*/i, '').replace(/```\s*$/, '');
  const start = unfenced.indexOf('{');
  const end = unfenced.lastIndexOf('}');
  if (start < 0 || end <= start) return undefined;
  try {
    return JSON.parse(unfenced.slice(start, end + 1));
  } catch {
    return undefined;
  }
}

export function matchesDateFormat(text: string, format: string): boolean {
  const pattern = format.replace(/[.*+?^${}()|[\]\\\/]/g, '\\$&').replace(/[DMY]/g, '\\d');
  return new RegExp(`^${pattern}$`).test(text);
}

export function parseAnswer(raw: string, question: Question): ParsedAnswer {
  const data = extractJson(raw);
  if (!data || typeof data !== 'object' || Array.isArray(data)) {
    return { ok: false, problem: 'reply is not a JSON object' };
  }
  const obj = data as Record<string, unknown>;
  const confidence = obj.confidence;
  if (typeof confidence !== 'number' || Number.isNaN(confidence) || confidence < 0 || confidence > 1) {
    return { ok: false, problem: 'confidence must be a number between 0 and 1' };
  }

  if (CHOICE_TYPES.has(question.type)) {
    const options = question.options ?? [];
    const raw = obj.optionIndexes;
    if (!Array.isArray(raw) || !raw.every((i) => Number.isInteger(i))) {
      return { ok: false, problem: 'optionIndexes must be an array of integers' };
    }
    const indexes = [...new Set(raw as number[])];
    if (indexes.some((i) => i < 0 || i >= options.length)) {
      return { ok: false, problem: `every index must be between 0 and ${options.length - 1}` };
    }
    if (question.type !== 'multi' && indexes.length !== 1) {
      return { ok: false, problem: 'exactly one index is required' };
    }
    if (question.type === 'multi' && indexes.length === 0) {
      return { ok: false, problem: 'at least one index is required' };
    }
    return { ok: true, optionIndexes: indexes, confidence };
  }

  // The answer as a keyboard types it, so a number or a date written with a look-alike hyphen or minus still reads as one.
  const text = typeof obj.text === 'string' ? plainTyped(obj.text).trim() : '';
  if (!text) return { ok: false, problem: 'text must be a non-empty string' };
  const problem = typedAnswerProblem(text);
  if (problem !== undefined) return { ok: false, problem };
  if (question.type === 'number' && !/^-?\d+(\.\d+)?$/.test(text)) {
    return { ok: false, problem: 'text must be a number with digits only' };
  }
  if (question.type === 'date' && question.dateFormat && !matchesDateFormat(text, question.dateFormat)) {
    return { ok: false, problem: `date must match the format ${question.dateFormat}` };
  }
  return { ok: true, text, confidence };
}
