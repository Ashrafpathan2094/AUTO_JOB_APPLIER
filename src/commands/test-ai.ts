import { join } from 'node:path';
import { OpenAiCompatibleClient } from '../ai/openai-compatible-client';
import { parseAnswer } from '../ai/parse-answer';
import { buildMessages, yamlCandidate } from '../ai/prompt';
import { chainOptionsFromConfig, ProviderChain } from '../ai/provider-chain';
import { ProviderStateStore } from '../ai/provider-state';
import type { CommandContext } from '../cli';
import { loadConfig } from '../config/env';
import { createLogger } from '../core/logger';
import { AI_USAGE_FILE, AiUsageStore } from '../storage/ai-usage-store';
import { questionKey } from '../core/question-key';
import { stripTerminalControls } from '../core/terminal-text';
import type { Question } from '../core/types';

const SAMPLE_OPTIONS = ['Immediate', '15 days', '30 days', '60 days or more'];

export const SAMPLE_QUESTION: Question = {
  key: questionKey('What is your notice period?', 'single', SAMPLE_OPTIONS),
  text: 'What is your notice period?',
  type: 'single',
  options: SAMPLE_OPTIONS,
  required: true,
};

const SAMPLE_PROFILE_YAML = ['experience:', '  totalYears: 2', '  noticePeriodDays: 30'].join('\n');

export const NO_PROVIDERS_LINE = 'No AI providers are configured (AI_PROVIDERS=none), so there is nothing to test.';

/** Tests the configured providers and returns the exit code: 1 when there are none to test, otherwise 0. */
export async function runTestAi(deps: { chain: ProviderChain; out: (line: string) => void }): Promise<number> {
  const { chain, out } = deps;
  if (chain.snapshot().length === 0) {
    out(NO_PROVIDERS_LINE);
    return 1;
  }
  const messages = buildMessages({
    candidate: yamlCandidate(SAMPLE_PROFILE_YAML),
    job: { title: 'Test job', company: 'Test company' },
    question: SAMPLE_QUESTION,
  });
  const result = await chain.complete(messages, { purpose: 'test' });
  const parsed = parseAnswer(result.text, SAMPLE_QUESTION);

  out(`Provider: ${result.provider} (${result.model})`);
  // The reply is untrusted model output: keep it on one line so it cannot pose as other output lines.
  out(`Raw reply: ${stripTerminalControls(result.text.trim()).replace(/\n/g, ' ')}`);
  if (parsed.ok) {
    const index = parsed.optionIndexes?.[0] ?? -1;
    out(`Parsed: option ${index} = "${SAMPLE_OPTIONS[index]}", confidence ${parsed.confidence}`);
  } else {
    out(`Parse problem: ${parsed.problem}`);
  }
  // The prompt's tokens and how many the provider took from its cache: run test-ai twice, and cached tokens on the second run
  // show the provider caching the prompt's fixed start.
  const shown = (count: number | undefined): string => (count === undefined ? 'not reported' : String(count));
  out(`Prompt tokens: ${shown(result.usage?.promptTokens)}, cached: ${shown(result.usage?.cachedTokens)}, completion: ${shown(result.usage?.completionTokens)}`);
  out('');
  out('Provider state:');
  for (const row of chain.snapshot()) {
    out(
      `  ${row.provider.padEnd(12)} model=${row.model} calls=${row.calls} successes=${row.successes} rateLimits=${row.rateLimits} failures=${row.failures}` +
        ` cooldownUntil=${row.cooldownUntil ?? '-'} disabled=${row.disabled ?? '-'}`,
    );
  }
  return 0;
}

/** The AI is shared by every site, so the site is of no use here. */
export async function run(_context: CommandContext): Promise<number> {
  // test-ai does not search, so NAUKRI_KEYWORDS may be missing. The AI settings are still required.
  const config = loadConfig({ requireKeywords: false });
  const log = createLogger(config.run.logLevel);
  const chain = new ProviderChain(
    config.ai.providers,
    new OpenAiCompatibleClient(),
    new ProviderStateStore(join(config.run.dataDir, 'ai-state.json')),
    chainOptionsFromConfig(config.ai, log, { store: new AiUsageStore(join(config.run.dataDir, AI_USAGE_FILE), log), command: 'test-ai' }),
  );
  await chain.init();
  return runTestAi({ chain, out: (line) => console.log(line) });
}
