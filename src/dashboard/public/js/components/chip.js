// Chips, badges, and the small marks that stand for a company or an answer's source. Colour means status: the tone of a chip
// says how far the application got, never decoration.

import { el, icon, srOnly, svg } from '../dom.js';
import { initials, parseTime, shortDate } from '../format.js';
import { siteName, siteShort } from '../sites.js';

/** A small pill. `tone` is neutral (default), accent, ok, warn, danger, or info. */
export function chip(text, { tone = 'neutral', iconName, title, className } = {}) {
  return el('span', { class: ['chip', tone !== 'neutral' && `chip--${tone}`, className], title }, [
    iconName ? icon(iconName) : null,
    el('span', { text }),
  ]);
}

export const STAGE_LABELS = {
  applied: 'Applied',
  viewed: 'Viewed',
  shortlisted: 'Shortlisted',
  interview: 'Interview',
  offer: 'Offer',
  rejected: 'Rejected',
  withdrawn: 'Withdrawn',
  unknown: 'Unknown',
  none: 'No stage',
};

// Applied is in the accent, as it is in the stage donut and on the board's first column.
const STAGE_TONES = {
  applied: 'accent',
  viewed: 'info',
  shortlisted: 'ok',
  interview: 'ok',
  offer: 'ok',
  rejected: 'danger',
  withdrawn: 'neutral',
  unknown: 'warn',
  none: 'neutral',
};

export const stageLabel = (stage) => STAGE_LABELS[stage] ?? String(stage);
export const stageTone = (stage) => STAGE_TONES[stage] ?? 'neutral';

const REJECTED = /reject|not shortlisted|not selected|not accepted|declined/i;

/**
 * The tone of a site's status text, read the way the API reads it (aggregate.ts classifyStatus): a rejection first ("Not
 * accepted" among them), then an offer or a hire, interview, shortlist or contact or Wellfound's Accepted, and viewed.
 */
export function statusTone(text) {
  if (typeof text !== 'string' || text === '') return 'neutral';
  if (REJECTED.test(text)) return 'danger';
  if (/\bclosed\b/i.test(text)) return 'neutral';
  if (/\boffer\b|\bhired\b|interview|shortlist|contact|\baccepted\b/i.test(text)) return 'ok';
  if (/viewed/i.test(text)) return 'info';
  return 'neutral';
}

/** A chip for a stage. `manual` marks a stage the owner set by hand, in the tooltip. */
export function stageChip(stage, { manual = false } = {}) {
  return chip(stageLabel(stage), { tone: stageTone(stage), title: manual ? `${stageLabel(stage)} (set manually)` : undefined });
}

export const SOURCE_LABELS = { ai: 'AI', rule: 'Rule', cache: 'Cache', human: 'You', guess: 'Guess', note: 'Note' };
const SOURCE_TONES = { ai: 'accent', rule: 'info', cache: 'neutral', human: 'warn', guess: 'danger', note: 'ok' };

export const sourceLabel = (source) => SOURCE_LABELS[source] ?? String(source);

/** A chip for an answer source. With `count`, the number of answers it gave follows the name ("AI 5"). */
export function sourceChip(source, { count } = {}) {
  const label = count === undefined ? sourceLabel(source) : `${sourceLabel(source)} ${count}`;
  return chip(label, { tone: SOURCE_TONES[source] ?? 'neutral', title: count === undefined ? `Answered by: ${sourceLabel(source)}` : `${count} answered by: ${sourceLabel(source)}` });
}

/** A 6px dot coloured by answer source: AI accent, rule info, cache muted, human warn, guess danger, note ok. */
export function sourceDot(source) {
  return el('span', { class: ['dot', `dot--${source}`], 'aria-hidden': 'true' });
}

// The hues a company's monogram may take: none of the site colours' neighbours (teal, orange, pink), so a monogram is never
// read as a site's chip beside it.
const MONOGRAM_HUES = ['violet', 'indigo', 'blue', 'cyan', 'green', 'lime', 'amber', 'slate'];

/** A hue for a name that is the same every time and on every page: a small hash of its letters, lower case. */
export function hueOf(name) {
  let hash = 0;
  for (const char of String(name ?? '').trim().toLowerCase()) hash = (hash * 31 + char.codePointAt(0)) >>> 0;
  return MONOGRAM_HUES[hash % MONOGRAM_HUES.length];
}

/**
 * The company's first letters on a tile tinted in the company's own hue (`hueOf`), so the rows of one company are told apart
 * from the others at a glance on every page. There are no remote logos.
 */
