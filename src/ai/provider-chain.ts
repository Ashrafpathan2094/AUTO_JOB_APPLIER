import type { AiProviderConfig, Config } from '../config/env';
import type { Logger } from '../core/logger';
import { emptyProviderState, type ProviderStateEntry, type ProviderStateFile, type ProviderStatePersistence } from './provider-state';
import { AllProvidersExhausted, ProviderError, type ChatClient, type ChatMessage, type ChatReply, type ChatResult, type ProviderErrorKind } from './types';

export interface ProviderChainOptions {
  baseCooldownSeconds: number;
  maxCooldownSeconds: number;
  timeoutMs: number;
  /** How many tokens a reply may use when a call names no budget. Left out, the client's own default applies. */
  maxTokens?: number;
  log?: Logger;
  now?: () => Date;
}

/** The chain settings that come from the AI settings in the configuration. */
export function chainOptionsFromConfig(
  ai: Pick<Config['ai'], 'baseCooldownSeconds' | 'maxCooldownSeconds' | 'timeoutMs' | 'maxTokens'>,
  log?: Logger,
): ProviderChainOptions {
  return {
    baseCooldownSeconds: ai.baseCooldownSeconds,
    maxCooldownSeconds: ai.maxCooldownSeconds,
    timeoutMs: ai.timeoutMs,
    maxTokens: ai.maxTokens,
    log,
  };
}

export interface CompleteOptions {
  exclude?: string[];
  temperature?: number;
  maxTokens?: number;
}

export interface ProviderSnapshot {
  provider: string;
  model: string;
  cooldownUntil: string | null;
  disabled: string | null;
  calls: number;
  successes: number;
  rateLimits: number;
  failures: number;
}

const TRANSIENT_COOLDOWN_SECONDS = 30;
const MAX_CLIENT_ERRORS_PER_RUN = 3;

export function cooldownSeconds(
  kind: ProviderErrorKind,
  consecutiveRateLimits: number,
  retryAfterSeconds: number | undefined,
  opts: { baseCooldownSeconds: number; maxCooldownSeconds: number },
): number {
  switch (kind) {
    case 'rate_limited': {
      const exponential = opts.baseCooldownSeconds * 2 ** Math.max(0, consecutiveRateLimits - 1);
      return Math.min(opts.maxCooldownSeconds, retryAfterSeconds ?? exponential);
    }
    case 'exhausted':
      return opts.maxCooldownSeconds;
    case 'transient':
    case 'empty':
      return TRANSIENT_COOLDOWN_SECONDS;
    default:
      return 0;
  }
}

export class ProviderChain {
  private state: ProviderStateFile = { providers: {} };
  private readonly disabled = new Map<string, string>();
  private readonly clientErrors = new Map<string, number>();

  constructor(
    private readonly providers: AiProviderConfig[],
    private readonly client: ChatClient,
    private readonly store: ProviderStatePersistence,
    private readonly opts: ProviderChainOptions,
  ) {}

  async init(): Promise<void> {
    this.state = await this.store.load();
  }

  async complete(messages: ChatMessage[], options: CompleteOptions = {}): Promise<ChatResult> {
    const reasons: string[] = [];
    for (const provider of this.providers) {
      if (options.exclude?.includes(provider.name)) {
        reasons.push(`${provider.name}: excluded`);
        continue;
      }
      const unavailable = this.unavailableReason(provider.name);
      if (unavailable) {
        reasons.push(`${provider.name}: ${unavailable}`);
        continue;
      }
      try {
        return await this.attempt(provider, messages, options);
      } catch (err) {
        const e = err as ProviderError;
        reasons.push(`${provider.name}: ${e.kind} (${e.message})`);
      }
    }
    throw new AllProvidersExhausted(`no provider could answer: ${reasons.join('; ') || 'no providers configured'}`);
  }

  async completeWith(providerName: string, messages: ChatMessage[], options: CompleteOptions = {}): Promise<ChatResult> {
    const provider = this.providers.find((p) => p.name === providerName);
    if (!provider) throw new Error(`unknown provider "${providerName}"`);
    const unavailable = this.unavailableReason(providerName);
    if (unavailable) throw new ProviderError(providerName, 'transient', unavailable);
    return this.attempt(provider, messages, options);
  }

