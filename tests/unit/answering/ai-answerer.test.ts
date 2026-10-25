import { describe, expect, it } from 'vitest';
import { AiAnswerer, type ChainLike } from '../../../src/answering/ai-answerer';
import { AllProvidersExhausted, type ChatMessage, type ChatResult } from '../../../src/ai/types';
import type { Question } from '../../../src/core/types';

const context = { job: { portal: 'naukri' as const, id: '1', title: 'Dev', company: 'Co', url: 'https://x' } };
const question: Question = { key: 'k', text: 'Notice?', type: 'single', options: ['Immediate', '30 days'], required: true };

type Reply = ChatResult | Error;

class FakeChain implements ChainLike {
  completeCalls: Array<{ messages: ChatMessage[]; exclude?: string[] }> = [];
  completeWithCalls: Array<{ provider: string; messages: ChatMessage[] }> = [];
  constructor(
    private readonly completes: Reply[],
    private readonly completeWiths: Reply[] = [],
  ) {}
  async complete(messages: ChatMessage[], options?: { exclude?: string[] }): Promise<ChatResult> {
    // Copy the exclude list: the answerer mutates its own array after this call.
    this.completeCalls.push({ messages, exclude: options?.exclude ? [...options.exclude] : undefined });
    return this.next(this.completes);
  }
  async completeWith(provider: string, messages: ChatMessage[]): Promise<ChatResult> {
    this.completeWithCalls.push({ provider, messages });
    return this.next(this.completeWiths);
  }
  private next(list: Reply[]): ChatResult {
    const reply = list.shift();
    if (!reply) throw new Error('no scripted reply');
    if (reply instanceof Error) throw reply;
    return reply;
  }
}

const reply = (provider: string, text: string): ChatResult => ({ text, provider, model: `${provider}-model` });

describe('AiAnswerer', () => {
  it('returns a validated answer with provider details', async () => {
    const chain = new FakeChain([reply('groq', '{"optionIndexes":[1],"confidence":0.9}')]);
    const result = await new AiAnswerer(chain, 'summary: x', 0.6).answer(question, context);
    expect(result).toEqual({
      kind: 'answer',
      answer: { optionIndexes: [1], text: undefined, source: 'ai', provider: 'groq', model: 'groq-model', confidence: 0.9 },
    });
    expect(chain.completeCalls[0].messages[1].content).toContain('summary: x');
  });

  it('sends one correction to the same provider when the reply is invalid', async () => {
    const chain = new FakeChain([reply('groq', 'option 2 I think')], [reply('groq', '{"optionIndexes":[1],"confidence":0.8}')]);
    const result = await new AiAnswerer(chain, '', 0.6).answer(question, context);
    expect(result).toMatchObject({ kind: 'answer', answer: { optionIndexes: [1], provider: 'groq' } });
    expect(chain.completeWithCalls[0].provider).toBe('groq');
    expect(chain.completeWithCalls[0].messages.at(-2)).toEqual({ role: 'assistant', content: 'option 2 I think' });
    expect(chain.completeWithCalls[0].messages.at(-1)?.content).toContain('not a JSON object');
  });

  it('moves to the next provider after a failed correction, then gives up', async () => {
    const chain = new FakeChain(
      [reply('groq', 'bad'), reply('gemini', 'still bad')],
      [reply('groq', 'bad again'), reply('gemini', 'bad again')],
    );
    expect(await new AiAnswerer(chain, '', 0.6).answer(question, context)).toBeUndefined();
    expect(chain.completeCalls[1].exclude).toEqual(['groq']);
    expect(chain.completeWithCalls).toHaveLength(2);
  });

  it('treats an error during the correction as a failed correction', async () => {
    const chain = new FakeChain([reply('groq', 'bad'), reply('gemini', '{"optionIndexes":[0],"confidence":0.9}')], [new Error('boom')]);
    expect(await new AiAnswerer(chain, '', 0.6).answer(question, context)).toMatchObject({ kind: 'answer', answer: { provider: 'gemini' } });
  });

  it('returns undefined when every provider is exhausted', async () => {
    const chain = new FakeChain([new AllProvidersExhausted('none')]);
    expect(await new AiAnswerer(chain, '', 0.6).answer(question, context)).toBeUndefined();
  });

  it('returns undefined when confidence is below the minimum', async () => {
    const chain = new FakeChain([reply('groq', '{"optionIndexes":[1],"confidence":0.3}')]);
    expect(await new AiAnswerer(chain, '', 0.6).answer(question, context)).toBeUndefined();
  });
});
