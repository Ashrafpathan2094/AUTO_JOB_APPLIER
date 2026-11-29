// Checks the dashboard's text colours against the surfaces they sit on, in both themes, as WCAG 2 contrast ratios.
// Reads src/dashboard/public/css/tokens.css, takes every hex value of the dark block (:root) and the light block
// (:root[data-theme="light"]), and for every *-text colour (and --text, --text-2, --text-3, --on-accent) prints the ratio
// against --backdrop (the sidebar's text sits on it), --bg (the page's sheet), --surface, --surface-2, --surface-3, and against its own base colour mixed at 14% and 16% over --surface,
// which is what color-mix(in srgb, base 14%, transparent) comes to on a card. Exits 1 when any pair is under 4.5, the
// caption grey (--text-3) included: it carries small text that is read, such as counts and times.
//
//   node scripts/check-contrast.mjs

import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

const here = dirname(fileURLToPath(import.meta.url));
const css = readFileSync(join(here, '..', 'src', 'dashboard', 'public', 'css', 'tokens.css'), 'utf8');

function block(selector) {
  const start = css.indexOf(selector);
  if (start === -1) throw new Error(`no block for ${selector}`);
  const open = css.indexOf('{', start);
  let depth = 0;
  for (let i = open; i < css.length; i += 1) {
    if (css[i] === '{') depth += 1;
    if (css[i] === '}') {
      depth -= 1;
      if (depth === 0) return css.slice(open + 1, i);
    }
  }
  throw new Error(`unclosed block for ${selector}`);
}

function hexes(text) {
  const out = new Map();
  for (const match of text.matchAll(/--([a-z0-9-]+)\s*:\s*(#[0-9a-fA-F]{6})\s*;/g)) out.set(match[1], match[2].toLowerCase());
  return out;
}

const dark = hexes(block(':root {'));
const light = new Map([...dark, ...hexes(block(':root[data-theme="light"]'))]);

const rgb = (hex) => [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16));
const channel = (v) => {
  const c = v / 255;
  return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
};
const luminance = ([r, g, b]) => 0.2126 * channel(r) + 0.7152 * channel(g) + 0.0722 * channel(b);
const contrast = (a, b) => {
  const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x);
  return (hi + 0.05) / (lo + 0.05);
};
const mix = (top, bottom, share) => top.map((v, i) => Math.round(v * share + bottom[i] * (1 - share)));

const SURFACES = ['backdrop', 'bg', 'surface', 'surface-2', 'surface-3'];
let failures = 0;
const rows = [];

function check(theme, name, colour, againstName, against, floor) {
  const ratio = contrast(rgb(colour), against);
  const ok = ratio >= floor;
  if (!ok) failures += 1;
  rows.push(`${ok ? ' ok ' : 'FAIL'}  ${theme.padEnd(5)} ${name.padEnd(22)} on ${againstName.padEnd(22)} ${ratio.toFixed(2)}`);
}

/** The share of the accent a tinted row mixes over the surface: --selected (the open row) and --row-hover, as tokens.css gives them. */
function share(token) {
  const match = new RegExp(`--${token}:\\s*color-mix\\(in srgb, var\\(--accent\\) (\\d+)%`).exec(css);
  if (match === null) throw new Error(`no --${token} share in tokens.css`);
  return Number(match[1]) / 100;
}
const ROWS = [['open row', share('selected')], ['hovered row', share('row-hover')]];

for (const [theme, tokens] of [['dark', dark], ['light', light]]) {
  const surface = rgb(tokens.get('surface'));
  const accent = rgb(tokens.get('accent'));
  // A chip or a monogram in a table row sits on the row's own tint when the row is open or hovered.
  const tints = ROWS.map(([label, part]) => [label, mix(accent, surface, part)]);
  for (const [name, colour] of tokens) {
    const isText = name.endsWith('-text') || name === 'text' || name === 'text-2' || name === 'text-3';
    if (!isText) continue;
    const floor = 4.5;
    for (const key of [...SURFACES, 'track']) check(theme, name, colour, key, rgb(tokens.get(key)), floor);
    for (const [label, row] of tints) check(theme, name, colour, label, row, floor);
    const base = name.endsWith('-text') ? tokens.get(name.slice(0, -5)) : null;
    if (base) {
      check(theme, name, colour, `${name.slice(0, -5)} 14% fill`, mix(rgb(base), surface, 0.14), floor);
      check(theme, name, colour, `${name.slice(0, -5)} 16% fill`, mix(rgb(base), surface, 0.16), floor);
      for (const [label, row] of tints) {
        check(theme, name, colour, `14% fill, ${label}`, mix(rgb(base), row, 0.14), floor);
        check(theme, name, colour, `16% fill, ${label}`, mix(rgb(base), row, 0.16), floor);
      }
    }
  }
  check(theme, 'on-accent', tokens.get('on-accent'), 'accent', rgb(tokens.get('accent')), 4.5);
  // The site -text colours over a hovered or selected row: the fill over surface-2 as well.
  for (const site of ['naukri', 'indeed', 'wellfound', 'linkedin']) {
    const text = tokens.get(`site-${site}-text`);
    const base = tokens.get(`site-${site}`);
    if (text && base) check(theme, `site-${site}-text`, text, `site 16% over surface-2`, mix(rgb(base), rgb(tokens.get('surface-2')), 0.16), 4.5);
  }
}

console.log(rows.join('\n'));
console.log(failures === 0 ? '\nAll pairs pass.' : `\n${failures} pair(s) under the floor.`);
process.exit(failures === 0 ? 0 : 1);
