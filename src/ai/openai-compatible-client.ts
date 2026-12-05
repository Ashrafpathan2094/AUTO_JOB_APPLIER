import type { AiProviderConfig } from '../config/env';
import { ProviderError, type ChatClient, type ChatMessage, type ChatOptions, type ChatReply, type TokenUsage, type ProviderErrorKind } from './types';

export function classifyHttpError(status: number, body: string): ProviderErrorKind {
  if (status === 429) return 'rate_limited';
  if (status === 402) return 'exhausted';
  if (status === 403 && /quota|credit|billing|exhaust/i.test(body)) return 'exhausted';
  if (status === 401) return 'bad_key';
  if (status === 408 || status >= 500) return 'transient';
  return 'client_error';
}

export function parseRetryAfter(header: string | null, now: Date = new Date()): number | undefined {
  if (!header) return undefined;
  const trimmed = header.trim();
  if (/^\d+$/.test(trimmed)) return Math.max(1, Number(trimmed));
  const at = Date.parse(trimmed);
  if (Number.isNaN(at)) return undefined;
  return Math.max(1, Math.ceil((at - now.getTime()) / 1000));
}

function scrub(text: string, apiKey: string): string {
  return apiKey ? text.replaceAll(apiKey, '[redacted]') : text;
}

// Rejects as soon as the signal aborts, even when `pending` never settles.
function untilAborted<T>(pending: Promise<T>, signal: AbortSignal): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const onAbort = () => reject(new DOMException('aborted', 'AbortError'));
    if (signal.aborted) onAbort();
    else signal.addEventListener('abort', onAbort, { once: true });
    pending.then(resolve, reject).finally(() => signal.removeEventListener('abort', onAbort));
  });
}

/**
 * How many tokens a reply may use when the call names no budget. A reasoning model thinks before it answers, and the
 * thinking counts against the budget, so this leaves room for both.
 */
const DEFAULT_MAX_TOKENS = 1024;

interface ChatCompletionResponse {
  choices?: Array<{ message?: { content?: unknown }; finish_reason?: unknown }>;
  usage?: {
    prompt_tokens?: unknown;
    prompt_tokens_details?: { cached_tokens?: unknown };
    completion_tokens?: unknown;
    completion_tokens_details?: { reasoning_tokens?: unknown };
    total_tokens?: unknown;
  };
}

/**
 * The text of a reply's content: the string itself, or the text parts of a list of parts joined in order, which is the
 * shape some providers use. Parts that are not text are left out. Anything else holds no text.
 */
function replyText(content: unknown): string | undefined {
  if (typeof content === 'string') return content;
  if (!Array.isArray(content)) return undefined;
  return content
    .map((part: unknown) => {
      const { type, text } = (part ?? {}) as { type?: unknown; text?: unknown };
      return type === 'text' && typeof text === 'string' ? text : '';
    })
    .join('');
}

/** A count of tokens from a reply: a finite number of zero or more, else undefined, since any provider may send it or not. */
const tokenCount = (value: unknown): number | undefined => (typeof value === 'number' && Number.isFinite(value) && value >= 0 ? value : undefined);

/** The token counts a reply carries (see TokenUsage), or undefined when it carries none. Never throws. */
export function promptUsage(usage: ChatCompletionResponse['usage']): TokenUsage | undefined {
  const counts: TokenUsage = {};
  const promptTokens = tokenCount(usage?.prompt_tokens);
  const cachedTokens = tokenCount(usage?.prompt_tokens_details?.cached_tokens);
  const completionTokens = tokenCount(usage?.completion_tokens);
  const reasoningTokens = tokenCount(usage?.completion_tokens_details?.reasoning_tokens);
  const totalTokens = tokenCount(usage?.total_tokens);
  if (promptTokens !== undefined) counts.promptTokens = promptTokens;
  if (cachedTokens !== undefined) counts.cachedTokens = cachedTokens;
  if (completionTokens !== undefined) counts.completionTokens = completionTokens;
  if (reasoningTokens !== undefined) counts.reasoningTokens = reasoningTokens;
  if (totalTokens !== undefined) counts.totalTokens = totalTokens;
  return Object.keys(counts).length === 0 ? undefined : counts;
}

/** Why a reply that stopped at its token limit has no answer in it, with the counts the provider reported. */
function cutOffMessage(usage: ChatCompletionResponse['usage']): string {
  const completion = tokenCount(usage?.completion_tokens);
  const reasoning = tokenCount(usage?.completion_tokens_details?.reasoning_tokens);
  const details = ['finish_reason length'];
  if (completion !== undefined) details.push(`${completion} completion tokens`);
  if (reasoning !== undefined) details.push(completion !== undefined ? `${reasoning} of them reasoning` : `${reasoning} reasoning tokens`);
  return `reply was cut off before any answer (${details.join(', ')}; raise AI_MAX_TOKENS)`;
}

export class OpenAiCompatibleClient implements ChatClient {
  constructor(private readonly fetchFn: typeof fetch = fetch) {}

  async complete(provider: AiProviderConfig, messages: ChatMessage[], options: ChatOptions): Promise<ChatReply> {
    const url = `${provider.baseUrl.replace(/\/+$/, '')}/chat/completions`;
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), options.timeoutMs);
    const timedOut = () => new ProviderError(provider.name, 'transient', `timed out after ${options.timeoutMs}ms`);
    try {
      let response: Response;
      try {
        response = await this.fetchFn(url, {
          method: 'POST',
          headers: {
            'content-type': 'application/json',
            authorization: `Bearer ${provider.apiKey}`,
          },
          body: JSON.stringify({
            model: provider.model,
            messages,
            temperature: options.temperature ?? 0.1,
            max_tokens: options.maxTokens ?? DEFAULT_MAX_TOKENS,
          }),
          signal: controller.signal,
        });
      } catch (err) {
        if (controller.signal.aborted) throw timedOut();
        const reason = err instanceof Error ? err.message : String(err);
        throw new ProviderError(provider.name, 'transient', `network error: ${scrub(reason, provider.apiKey)}`);
      }

      if (!response.ok) {
        const body = await untilAborted(response.text(), controller.signal).catch(() => '');
        if (controller.signal.aborted) throw timedOut();
        const kind = classifyHttpError(response.status, body);
        throw new ProviderError(
          provider.name,
          kind,
          `HTTP ${response.status}: ${scrub(body, provider.apiKey).slice(0, 200)}`,
          response.status,
          parseRetryAfter(response.headers.get('retry-after')),
        );
      }

      let json: ChatCompletionResponse;
      try {
        json = (await untilAborted(response.json(), controller.signal)) as ChatCompletionResponse;
      } catch {
        if (controller.signal.aborted) throw timedOut();
        throw new ProviderError(provider.name, 'empty', 'reply body was not JSON', response.status);
      }
      const choice = json?.choices?.[0];
      const text = replyText(choice?.message?.content);
      if (text === undefined || text.trim() === '') {
        const message = choice?.finish_reason === 'length' ? cutOffMessage(json?.usage) : 'reply had no content';
        throw new ProviderError(provider.name, 'empty', message, response.status);
      }
      const usage = promptUsage(json?.usage);
      return usage === undefined ? { text } : { text, usage };
    } finally {
      clearTimeout(timer);
    }
  }
}
