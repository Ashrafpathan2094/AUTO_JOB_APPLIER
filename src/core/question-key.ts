import { createHash } from 'node:crypto';
import type { QuestionType } from './types';

export function normalizeText(text: string): string {
  return text.toLowerCase().replace(/\s+/g, ' ').trim();
}

export function questionKey(text: string, type: QuestionType, options?: string[]): string {
  const normalizedOptions = (options ?? []).map(normalizeText).sort();
  const payload = JSON.stringify([normalizeText(text), type, normalizedOptions]);
  return createHash('sha1').update(payload).digest('hex');
}
