import type { AiProviderConfig } from '../config/env';

export interface ChatMessage {
  role: 'system' | 'user' | 'assistant';
  content: string;
}

export interface ChatOptions {
  timeoutMs: number;
  temperature?: number;
  maxTokens?: number;
}

/**
 * The tokens a call used as the provider counted them in its reply: the prompt's (`usage.prompt_tokens`), how many of them it
 * served from its prompt cache (`usage.prompt_tokens_details.cached_tokens`; Groq caches its gpt-oss models' prompts by itself,
 * console.groq.com/docs/prompt-caching), the reply's (`usage.completion_tokens`), how many of those were thinking
 * (`usage.completion_tokens_details.reasoning_tokens`), and the total (`usage.total_tokens`). A count the reply did not carry
 * as a finite number of zero or more is left out.
 */
export interface TokenUsage {
  promptTokens?: number;
  cachedTokens?: number;
  completionTokens?: number;
  reasoningTokens?: number;
  totalTokens?: number;
}

/** The name the prompt's two counts were first given; kept for the callers that use it. */
export type PromptUsage = TokenUsage;

/** A provider's reply: its text, and what it said about the prompt's tokens when it said anything. */
export interface ChatReply {
  text: string;
  usage?: TokenUsage;
}

export interface ChatResult {
  text: string;
  provider: string;
  model: string;
  /** The token counts the reply carried; undefined when it carried none. */
  usage?: TokenUsage;
}

export type ProviderErrorKind = 'rate_limited' | 'exhausted' | 'bad_key' | 'transient' | 'client_error' | 'empty';

export class ProviderError extends Error {
  constructor(
    public readonly provider: string,
    public readonly kind: ProviderErrorKind,
    message: string,
    public readonly status?: number,
    public readonly retryAfterSeconds?: number,
  ) {
    super(message);
    this.name = 'ProviderError';
  }
}

export class AllProvidersExhausted extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'AllProvidersExhausted';
  }
}

export interface ChatClient {
  complete(provider: AiProviderConfig, messages: ChatMessage[], options: ChatOptions): Promise<ChatReply>;
}
