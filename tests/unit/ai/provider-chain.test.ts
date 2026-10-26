import { describe, expect, it, vi } from 'vitest';
import { cooldownSeconds, ProviderChain } from '../../../src/ai/provider-chain';
import type { ProviderStateFile, ProviderStatePersistence } from '../../../src/ai/provider-state';
import { AllProvidersExhausted, ProviderError, type ChatClient, type ProviderErrorKind } from '../../../src/ai/types';
import type { AiProviderConfig } from '../../../src/config/env';
import type { Logger } from '../../../src/core/logger';

type Scripted = string | ProviderError | (() => string | ProviderError);

class FakeClient implements ChatClient {
  calls: string[] = [];
  constructor(private readonly script: Record<string, Scripted[]>) {}
  async complete(provider: AiProviderConfig): Promise<string> {
    this.calls.push(provider.name);
    const scripted = this.script[provider.name]?.shift();
    const next = typeof scripted === 'function' ? scripted() : scripted;
    if (next === undefined) throw new ProviderError(provider.name, 'transient', 'no scripted reply');
    if (next instanceof ProviderError) throw next;
    return next;
  }
}

class MemoryStore implements ProviderStatePersistence {
  state: ProviderStateFile = { providers: {} };
  async load() {
    return this.state;
  }
  async save(state: ProviderStateFile) {
    this.state = JSON.parse(JSON.stringify(state));
  }
}

class FailingSaveStore extends MemoryStore {
  async save(): Promise<void> {
    throw new Error('disk full');
  }
}

const provider = (name: string): AiProviderConfig => ({ name, baseUrl: `https://${name}.test/v1`, apiKey: 'k', model: `${name}-model` });
const providers = [provider('groq'), provider('gemini'), provider('openrouter')];
const fail = (name: string, kind: ProviderErrorKind, retryAfterSeconds?: number) =>
  new ProviderError(name, kind, kind, undefined, retryAfterSeconds);
const messages = [{ role: 'user' as const, content: 'hi' }];

async function makeChain(script: Record<string, Scripted[]>, clock = { now: new Date('2026-10-25T10:00:00Z') }, store = new MemoryStore(), log?: Logger) {
  const client = new FakeClient(script);
  const chain = new ProviderChain(providers, client, store, {
    baseCooldownSeconds: 60,
    maxCooldownSeconds: 3600,
    timeoutMs: 1000,
    now: () => clock.now,
    log,
  });
  await chain.init();
  return { chain, client, store, clock };
}

describe('cooldownSeconds', () => {
  const opts = { baseCooldownSeconds: 60, maxCooldownSeconds: 3600 };
  it('doubles per consecutive rate limit and caps at the maximum', () => {
    expect(cooldownSeconds('rate_limited', 1, undefined, opts)).toBe(60);
    expect(cooldownSeconds('rate_limited', 2, undefined, opts)).toBe(120);
    expect(cooldownSeconds('rate_limited', 3, undefined, opts)).toBe(240);
    expect(cooldownSeconds('rate_limited', 20, undefined, opts)).toBe(3600);
  });
  it('prefers retry-after when present', () => {
    expect(cooldownSeconds('rate_limited', 5, 15, opts)).toBe(15);
  });
  it('uses the maximum for exhausted and thirty seconds for transient', () => {
    expect(cooldownSeconds('exhausted', 0, undefined, opts)).toBe(3600);
    expect(cooldownSeconds('transient', 0, undefined, opts)).toBe(30);
    expect(cooldownSeconds('empty', 0, undefined, opts)).toBe(30);
  });
});

