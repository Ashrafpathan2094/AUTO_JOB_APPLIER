import { CHOICE_TYPES, type Question } from '../core/types';
import { plainTyped } from '../core/typed-text';

export type ParsedAnswer =
  | { ok: true; optionIndexes?: number[]; text?: string; confidence: number }
  | { ok: false; problem: string };

/** The most a typed answer may hold: room for two plain sentences, none for a paragraph. */
const MAX_TEXT_LENGTH = 300;

/** What a paper does when it is the one saying something: "specifies", "mentions", "shows". */
const SAYS = String.raw`(?:specif(?:y|ies)|states?|mentions?|indicates?|contains?|includes?|lists?|says?|shows?|provides?|covers?)`;
/** Whose paper: "the resume", "my profile", "the provided resume", "the candidate's profile". */
const WHOSE = String.raw`(?:the|my|this|provided|given|candidate|candidate's)`;

/**
 * The marks of an answer written about the candidate, not by them: who or what its sentence is about. A person filling in a
 * form about themselves writes none of them, and an answer holding one was typed into an application as "The candidate's
 * resume and profile do not contain any information...". They are narrow on purpose, since a wrongly refused answer costs a
 * request and may come back worse: the resume and the profile are marks where they are what says something ("the profile
 * does not mention") or what the writer points to ("as per my resume, 4 years"), not where they are something the candidate
 * built ("the profile page", "my resume parser"), and a remark that something is not stated is one only where the answer
 * starts, not in the middle of "a bug where the timezone was not specified".
 */
const ABOUT_THE_CANDIDATE: readonly RegExp[] = [
  // The candidate spoken of, where a clause starts: "The candidate has", "Candidate's resume", "Yes, the applicant is", "As the candidate has".
  /(?:^|[.!?,;:]\s+)(?:(?:as|since|because|while|although|though|however|but|and)\s+)?(?:the\s+|this\s+)?(?:candidate|applicant)(?:'s\b|\s+(?:has|have|had|is|was|does|did|holds|possesses|would|can|could|will|should|may|might|prefers|lives|works|worked)\b)/i,
  // The resume as the paper the writer reads from, where it says something or ends its clause: "the resume does not specify",
  // "my resume shows", "as per the resume, 4 years", "not mentioned in the provided resume." Not "my resume parser".
  new RegExp(String.raw`\b${WHOSE}\s+resume\b(?=\s*(?:[.,;:!?)]|$)|\s+\d|\s+(?:and|or|is|isn't|was|has|have|lacks|meets?|does|doesn't|did|didn't|do|don't)\b|\s+${SAYS}\b)`, 'i'),
  // The profile as what says something: "the profile does not mention", "my profile shows". Not "the profile page shows".
  new RegExp(String.raw`\b${WHOSE}\s+profile\s+(?:(?:does|do|did)(?:n't|\s+not)\s+)?${SAYS}\b`, 'i'),
  // Something said to be in the profile or the preferences, where the clause ends: "not stated in the candidate profile.",
  // "as indicated in my preferences". Not "listed in the profile page".
  /\b(?:specified|stated|mentioned|indicated|listed|shown|noted|given|found)\s+in\s+(?:the|my|this)\s+(?:(?:candidate's|candidate|provided|given)\s+)?(?:profile|preferences)\b(?!\s+\w)/i,
  // No answer where the answer should start: "Not specified", "Not explicitly mentioned", "No information available",
  // "Unable to determine." Not "Unable to determine the cause, so I added logging".
  /^(?:(?:it\s+is\s+|this\s+is\s+)?not\s+(?:\w+\s+)?(?:specified|stated|mentioned|indicated|provided)\b|no\s+(?:information|details?|mention)\s+(?:is\s+|are\s+)?(?:available|provided|given|found)\b|(?:i\s+am\s+|i'm\s+)?(?:unable|not\s+able)\s+to\s+(?:determine|confirm|say|answer)\b(?=\s*(?:[.,;:!?]|$)|\s+(?:from|based|this|that|it)\b))/i,
];

/**
 * Whether a typed answer speaks about the candidate instead of as them (ABOUT_THE_CANDIDATE). The look-alike characters a
 * model writes are read as the plain ones, so a curly apostrophe in "candidate's" hides nothing. The answer cache asks this
 * of a saved answer of the AI before handing it back (see CacheAnswerer).
 */
export function speaksAboutTheCandidate(text: string): boolean {
  const plain = plainTyped(text).trim();
  return ABOUT_THE_CANDIDATE.some((pattern) => pattern.test(plain));
}

/**
 * Why a typed answer cannot go into a form as the candidate's own, or undefined when it can: it is longer than
 * MAX_TEXT_LENGTH, or it speaks about the candidate instead of as them. Every reply of the AI is held to it.
 */
function typedAnswerProblem(text: string): string | undefined {
  if (text.length > MAX_TEXT_LENGTH) return `text must be at most ${MAX_TEXT_LENGTH} characters`;
  if (speaksAboutTheCandidate(text)) {
    return 'text must be the candidate\'s own answer, as they would type it: say the same without mentioning the resume, the profile, or the candidate, and without remarking that something is not stated (only when the answer is not known is the text "NA")';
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
  if (question.type === 'number' && !/^-?\d+(\.\d+)?$/.test(text)) {
    return { ok: false, problem: 'text must be a number with digits only' };
  }
  if (question.type === 'date' && question.dateFormat && !matchesDateFormat(text, question.dateFormat)) {
    return { ok: false, problem: `date must match the format ${question.dateFormat}` };
  }
  // After the number and the date, whose own problems say what their box needs: a number box is no place for "NA".
  const problem = typedAnswerProblem(text);
  if (problem !== undefined) return { ok: false, problem };
  return { ok: true, text, confidence };
}