  snapshot(): ProviderSnapshot[] {
    return this.providers.map((p) => {
      const entry = this.entry(p.name);
      return {
        provider: p.name,
        model: p.model,
        cooldownUntil: entry.cooldownUntil,
        disabled: this.disabled.get(p.name) ?? null,
        ...entry.totals,
      };
    });
  }

  private unavailableReason(name: string): string | undefined {
    const disabled = this.disabled.get(name);
    if (disabled) return `disabled: ${disabled}`;
    const entry = this.entry(name);
    if (entry.cooldownUntil && new Date(entry.cooldownUntil).getTime() > this.now().getTime()) {
      return `cooling down until ${entry.cooldownUntil}`;
    }
    return undefined;
  }

  private async attempt(provider: AiProviderConfig, messages: ChatMessage[], options: CompleteOptions): Promise<ChatResult> {
    const entry = this.entry(provider.name);
    entry.totals.calls += 1;
    let reply: ChatReply = { text: '' };
    let failure: ProviderError | undefined;
    try {
      reply = await this.client.complete(provider, messages, {
        timeoutMs: this.opts.timeoutMs,
        temperature: options.temperature,
        maxTokens: options.maxTokens ?? this.opts.maxTokens,
      });
    } catch (err) {
      failure =
        err instanceof ProviderError
          ? err
          : new ProviderError(provider.name, 'transient', err instanceof Error ? err.message : String(err));
    }
    const settledAt = this.now();
    if (failure) {
      this.recordFailure(provider.name, entry, failure, settledAt);
      await this.persist();
      this.opts.log?.warn(`ai: ${provider.name} failed (${failure.kind}): ${failure.message}`);
      throw failure;
    }
    entry.totals.successes += 1;
    entry.consecutiveRateLimits = 0;
    entry.cooldownUntil = null;
    entry.lastSuccessAt = settledAt.toISOString();
    await this.persist();
    const { text, usage } = reply;
    // The prompt's tokens, and how many came from the provider's cache, when the reply says: two runs of the same prompt show
    // whether the provider caches its fixed start (src/ai/prompt.ts puts that first).
    const counts = usage === undefined ? '' : ` (prompt tokens ${usage.promptTokens ?? 'not reported'}, cached ${usage.cachedTokens ?? 'not reported'})`;
    this.opts.log?.debug(`ai: ${provider.name} answered${counts}`);
    return { text, provider: provider.name, model: provider.model, ...(usage === undefined ? {} : { usage }) };
  }

  private async persist(): Promise<void> {
    try {
      this.state = await this.store.save(this.state);
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      this.opts.log?.warn(`ai: could not save provider state: ${message}`);
    }
  }

  private recordFailure(name: string, entry: ProviderStateEntry, error: ProviderError, now: Date): void {
    switch (error.kind) {
      case 'rate_limited':
        entry.consecutiveRateLimits += 1;
        entry.totals.rateLimits += 1;
        break;
      case 'bad_key':
        entry.totals.failures += 1;
        this.disabled.set(name, 'bad key (HTTP 401), check the API key in .env');
        return;
      case 'client_error': {
        entry.totals.failures += 1;
        const count = (this.clientErrors.get(name) ?? 0) + 1;
        this.clientErrors.set(name, count);
        if (count >= MAX_CLIENT_ERRORS_PER_RUN) this.disabled.set(name, `${count} client errors in this run`);
        return;
      }
      default:
        entry.totals.failures += 1;
    }
    const seconds = cooldownSeconds(error.kind, entry.consecutiveRateLimits, error.retryAfterSeconds, this.opts);
    entry.cooldownUntil = new Date(now.getTime() + seconds * 1000).toISOString();
  }

  private entry(name: string): ProviderStateEntry {
    const existing = this.state.providers[name];
    if (existing) return existing;
    const created = emptyProviderState();
    this.state.providers[name] = created;
    return created;
  }

  private now(): Date {
    return this.opts.now?.() ?? new Date();
  }
}
