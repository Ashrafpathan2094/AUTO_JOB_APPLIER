import { describe, expect, it } from 'vitest';
import { runTestAi, SAMPLE_QUESTION } from '../../../src/commands/test-ai';
import { ProviderChain } from '../../../src/ai/provider-chain';
import type { ProviderStateFile, ProviderStatePersistence } from '../../../src/ai/provider-state';
import type { ChatClient } from '../../../src/ai/types';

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
