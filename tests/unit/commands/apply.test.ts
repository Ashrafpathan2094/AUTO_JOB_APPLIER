import { describe, expect, it } from 'vitest';
import { chainOptionsFromConfig, ProviderChain } from '../../../src/ai/provider-chain';
import type { ProviderStatePersistence } from '../../../src/ai/provider-state';
import { AllProvidersExhausted, type ChatClient, type ChatOptions } from '../../../src/ai/types';
import { AnswerService } from '../../../src/answering/answer-service';
import { CacheAnswerer } from '../../../src/answering/cache-answerer';
import type { ChainLike } from '../../../src/answering/ai-answerer';
import { buildAnswerer, buildAnswerTiers } from '../../../src/commands/apply';
import { parseConfig } from '../../../src/config/env';
import { parseProfile } from '../../../src/config/profile';
import { createLogger } from '../../../src/core/logger';
import { questionKey } from '../../../src/core/question-key';
import type { Answer, AnswerResult, JobRef, Question, QuestionAnswerer, QuestionType } from '../../../src/core/types';

const job: JobRef = { portal: 'naukri', id: '1', title: 'Dev', company: 'Co', url: 'https://www.naukri.com/job-listings-dev-co-1' };

function question(type: QuestionType, options?: string[]): Question {
  return { key: questionKey('Pick one', type, options), text: 'Pick one', type, options, required: true };
}

/** Stand-ins for the answer tiers and the cache, plus what they were asked and told to remember. */
function setup(result: AnswerResult = { kind: 'unanswered' }) {
  const asked: Question[] = [];
  const remembered: Array<{ question: Question; answer: Answer }> = [];
  const warnings: string[] = [];
  const service: QuestionAnswerer = async (q) => {
    asked.push(q);
    return result;
  };
  const warn = (...args: unknown[]) => void warnings.push(args.map(String).join(' '));
  const log = createLogger('debug', { debug() {}, info() {}, warn, error() {} });
  const answer = buildAnswerer(service, { remember: (q, a) => void remembered.push({ question: q, answer: a }) }, log);
  return { answer, asked, remembered, warnings };
}

describe('buildAnswerer', () => {
  it.each<[QuestionType, string[] | undefined]>([
    ['single', undefined],
    ['single', []],
    ['multi', undefined],
    ['multi', []],
    ['select', undefined],
    ['select', []],
  ])('reports a %s question with options %j as unanswered, without asking the tiers', async (type, options) => {
    const { answer, asked, remembered, warnings } = setup({ kind: 'answer', answer: { optionIndexes: [0], source: 'ai' } });
    expect(await answer(question(type, options), { job })).toEqual({ kind: 'unanswered' });
    expect(asked).toEqual([]);
    expect(remembered).toEqual([]);
    expect(warnings.join('\n')).toContain('Pick one');
  });

  it('asks the tiers about a choice question that has options and remembers the answer it gets', async () => {
    const given: AnswerResult = { kind: 'answer', answer: { optionIndexes: [1], source: 'ai', provider: 'groq', confidence: 0.9 } };
    const { answer, asked, remembered } = setup(given);
    const q = question('single', ['Yes', 'No']);
    expect(await answer(q, { job })).toBe(given);
    expect(asked).toEqual([q]);
    expect(remembered).toEqual([{ question: q, answer: given.answer }]);
  });

  it.each<AnswerResult>([{ kind: 'skip_job' }, { kind: 'stop_run' }, { kind: 'unanswered' }])(
    'passes a %j result through without remembering anything',
    async (result) => {
      const { answer, asked, remembered } = setup(result);
      expect(await answer(question('text'), { job })).toEqual(result);
      expect(asked).toHaveLength(1);
      expect(remembered).toEqual([]);
    },
  );

  it.each<QuestionType>(['text', 'number', 'date'])('does not treat a %s question without options as unfillable', async (type) => {
    const { answer, asked } = setup({ kind: 'answer', answer: { text: '5', source: 'rule' } });
    expect(await answer(question(type), { job })).toEqual({ kind: 'answer', answer: { text: '5', source: 'rule' } });
    expect(asked).toHaveLength(1);
  });
});