export function monogram(name, { large = false, small = false } = {}) {
  return el('span', { class: ['monogram', large && 'monogram--lg', small && 'monogram--sm'], 'aria-hidden': 'true', dataset: { hue: name ? hueOf(name) : undefined }, text: initials(name) });
}

const RING_SIZES = { sm: { box: 32, stroke: 3 }, lg: { box: 52, stroke: 4.5 } };

/**
 * The AI's score of the resume against a job (a row's `match`), the one way the pages show it: a ring whose arc is as long as
 * the score, with the number out of 100 in the middle. The arc is green (`ok`) at or above `minScore` (AI_MATCH_MIN_SCORE),
 * amber (`warn`) below it, and the accent while `minScore` is not known; its title says when the score was made and gives the
 * AI's one-line reason. A score made from an earlier resume text has a dashed track and says so in its title and to a screen
 * reader, so it is told apart by more than colour. `size` is sm (in a row or a card) or lg (the detail panel's header).
 */
export function scoreChip(match, minScore, { size = 'sm' } = {}) {
  const score = Math.round(Math.max(0, Math.min(100, match.score)));
  const tone = !Number.isInteger(minScore) ? 'accent' : score >= minScore ? 'ok' : 'warn';
  const made = parseTime(match.at);
  const when = Number.isNaN(made) ? '' : ', ' + shortDate(made);
  const title = `AI score ${score} of 100${when}: ${match.summary}${match.stale ? ' (made from an earlier resume text)' : ''}`;
  const { box, stroke } = RING_SIZES[size] ?? RING_SIZES.sm;
  const radius = (box - stroke) / 2;
  const length = 2 * Math.PI * radius;
  const centre = box / 2;
  const ring = svg('svg', { class: 'score-ring__svg', viewBox: `0 0 ${box} ${box}`, width: box, height: box, 'aria-hidden': 'true', focusable: 'false' }, [
    svg('circle', { class: 'score-ring__track', cx: centre, cy: centre, r: radius, 'stroke-width': stroke }),
    svg('circle', {
      class: 'score-ring__arc',
      cx: centre,
      cy: centre,
      r: radius,
      'stroke-width': stroke,
      'stroke-dasharray': `${((length * score) / 100).toFixed(2)} ${length.toFixed(2)}`,
      transform: `rotate(-90 ${centre} ${centre})`,
    }),
  ]);
  return el('span', { class: ['score-ring', `score-ring--${size}`, match.stale && 'score-ring--stale'], dataset: { tone, empty: score === 0 ? '' : undefined }, title }, [
    ring,
    el('span', { class: 'score-ring__value num', text: String(score) }),
    srOnly(match.stale ? ' of 100, from an earlier resume text' : ' of 100'),
  ]);
}

/** How a match score reads: low under 34, middling under 67, high from 67, the thirds Naukri's own ratings fall into. */
export const matchLevel = (score) => (score < 34 ? 'low' : score < 67 ? 'mid' : 'high');

/**
 * A 0 to 100 match as a short bar and the number: Naukri's own, unless `title` names another scorer. The bar's colour says
 * its level (danger, warn, ok), and the number says it too, so a low match reads as low at a glance.
 */
export function matchBar(score, title = 'Naukri match score') {
  const value = Math.max(0, Math.min(100, score));
  return el('span', { class: 'match', dataset: { level: matchLevel(value) }, title: `${title}: ${Math.round(value)} of 100` }, [
    el('span', { class: 'match__track' }, el('span', { class: 'match__fill', style: { width: `${value}%` } })),
    el('span', { class: 'num', text: String(Math.round(value)) }),
  ]);
}

const SOURCE_ORDER = ['ai', 'note', 'rule', 'cache', 'human', 'guess'];
const MAX_DOTS = 4;

/** Up to four small dots, one for each answer, coloured by source: AI accent, rule info, cache muted, human warn. */
export function sourceDots(sources) {
  const dots = SOURCE_ORDER.flatMap((source) => Array.from({ length: sources[source] ?? 0 }, () => source)).slice(0, MAX_DOTS);
  return el('span', { class: 'dots', 'aria-hidden': 'true' }, dots.map((source) => sourceDot(source)));
}

/** A chip for a site's status text, toned by how far it says the application got. */
export function statusChip(text) {
  return chip(text, { tone: statusTone(text), title: text });
}

/** The site's short label in the site's own colour, with the full name as its title, so rows of two sites are told apart at a glance. */
export function siteChip(id) {
  return chip(siteShort(id), { className: `site-chip site-chip--${id}`, title: siteName(id) });
}
