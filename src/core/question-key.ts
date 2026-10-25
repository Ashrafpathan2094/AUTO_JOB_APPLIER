import { createHash } from 'node:crypto';
import type { QuestionType } from './types';

export function normalizeText(text: string): string {
  return text.toLowerCase().replace(/\s+/g, ' ').trim();
}

export function questionKey(text: string, type: QuestionType, options?: string[]): string {
  const normalizedOptions = (options ?? []).map(normalizeText).sort();
  const payload = JSON.stringify([normalizeText(text), type, normalizedOptions]);
  // SHA-1 is a non-security fingerprint for a local cache key, so its collision weaknesses do not matter here.
  return createHash('sha1').update(payload).digest('hex');
}
