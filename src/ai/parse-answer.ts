import { CHOICE_TYPES, type Question } from '../core/types';

export type ParsedAnswer =
  | { ok: true; optionIndexes?: number[]; text?: string; confidence: number }
  | { ok: false; problem: string };

const MAX_TEXT_LENGTH = 500;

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

  const text = typeof obj.text === 'string' ? obj.text.trim() : '';
  if (!text) return { ok: false, problem: 'text must be a non-empty string' };
  if (text.length > MAX_TEXT_LENGTH) return { ok: false, problem: `text must be at most ${MAX_TEXT_LENGTH} characters` };
  if (question.type === 'number' && !/^-?\d+(\.\d+)?$/.test(text)) {
    return { ok: false, problem: 'text must be a number with digits only' };
  }
  if (question.type === 'date' && question.dateFormat && !matchesDateFormat(text, question.dateFormat)) {
    return { ok: false, problem: `date must match the format ${question.dateFormat}` };
  }
  return { ok: true, text, confidence };
}
