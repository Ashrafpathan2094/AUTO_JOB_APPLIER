import type { AiProviderConfig } from '../config/env';
import { ProviderError, type ChatClient, type ChatMessage, type ChatOptions, type ProviderErrorKind } from './types';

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

interface ChatCompletionResponse {
  choices?: Array<{ message?: { content?: unknown } }>;
}

export class OpenAiCompatibleClient implements ChatClient {
  constructor(private readonly fetchFn: typeof fetch = fetch) {}

  async complete(provider: AiProviderConfig, messages: ChatMessage[], options: ChatOptions): Promise<string> {
    const url = `${provider.baseUrl.replace(/\/+$/, '')}/chat/completions`;
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), options.timeoutMs);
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
          max_tokens: options.maxTokens ?? 200,
        }),
        signal: controller.signal,
      });
    } catch (err) {
      const reason = err instanceof Error ? err.message : String(err);
      const detail = controller.signal.aborted ? `timed out after ${options.timeoutMs}ms` : `network error: ${reason}`;
      throw new ProviderError(provider.name, 'transient', detail);
    } finally {
      clearTimeout(timer);
    }

    if (!response.ok) {
      const body = await response.text().catch(() => '');
      const kind = classifyHttpError(response.status, body);
      throw new ProviderError(
        provider.name,
        kind,
        `HTTP ${response.status}: ${body.slice(0, 200)}`,
        response.status,
        parseRetryAfter(response.headers.get('retry-after')),
      );
    }

    let json: ChatCompletionResponse;
    try {
      json = (await response.json()) as ChatCompletionResponse;
    } catch {
      throw new ProviderError(provider.name, 'empty', 'reply body was not JSON', response.status);
    }
    const content = json.choices?.[0]?.message?.content;
    if (typeof content !== 'string' || content.trim() === '') {
      throw new ProviderError(provider.name, 'empty', 'reply had no content', response.status);
    }
    return content;
  }
}
