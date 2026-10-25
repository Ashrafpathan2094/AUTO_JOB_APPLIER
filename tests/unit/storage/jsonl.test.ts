import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { appendJsonl, readJsonl } from '../../../src/storage/jsonl';

let dir: string;
beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), 'jaa-jsonl-'));
});
afterEach(async () => {
  await rm(dir, { recursive: true, force: true });
});

describe('jsonl', () => {
  it('appends one line per record and creates parent directories', async () => {
    const path = join(dir, 'nested', 'log.jsonl');
    await appendJsonl(path, { a: 1 });
    await appendJsonl(path, { b: 'two' });
    expect(await readFile(path, 'utf8')).toBe('{"a":1}\n{"b":"two"}\n');
  });

  it('reads records back in order', async () => {
    const path = join(dir, 'log.jsonl');
    await appendJsonl(path, { n: 1 });
    await appendJsonl(path, { n: 2 });
    expect(await readJsonl<{ n: number }>(path)).toEqual([{ n: 1 }, { n: 2 }]);
  });

  it('returns an empty list for a missing file', async () => {
    expect(await readJsonl(join(dir, 'missing.jsonl'))).toEqual([]);
  });

  it('skips a malformed line and reports it', async () => {
    const path = join(dir, 'log.jsonl');
    await writeFile(path, '{"n":1}\n{"n":2\n', 'utf8');
    const onBadLine = vi.fn();
    expect(await readJsonl(path, onBadLine)).toEqual([{ n: 1 }]);
    expect(onBadLine).toHaveBeenCalledWith('{"n":2', 2);
  });

  it('starts a new line instead of gluing onto a torn last line', async () => {
    const path = join(dir, 'log.jsonl');
    await writeFile(path, '{"n":1}\n{"n":2', 'utf8');
    await appendJsonl(path, { n: 3 });
    const onBadLine = vi.fn();
    expect(await readJsonl(path, onBadLine)).toEqual([{ n: 1 }, { n: 3 }]);
    expect(onBadLine).toHaveBeenCalledTimes(1);
    expect(onBadLine).toHaveBeenCalledWith('{"n":2', 2);
  });
});
