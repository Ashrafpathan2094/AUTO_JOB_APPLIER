import type { Logger } from '../core/logger';
import type { ProviderErrorKind } from '../ai/types';
import { appendJsonl, readJsonl } from './jsonl';

/** The file in the data folder that keeps one line for every AI call: when, what for, which provider, and its tokens. */
export const AI_USAGE_FILE = 'ai-usage.jsonl';

/** What a call was for: the screening answer, its best guess, a Wellfound note, an email, a WhatsApp message, a job match, a LinkedIn post, or a test. */
export const USAGE_PURPOSES = ['answer', 'guess', 'note', 'email', 'whatsapp', 'match', 'company_site_match', 'post', 'test', 'other'] as const;
export type UsagePurpose = (typeof USAGE_PURPOSES)[number];

/**
 * One provider attempt. `about` is a reference to the job or post (`naukri:123456`, `post c1a2b3c4d5e6f7a8`), never an address,
 * a name, or text. The counts are the ones the provider reported; a count it did not report is left out.
 */
export interface AiUsageLine {
  at: string;
  command: string;
  runId?: string;
  purpose: UsagePurpose;
  /** Set when the call asked again after its first reply was refused. */
  correction?: true;
  about?: string;
  provider: string;
  model: string;
  ok: boolean;
  kind?: ProviderErrorKind;
  status?: number;
  ms: number;
  promptChars: number;
  replyChars?: number;
  promptTokens?: number;
  cachedTokens?: number;
  completionTokens?: number;
  reasoningTokens?: number;
  totalTokens?: number;
}

const isText = (value: unknown): value is string => typeof value === 'string';

const isNumber = (value: unknown): value is number => typeof value === 'number' && Number.isFinite(value);
const COUNT_FIELDS = ['status', 'ms', 'promptChars', 'replyChars', 'promptTokens', 'cachedTokens', 'completionTokens', 'reasoningTokens', 'totalTokens'] as const;

/**
 * The line as a usage line when it has the fields of one, or undefined when it does not fit. A hand-edited line whose `ok` is not
 * true or false, or whose count (a token count, the time, a length, or the status) is not a number, is skipped.
 */
function lineOf(value: unknown): AiUsageLine | undefined {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return undefined;
  const line = value as Record<string, unknown>;
  if (!isText(line.at) || !isText(line.command) || !isText(line.provider) || !isText(line.model)) return undefined;
  if (!isText(line.purpose) || !(USAGE_PURPOSES as readonly string[]).includes(line.purpose)) return undefined;
  if (typeof line.ok !== 'boolean' || !isNumber(line.ms) || !isNumber(line.promptChars)) return undefined;
  if (COUNT_FIELDS.some((field) => line[field] !== undefined && !isNumber(line[field]))) return undefined;
  return line as unknown as AiUsageLine;
}

/** `data/ai-usage.jsonl`: one line for every provider attempt, written by the provider chain. */
export class AiUsageStore {
  constructor(
    private readonly path: string,
    private readonly log: Logger,
  ) {}

  /** Every line, in the order written; a line that does not parse or fit is left out with a warning that names only its number. */
  async readAll(): Promise<AiUsageLine[]> {
    return readJsonl<AiUsageLine>(this.path, (_line, lineNumber) => this.log.warn(`ai-usage: skipped a line that does not parse (line ${lineNumber})`), {
      read: lineOf,
      onMisfit: (lineNumber) => this.log.warn(`ai-usage: skipped a line that does not fit (line ${lineNumber})`),
    });
  }

  async append(line: AiUsageLine): Promise<void> {
    await appendJsonl(this.path, line);
  }
}