describe('buildAnswerTiers', () => {
  const profile = parseProfile(
    ['personal:', '  fullName: Test User', '  email: test@example.com', '  phone: "0000000000"', '  currentLocation: Pune', 'experience:', '  totalYears: 2'].join('\n'),
  );
  const withProviders = { NAUKRI_KEYWORDS: 'dev', AI_PROVIDERS: 'groq', AI_GROQ_API_KEY: 'k', AI_GROQ_MODEL: 'm' };
  const withoutProviders = { NAUKRI_KEYWORDS: 'dev', AI_PROVIDERS: 'none' };

  /** The tiers for a config, with a chain that counts how often it is asked and a prompt that answers every question. */
  function tiersFor(env: NodeJS.ProcessEnv) {
    let chainCalls = 0;
    const chain: ChainLike = {
      complete: async () => {
        chainCalls += 1;
        throw new AllProvidersExhausted('nobody can answer');
      },
      completeWith: async () => {
        chainCalls += 1;
        throw new AllProvidersExhausted('nobody can answer');
      },
    };
    const infos: string[] = [];
    const info = (...args: unknown[]) => void infos.push(args.map(String).join(' '));
    const log = createLogger('debug', { debug() {}, info, warn() {}, error() {} });
    const tiers = buildAnswerTiers({
      config: parseConfig(env),
      profile,
      chain,
      cache: new CacheAnswerer(new Map(), 0.6),
      prompt: async () => 'because',
      log,
      out: () => {},
    });
    return { tiers, infos, chainCalls: () => chainCalls };
  }

  it('puts the AI tier between the cache and the human tier when providers are configured', () => {
    const { tiers, infos } = tiersFor(withProviders);
    expect(tiers.map((tier) => tier.name)).toEqual(['rule', 'cache', 'ai', 'human']);
    expect(infos).toEqual([]);
  });

  it('leaves the AI tier out and says so once when AI_PROVIDERS is none', () => {
    const { tiers, infos } = tiersFor(withoutProviders);
    expect(tiers.map((tier) => tier.name)).toEqual(['rule', 'cache', 'human']);
    expect(infos).toHaveLength(1);
    expect(infos[0]).toContain('AI answers are off');
  });

  it('never asks the chain anything when there are no providers, and the human tier gets the question', async () => {
    const { tiers, chainCalls } = tiersFor(withoutProviders);
    const result = await new AnswerService(tiers).answer(question('text'), { job });
    expect(result).toMatchObject({ kind: 'answer', answer: { source: 'human', text: 'because' } });
    expect(chainCalls()).toBe(0);
  });

  it('asks the chain before the human tier when providers are configured', async () => {
    const { tiers, chainCalls } = tiersFor(withProviders);
    const result = await new AnswerService(tiers).answer(question('text'), { job });
    expect(result).toMatchObject({ kind: 'answer', answer: { source: 'human' } });
    expect(chainCalls()).toBe(1);
  });

  it('asks the providers for the token budget in the config when a question reaches the AI tier', async () => {
    const sent: ChatOptions[] = [];
    const client: ChatClient = {
      complete: async (_provider, _messages, options) => {
        sent.push(options);
        return '{"optionIndexes":[1],"confidence":0.9}';
      },
    };
    const config = parseConfig({ ...withProviders, AI_MAX_TOKENS: '2048' });
    const store: ProviderStatePersistence = { load: async () => ({ providers: {} }), save: async () => {} };
    const chain = new ProviderChain(config.ai.providers, client, store, chainOptionsFromConfig(config.ai));
    await chain.init();
    const tiers = buildAnswerTiers({
      config,
      profile,
      chain,
      cache: new CacheAnswerer(new Map(), 0.6),
      prompt: async () => 'unused',
      log: createLogger('error', { debug() {}, info() {}, warn() {}, error() {} }),
      out: () => {},
    });
    const result = await new AnswerService(tiers).answer(question('single', ['Yes', 'No']), { job });
    expect(result).toMatchObject({ kind: 'answer', answer: { source: 'ai', optionIndexes: [1] } });
    expect(sent.map((options) => options.maxTokens)).toEqual([2048]);
  });
});
