// A score filter as one short text, the same in the address, the saved choices, and the page: '70' keeps the scores of 70 or
// more, 'below60' the scores under 60, and 'none' (the AI score only) what has no score; null is any score. At least and below
// split at the same number with nothing in both, the way AI_MATCH_MIN_SCORE splits the jobs a run applies to from the ones it
// skips. Scores are whole numbers from 0 to 100.

const TEXT = /^(below)?(\d{1,3})$/;

/** The filter a text names, as `{ op, score }` (op: atLeast, below, or none, whose score is null); null for any other text. */
export function parseScoreFilter(text) {
  if (text === 'none') return { op: 'none', score: null };
  const match = typeof text === 'string' ? TEXT.exec(text) : null;
  if (match === null || Number(match[2]) > 100) return null;
  return { op: match[1] === undefined ? 'atLeast' : 'below', score: Number(match[2]) };
}

/** The text of a filter, or null for a score that is not a whole number from 0 to 100. */
export function scoreFilterText(op, score) {
  if (op === 'none') return 'none';
  if (!Number.isInteger(score) || score < 0 || score > 100) return null;
  return op === 'below' ? `below${score}` : String(score);
}

/**
 * A text from a saved choice or an address, as a filter's text, or null for any score. Without `unscored`, 'none' is not one.
 * The AI score's old choices still read: '85' and '70' were at least those scores and 'none' not scored, as now; 'pass' and
 * 'below' (at or above, and below, your score) are any score.
 */
export function cleanScoreFilter(value, { unscored = true } = {}) {
  const filter = parseScoreFilter(value);
  if (filter === null || (filter.op === 'none' && !unscored)) return null;
  return scoreFilterText(filter.op, filter.score);
}

/** The filter of an old least score (Naukri's `matchMin` before the box): at least that score, rounded, or null for 0 or none. */
export function leastScoreFilter(value) {
  const score = Math.round(Number(value));
  return Number.isFinite(score) && score > 0 ? String(Math.min(100, score)) : null;
}

/** The filter in words, as they read after its name: "at least 70", "below 60", "not scored", or "any score". */
export function scoreFilterWords(text) {
  const filter = parseScoreFilter(text);
  if (filter === null) return 'any score';
  if (filter.op === 'none') return 'not scored';
  return `${filter.op === 'below' ? 'below' : 'at least'} ${filter.score}`;
}

/** The filter as its chip shows it: "≥ 70", "< 60", or "Not scored"; null for any score. */
export function scoreFilterBadge(text) {
  const filter = parseScoreFilter(text);
  if (filter === null) return null;
  if (filter.op === 'none') return 'Not scored';
  return `${filter.op === 'below' ? '<' : '≥'} ${filter.score}`;
}

/**
 * The scores a filter keeps, as the APIs that take the least and the most whole score and whether there is a score at all read
 * them: `{ min, max, scored }`, and an empty object for any score. Below 0 keeps nothing, which those APIs read as a row both
 * scored and not.
 */
export function scoreBounds(text) {
  const filter = parseScoreFilter(text);
  if (filter === null) return {};
  if (filter.op === 'none') return { scored: false };
  if (filter.op === 'atLeast') return { min: filter.score };
  return filter.score > 0 ? { max: filter.score - 1 } : { min: 0, scored: false };
}
