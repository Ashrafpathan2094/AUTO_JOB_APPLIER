import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { emptyProviderState, ProviderStateStore, type ProviderStateFile } from '../../../src/ai/provider-state';

let dir: string;
beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), 'jaa-state-'));
});
afterEach(async () => {
  await rm(dir, { recursive: true, force: true });
});

describe('ProviderStateStore', () => {
  it('returns an empty state when the file is missing', async () => {
    expect(await new ProviderStateStore(join(dir, 'ai-state.json')).load()).toEqual({ providers: {} });
  });

  it('round-trips state and leaves no temp file behind', async () => {
    const path = join(dir, 'nested', 'ai-state.json');
    const store = new ProviderStateStore(path);
    const entry = { ...emptyProviderState(), cooldownUntil: '2026-10-25T10:01:00.000Z', consecutiveRateLimits: 1 };
    await store.save({ providers: { groq: entry } });
    expect(await store.load()).toEqual({ providers: { groq: entry } });
    expect(await readdir(join(dir, 'nested'))).toEqual(['ai-state.json']);
    expect(JSON.parse(await readFile(path, 'utf8')).providers.groq.consecutiveRateLimits).toBe(1);
  });

  it('treats a corrupt file as empty', async () => {
    const path = join(dir, 'ai-state.json');
    await writeFile(path, '{not json', 'utf8');
    expect(await new ProviderStateStore(path).load()).toEqual({ providers: {} });
  });

  it('serializes overlapping saves so the last call wins and leaves no temp file', async () => {
    const path = join(dir, 'ai-state.json');
    const store = new ProviderStateStore(path);
    const large: ProviderStateFile = { providers: {} };
    for (let i = 0; i < 60; i++) {
      large.providers[`provider-${i}`] = { ...emptyProviderState(), consecutiveRateLimits: i };
    }
    const small: ProviderStateFile = { providers: { groq: { ...emptyProviderState(), consecutiveRateLimits: 1 } } };
    for (let round = 0; round < 10; round++) {
      await Promise.all([store.save(large), store.save(small)]);
      expect(await store.load()).toEqual(small);
    }
    expect(await readdir(dir)).toEqual(['ai-state.json']);
  });
});
