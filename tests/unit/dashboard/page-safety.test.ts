import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

// Scraped job pages and model replies reach this page, so app.js must render them with textContent only.
// These patterns are matched against the source text as whole tokens. Nothing in this test evaluates code.
const FORBIDDEN_TOKENS: Array<[string, RegExp]> = [
  ['innerHTML', /\binnerHTML\b/],
  ['insertAdjacentHTML', /\binsertAdjacentHTML\b/],
  ['outerHTML', /\bouterHTML\b/],
  ['document.write', /\bdocument\s*\.\s*write(ln)?\b/],
  ['eval(', /\beval\s*\(/],
];

// Returns the names of the forbidden tokens that the source contains.
function forbiddenIn(source: string): string[] {
  return FORBIDDEN_TOKENS.filter(([, pattern]) => pattern.test(source)).map(([name]) => name);
}

describe('dashboard page script', () => {
  it('renders with textContent only, with no HTML-parsing sinks and no eval', async () => {
    const source = await readFile(join(process.cwd(), 'src', 'dashboard', 'public', 'app.js'), 'utf8');
    // The textContent check keeps an empty file from passing the list check by accident.
    expect(source).toContain('textContent');
    expect(forbiddenIn(source)).toEqual([]);
  });

  // The sample strings below are inputs to the scanner. Nothing in this test writes HTML or runs code.
  it('matches whole tokens only, so retrieval( is not eval( and eval ( is', () => {
    expect({
      retrieval: forbiddenIn('const v = retrieval(1);'),
      suffix: forbiddenIn('myinnerHTMLish'),
      spacedEval: forbiddenIn('window.eval (code)'),
      property: forbiddenIn('node.innerHTML = markup;'),
    }).toEqual({ retrieval: [], suffix: [], spacedEval: ['eval('], property: ['innerHTML'] });
  });
});
