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
 * The prompt's tokens as the provider counted them in its reply (`usage.prompt_tokens`), and how many of them it served from
 * its prompt cache (`usage.prompt_tokens_details.cached_tokens`; Groq caches its gpt-oss models' prompts by itself,
 * console.groq.com/docs/prompt-caching). A count the reply did not carry as a finite number of zero or more is left out.
 */
export interface PromptUsage {
  promptTokens?: number;
  cachedTokens?: number;
}

/** A provider's reply: its text, and what it said about the prompt's tokens when it said anything. */
export interface ChatReply {
  text: string;
  usage?: PromptUsage;
}

export interface ChatResult {
  text: string;
  provider: string;
  model: string;
  /** The prompt's token counts the reply carried; undefined when it carried neither. */
  usage?: PromptUsage;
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
