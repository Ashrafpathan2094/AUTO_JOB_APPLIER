import { join } from 'node:path';
import { OpenAiCompatibleClient } from '../ai/openai-compatible-client';
import { ProviderChain } from '../ai/provider-chain';
import { ProviderStateStore } from '../ai/provider-state';
import { AiAnswerer } from '../answering/ai-answerer';
import { AnswerService } from '../answering/answer-service';
import { CacheAnswerer } from '../answering/cache-answerer';
import { HumanAnswerer } from '../answering/human-answerer';
import { RuleAnswerer } from '../answering/rule-answerer';
import { loadConfig } from '../config/env';
import { loadProfile, renderProfileForPrompt } from '../config/profile';
import { createLogger, type Logger } from '../core/logger';
import { CHOICE_TYPES, type QuestionAnswerer } from '../core/types';
import { NaukriPortal } from '../portals/naukri/naukri-portal';
import { createTerminalPrompt, waitForEnter } from '../runner/pause';
import { runApply } from '../runner/run';
import { ApplicationStore } from '../storage/application-store';
import { QaStore } from '../storage/qa-store';

/**
 * The answerer the portal calls for each question. A choice question with no options cannot be filled, so it is reported
 * as unanswered without asking the answer tiers, which would only spend provider calls on it. Every answer the tiers give
 * is remembered for the cache tier.
 */
export function buildAnswerer(service: QuestionAnswerer, cache: Pick<CacheAnswerer, 'remember'>, log: Logger): QuestionAnswerer {
  return async (question, context) => {
    if (CHOICE_TYPES.has(question.type) && (question.options?.length ?? 0) === 0) {
      log.warn(`naukri: no options were read for a ${question.type} question, so it cannot be answered: ${question.text}`);
      return { kind: 'unanswered' };
    }
    const result = await service(question, context);
    if (result.kind === 'answer') cache.remember(question, result.answer);
    return result;
  };
}

export async function run(): Promise<void> {
  const config = loadConfig();
  const log = createLogger(config.run.logLevel);
  const profile = loadProfile(config.profilePath);
  const dataDir = config.run.dataDir;

  const applications = new ApplicationStore(join(dataDir, 'applications.jsonl'), log);
  const qaStore = new QaStore(join(dataDir, 'qa-log.jsonl'), log);

  const chain = new ProviderChain(config.ai.providers, new OpenAiCompatibleClient(), new ProviderStateStore(join(dataDir, 'ai-state.json')), {
    baseCooldownSeconds: config.ai.baseCooldownSeconds,
    maxCooldownSeconds: config.ai.maxCooldownSeconds,
    timeoutMs: config.ai.timeoutMs,
    log,
  });
  await chain.init();

  const prompt = createTerminalPrompt();
  const cache = new CacheAnswerer(await qaStore.latestByKey(), config.ai.minConfidence);
  const service = new AnswerService(
    [
      new RuleAnswerer(profile.defaultAnswers),
      cache,
      new AiAnswerer(chain, renderProfileForPrompt(profile), config.ai.minConfidence, log),
      new HumanAnswerer(prompt, config.run.pauseOnUnknownQuestion),
    ],
    log,
  );
  const answer = buildAnswerer(service.answer, cache, log);

  // runApply closes the portal, and with it the browser, on every way out of the run.
  const portal = new NaukriPortal({ config, log, waitForEnter: (message) => waitForEnter(message, prompt) });

  let interrupted = false;
  process.once('SIGINT', () => {
    interrupted = true;
    log.warn('interrupt received, finishing the current job before stopping');
  });

  const summary = await runApply({ config, portal, answer, applications, qaStore, log, shouldStop: () => interrupted });
  console.log('');
  console.log(`Run ${summary.runId}${config.run.dryRun ? ' (dry run)' : ''}: applied ${summary.applied}, skipped ${summary.skipped}, failed ${summary.failed}`);
  if (summary.stoppedBecause) console.log(`Stopped: ${summary.stoppedBecause}`);
  console.log(`Records: ${join(dataDir, 'applications.jsonl')}`);
}