describe('ProviderChain', () => {
  it('uses the first provider when it succeeds', async () => {
    const { chain, client } = await makeChain({ groq: ['hello'] });
    expect(await chain.complete(messages)).toEqual({ text: 'hello', provider: 'groq', model: 'groq-model' });
    expect(client.calls).toEqual(['groq']);
  });

  it('falls through on a rate limit and cools the first provider down', async () => {
    const { chain, client, store } = await makeChain({ groq: [fail('groq', 'rate_limited')], gemini: ['from gemini'] });
    expect((await chain.complete(messages)).provider).toBe('gemini');
    expect(client.calls).toEqual(['groq', 'gemini']);
    expect(store.state.providers.groq.cooldownUntil).toBe('2026-10-25T10:01:00.000Z');
    expect(store.state.providers.groq.totals).toEqual({ calls: 1, successes: 0, rateLimits: 1, failures: 0 });
    expect(store.state.providers.gemini.totals.successes).toBe(1);
  });

  it('skips a cooling provider without calling it, then uses it again after the cooldown', async () => {
    const clock = { now: new Date('2026-10-25T10:00:00Z') };
    const { chain, client } = await makeChain({ groq: [fail('groq', 'rate_limited'), 'groq again'], gemini: ['g1', 'g2'] }, clock);
    await chain.complete(messages);
    clock.now = new Date('2026-10-25T10:00:30Z');
    expect((await chain.complete(messages)).provider).toBe('gemini');
    clock.now = new Date('2026-10-25T10:01:01Z');
    expect((await chain.complete(messages)).text).toBe('groq again');
    expect(client.calls).toEqual(['groq', 'gemini', 'gemini', 'groq']);
  });

  it('doubles the cooldown on consecutive rate limits and resets it on success', async () => {
    const clock = { now: new Date('2026-10-25T10:00:00Z') };
    const { chain, store } = await makeChain(
      { groq: [fail('groq', 'rate_limited'), fail('groq', 'rate_limited'), 'ok'], gemini: ['g', 'g'] },
      clock,
    );
    await chain.complete(messages);
    clock.now = new Date('2026-10-25T10:02:00Z');
    await chain.complete(messages);
    expect(store.state.providers.groq.cooldownUntil).toBe('2026-10-25T10:04:00.000Z');
    clock.now = new Date('2026-10-25T10:05:00Z');
    await chain.complete(messages);
    expect(store.state.providers.groq.consecutiveRateLimits).toBe(0);
    expect(store.state.providers.groq.cooldownUntil).toBeNull();
  });

  it('honours retry-after', async () => {
    const { chain, store } = await makeChain({ groq: [fail('groq', 'rate_limited', 7)], gemini: ['g'] });
    await chain.complete(messages);
    expect(store.state.providers.groq.cooldownUntil).toBe('2026-10-25T10:00:07.000Z');
  });

  it('applies the maximum cooldown when a provider is exhausted', async () => {
    const { chain, store } = await makeChain({ groq: [fail('groq', 'exhausted')], gemini: ['g'] });
    await chain.complete(messages);
    expect(store.state.providers.groq.cooldownUntil).toBe('2026-10-25T11:00:00.000Z');
  });

  it('disables a provider with a bad key for the rest of the run without persisting it', async () => {
    const { chain, client, store } = await makeChain({ groq: [fail('groq', 'bad_key')], gemini: ['g1', 'g2'] });
    await chain.complete(messages);
    await chain.complete(messages);
    expect(client.calls).toEqual(['groq', 'gemini', 'gemini']);
    expect(chain.snapshot()[0].disabled).toContain('bad key');
    expect(store.state.providers.groq.cooldownUntil).toBeNull();
  });

  it('disables a provider after three client errors', async () => {
    const errs = [fail('groq', 'client_error'), fail('groq', 'client_error'), fail('groq', 'client_error')];
    const { chain, client } = await makeChain({ groq: errs, gemini: ['g', 'g', 'g', 'g'] });
    for (let i = 0; i < 4; i += 1) await chain.complete(messages);
    expect(client.calls.filter((c) => c === 'groq')).toHaveLength(3);
    expect(chain.snapshot()[0].disabled).toContain('client errors');
  });

  it('skips excluded providers', async () => {
    const { chain, client } = await makeChain({ groq: ['no'], gemini: ['yes'] });
    expect((await chain.complete(messages, { exclude: ['groq'] })).text).toBe('yes');
    expect(client.calls).toEqual(['gemini']);
  });

  it('throws AllProvidersExhausted with every reason when nothing is available', async () => {
    const { chain } = await makeChain({
      groq: [fail('groq', 'rate_limited')],
      gemini: [fail('gemini', 'transient')],
      openrouter: [fail('openrouter', 'exhausted')],
    });
    await expect(chain.complete(messages)).rejects.toThrowError(AllProvidersExhausted);
    await expect(chain.complete(messages)).rejects.toThrowError(/groq: cooling down.*gemini: cooling down.*openrouter: cooling down/s);
  });

  it('throws AllProvidersExhausted at once, without calling anyone, when no providers are configured', async () => {
    const client = new FakeClient({});
    const chain = new ProviderChain([], client, new MemoryStore(), { baseCooldownSeconds: 60, maxCooldownSeconds: 3600, timeoutMs: 1000 });
    await chain.init();
    await expect(chain.complete(messages)).rejects.toBeInstanceOf(AllProvidersExhausted);
    await expect(chain.complete(messages)).rejects.toThrow(/no providers configured/);
    expect(client.calls).toEqual([]);
    expect(chain.snapshot()).toEqual([]);
  });

  it('targets a single provider with completeWith', async () => {
    const { chain, client } = await makeChain({ gemini: ['only gemini'] });
    expect((await chain.completeWith('gemini', messages)).text).toBe('only gemini');
    expect(client.calls).toEqual(['gemini']);
    await expect(chain.completeWith('nope', messages)).rejects.toThrowError(/unknown provider/);
  });

  it('respects a cooldown persisted by an earlier instance', async () => {
    const store = new MemoryStore();
    const first = await makeChain({ groq: [fail('groq', 'rate_limited')], gemini: ['g'] }, undefined, store);
    await first.chain.complete(messages);
    const second = await makeChain({ groq: ['should not be called'], gemini: ['g2'] }, undefined, store);
    expect((await second.chain.complete(messages)).text).toBe('g2');
    expect(second.client.calls).toEqual(['gemini']);
  });

  it('a save failure does not discard a successful reply', async () => {
    const warn = vi.fn();
    const log: Logger = { level: 'debug', debug: vi.fn(), info: vi.fn(), warn, error: vi.fn() };
    const { chain, client } = await makeChain({ groq: ['hello'] }, undefined, new FailingSaveStore(), log);
    expect(await chain.complete(messages)).toEqual({ text: 'hello', provider: 'groq', model: 'groq-model' });
    expect(client.calls).toEqual(['groq']);
    expect(warn).toHaveBeenCalledTimes(1);
    expect(warn).toHaveBeenCalledWith(expect.stringContaining('could not save provider state'));
  });

  it('a save failure does not mask a provider error', async () => {
    const { chain } = await makeChain(
      { groq: [fail('groq', 'rate_limited')], gemini: ['g'] },
      undefined,
      new FailingSaveStore(),
    );
    expect((await chain.complete(messages)).provider).toBe('gemini');
    // gemini and openrouter have no replies left, so the second call finds nothing that can answer
    const error = await chain.complete(messages).catch((err: unknown) => err);
    expect(error).toBeInstanceOf(AllProvidersExhausted);
    expect((error as Error).message).not.toContain('undefined');
  });

  it('anchors the cooldown to when the failed call settled, not when it started', async () => {
    const clock = { now: new Date('2026-10-25T10:00:00Z') };
    const timesOut = () => {
      clock.now = new Date('2026-10-25T10:00:30Z');
      return fail('groq', 'transient');
    };
    const { chain, client, store } = await makeChain({ groq: [timesOut], gemini: ['g1', 'g2'] }, clock);
    await chain.complete(messages);
    expect(store.state.providers.groq.cooldownUntil).toBe('2026-10-25T10:01:00.000Z');
    clock.now = new Date('2026-10-25T10:00:45Z');
    expect((await chain.complete(messages)).text).toBe('g2');
    expect(client.calls).toEqual(['groq', 'gemini', 'gemini']);
  });
});
