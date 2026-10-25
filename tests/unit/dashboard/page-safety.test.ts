import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

// Scraped job pages and model replies reach this page, so app.js must render them with textContent only.
// These entries are plain search strings matched against the source text. Nothing in this test evaluates code.
const FORBIDDEN_TOKENS = ['innerHTML', 'insertAdjacentHTML', 'outerHTML', 'document.write', 'eval('];

describe('dashboard page script', () => {
  it('renders with textContent only, with no HTML-parsing sinks and no eval', async () => {
    const source = await readFile(join(process.cwd(), 'src', 'dashboard', 'public', 'app.js'), 'utf8');
    // The textContent check keeps an empty file from passing the list check by accident.
    expect(source).toContain('textContent');
    expect(FORBIDDEN_TOKENS.filter((token) => source.includes(token))).toEqual([]);
  });
});
