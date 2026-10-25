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

export interface ChatResult {
  text: string;
  provider: string;
  model: string;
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
  complete(provider: AiProviderConfig, messages: ChatMessage[], options: ChatOptions): Promise<string>;
}
