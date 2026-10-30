import { describe, expect, it } from 'vitest';
import { NO_PROVIDERS_LINE, runTestAi, SAMPLE_QUESTION } from '../../../src/commands/test-ai';
import { chainOptionsFromConfig, ProviderChain } from '../../../src/ai/provider-chain';
import type { ProviderStateFile, ProviderStatePersistence } from '../../../src/ai/provider-state';
import type { ChatClient, ChatOptions } from '../../../src/ai/types';
import { parseConfig } from '../../../src/config/env';

class MemoryStore implements ProviderStatePersistence {
  state: ProviderStateFile = { providers: {} };
  async load() {
    return this.state;
  }
  async save(state: ProviderStateFile) {
    this.state = state;
  }
}

describe('runTestAi', () => {
  it('prints the provider, the raw reply, the parsed option, and a state table', async () => {
    const client: ChatClient = { complete: async () => '{"optionIndexes":[2],"confidence":0.9}' };
    const chain = new ProviderChain(
      [{ name: 'groq', baseUrl: 'https://groq.test/v1', apiKey: 'k', model: 'm' }],
      client,
      new MemoryStore(),
      { baseCooldownSeconds: 60, maxCooldownSeconds: 3600, timeoutMs: 1000 },
    );
    await chain.init();
    const lines: string[] = [];
    await runTestAi({ chain, out: (l) => lines.push(l) });
    const output = lines.join('\n');
    expect(output).toContain('Provider: groq (m)');
    expect(output).toContain('{"optionIndexes":[2],"confidence":0.9}');
    expect(output).toContain(`"${SAMPLE_QUESTION.options?.[2]}"`);
    expect(output).toContain('successes');
  });

  it('prints the parse problem when the reply is invalid', async () => {
    const client: ChatClient = { complete: async () => 'not json' };
    const chain = new ProviderChain(
      [{ name: 'groq', baseUrl: 'https://groq.test/v1', apiKey: 'k', model: 'm' }],
      client,
      new MemoryStore(),
      { baseCooldownSeconds: 60, maxCooldownSeconds: 3600, timeoutMs: 1000 },
    );
    await chain.init();
    const lines: string[] = [];
    await runTestAi({ chain, out: (l) => lines.push(l) });
    expect(lines.join('\n')).toContain('Parse problem:');
  });

  it('prints the raw reply on one line even when the reply contains a newline', async () => {
    const client: ChatClient = { complete: async () => '{"optionIndexes":[2],\n"confidence":0.9}' };
    const chain = new ProviderChain(
      [{ name: 'groq', baseUrl: 'https://groq.test/v1', apiKey: 'k', model: 'm' }],
      client,
      new MemoryStore(),
      { baseCooldownSeconds: 60, maxCooldownSeconds: 3600, timeoutMs: 1000 },
    );
    await chain.init();
    const lines: string[] = [];
    await runTestAi({ chain, out: (l) => lines.push(l) });
    const rawLine = lines.find((l) => l.startsWith('Raw reply:'));
    expect(rawLine).toBeDefined();
    expect(rawLine).not.toContain('\n');
    expect(rawLine).toBe('Raw reply: {"optionIndexes":[2], "confidence":0.9}');
  });
});

describe('runTestAi exit codes', () => {
  const chainOptions = { baseCooldownSeconds: 60, maxCooldownSeconds: 3600, timeoutMs: 1000 };

  it('prints one line and returns 1, without calling anyone, when no AI providers are configured', async () => {
    let calls = 0;
    const client: ChatClient = {
      complete: async () => {
        calls += 1;
        return '';
      },
    };
    const chain = new ProviderChain([], client, new MemoryStore(), chainOptions);
    await chain.init();
    const lines: string[] = [];
    expect(await runTestAi({ chain, out: (l) => lines.push(l) })).toBe(1);
    expect(lines).toEqual([NO_PROVIDERS_LINE]);
    expect(NO_PROVIDERS_LINE).toContain('No AI providers are configured');
    expect(calls).toBe(0);
  });

  it('returns 0 after testing a provider', async () => {
    const client: ChatClient = { complete: async () => '{"optionIndexes":[2],"confidence":0.9}' };
    const chain = new ProviderChain([{ name: 'groq', baseUrl: 'https://groq.test/v1', apiKey: 'k', model: 'm' }], client, new MemoryStore(), chainOptions);
    await chain.init();
    expect(await runTestAi({ chain, out: () => {} })).toBe(0);
  });
});

describe('runTestAi token budget', () => {
  const env = { NAUKRI_KEYWORDS: 'dev', AI_PROVIDERS: 'groq', AI_GROQ_API_KEY: 'k', AI_GROQ_MODEL: 'm' };

  /** What the sample question was sent with, for a chain built from these settings the way the command builds it. */
  async function optionsSent(settings: Record<string, string>): Promise<ChatOptions[]> {
    const sent: ChatOptions[] = [];
    const client: ChatClient = {
      complete: async (_provider, _messages, options) => {
        sent.push(options);
        return '{"optionIndexes":[2],"confidence":0.9}';
      },
    };
    const config = parseConfig({ ...env, ...settings });
    const chain = new ProviderChain(config.ai.providers, client, new MemoryStore(), chainOptionsFromConfig(config.ai));
    await chain.init();
    await runTestAi({ chain, out: () => {} });
    return sent;
  }

  it('sends the sample question with the token budget from AI_MAX_TOKENS', async () => {
    expect((await optionsSent({ AI_MAX_TOKENS: '2048' })).map((options) => options.maxTokens)).toEqual([2048]);
  });

  it('gives a reasoning model room to think when AI_MAX_TOKENS is not set', async () => {
    expect((await optionsSent({})).map((options) => options.maxTokens)).toEqual([1024]);
  });
});
