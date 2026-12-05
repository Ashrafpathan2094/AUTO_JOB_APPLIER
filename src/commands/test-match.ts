import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { OpenAiCompatibleClient } from '../ai/openai-compatible-client';
import { candidateFor } from '../ai/prompt';
import { chainOptionsFromConfig, ProviderChain } from '../ai/provider-chain';
import { ProviderStateStore } from '../ai/provider-state';
import type { CommandContext } from '../cli';
import { loadConfig } from '../config/env';
import { loadProfile } from '../config/profile';
import { loadResumeText } from '../config/resume';
import { createLogger } from '../core/logger';
import { stripTerminalControls } from '../core/terminal-text';
import { JobMatcher } from '../matching/job-matcher';
import { AI_USAGE_FILE, AiUsageStore } from '../storage/ai-usage-store';
import { NO_PROVIDERS_LINE } from './test-ai';

export const NO_FILE_LINE =
  'Give the path of a text file: its first line is the job title (with " at <company>" after it when there is one), the rest the description.';

/** Text from a model reply is untrusted: one line, with terminal controls taken out. */
const oneLine = (text: string): string => stripTerminalControls(text.trim()).replace(/\n/g, ' ');

const listLine = (items: string[] | undefined): string => (items && items.length > 0 ? items.map(oneLine).join('; ') : '-');

/** Scores one description once and returns the exit code: 0 when a score was made, 1 when none could be. Nothing is stored. */
export async function runTestMatch(deps: {
  matcher: JobMatcher;
  minScore: number;
  title: string;
  company: string;
  description: string;
  out: (line: string) => void;
}): Promise<number> {
  const { matcher, minScore, title, company, description, out } = deps;
  const outcome = await matcher.score({
    job: { portal: 'naukri', id: 'test', title, company, url: '' },
    description,
  });
  if (outcome.kind === 'invalid') {
    out(`No score: the reply from ${oneLine(outcome.provider)} was not a usable score.`);
    return 1;
  }
  if (outcome.kind === 'unavailable') {
    out(`No score: ${oneLine(outcome.reason)}`);
    return 1;
  }
  const { match } = outcome;
  out(`Provider: ${match.provider} (${match.model})`);
  out(`Score: ${match.score} of 100`);
  out(`Summary: ${oneLine(match.summary)}`);
  out(`Met: ${listLine(match.met)}`);
  out(`Gaps: ${listLine(match.gaps)}`);
  out(
    match.score >= minScore
      ? `Verdict: apply (at or above AI_MATCH_MIN_SCORE=${minScore})`
      : `Verdict: skip (below AI_MATCH_MIN_SCORE=${minScore})`,
  );
  return 0;
}

/** The first line is the title, split on its last " at " into title and company; the rest is the description. */
function parseJobFile(text: string): { title: string; company: string; description: string } {
  const lines = text.replace(/\r\n/g, '\n').split('\n');
  const first = (lines.shift() ?? '').trim();
  const at = first.lastIndexOf(' at ');
  const title = at === -1 ? first : first.slice(0, at).trim();
  const company = at === -1 ? '(not given)' : first.slice(at + ' at '.length).trim() || '(not given)';
  return { title, company, description: lines.join('\n').trim() };
}

/** The AI is shared by every site, so the site is of no use here. */
export async function run(context: CommandContext): Promise<number> {
  // Like test-ai, this does not search, so NAUKRI_KEYWORDS may be missing.
  const config = loadConfig({ requireKeywords: false });
  if (!context.file) {
    console.log(NO_FILE_LINE);
    return 2;
  }
  let text: string;
  try {
    text = readFileSync(context.file, 'utf8');
  } catch (err) {
    console.log(`Cannot read the file: ${stripTerminalControls(err instanceof Error ? err.message : String(err))}`);
    return 1;
  }
  const log = createLogger(config.run.logLevel);
  const chain = new ProviderChain(
    config.ai.providers,
    new OpenAiCompatibleClient(),
    new ProviderStateStore(join(config.run.dataDir, 'ai-state.json')),
    chainOptionsFromConfig(config.ai, log, { store: new AiUsageStore(join(config.run.dataDir, AI_USAGE_FILE), log), command: 'test-match' }),
  );
  await chain.init();
  if (chain.snapshot().length === 0) {
    console.log(NO_PROVIDERS_LINE);
    return 1;
  }
  const candidate = candidateFor(loadProfile(config.profilePath), loadResumeText(config.resumePath, log));
  const job = parseJobFile(text);
  return runTestMatch({
    matcher: new JobMatcher(chain, candidate, { log }),
    minScore: config.ai.matchMinScore,
    ...job,
    out: (line) => console.log(line),
  });
}
