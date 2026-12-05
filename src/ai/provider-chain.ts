import type { AiProviderConfig, Config } from '../config/env';
import type { Logger } from '../core/logger';
import type { AiUsageLine, AiUsageStore, UsagePurpose } from '../storage/ai-usage-store';
import { emptyProviderState, type ProviderStateEntry, type ProviderStateFile, type ProviderStatePersistence } from './provider-state';
import { AllProvidersExhausted, ProviderError, type ChatClient, type ChatMessage, type ChatReply, type ChatResult, type ProviderErrorKind } from './types';

/** Where the chain records each provider attempt (data/ai-usage.jsonl), and what the line says about who asked. */
export interface UsageContext {
  store: Pick<AiUsageStore, 'append'>;
  /** The command that made the call: `apply:naukri`, `posts`, `dashboard`, `test-ai`, `test-match`. */
  command: string;
  /** The id of the run the call is made in, when the command has one; read for each call, since the run starts after the chain is built. */
  runId?: () => string | undefined;
}

export interface ProviderChainOptions {
  baseCooldownSeconds: number;
  maxCooldownSeconds: number;
  timeoutMs: number;
  /** How many tokens a reply may use when a call names no budget. Left out, the client's own default applies. */
  maxTokens?: number;
  log?: Logger;
  now?: () => Date;
  /** Left out, no call is recorded. */
  usage?: UsageContext;
}

/** The chain settings that come from the AI settings in the configuration. */
export function chainOptionsFromConfig(
  ai: Pick<Config['ai'], 'baseCooldownSeconds' | 'maxCooldownSeconds' | 'timeoutMs' | 'maxTokens'>,
  log?: Logger,
  usage?: UsageContext,
): ProviderChainOptions {
  return {
    baseCooldownSeconds: ai.baseCooldownSeconds,
    maxCooldownSeconds: ai.maxCooldownSeconds,
    timeoutMs: ai.timeoutMs,
    maxTokens: ai.maxTokens,
    log,
    usage,
  };
}

export interface CompleteOptions {
  exclude?: string[];
  temperature?: number;
  maxTokens?: number;
  /** What the call is for, for the usage log; left out, it is recorded as `other`. */
  purpose?: UsagePurpose;
  /** A reference to the job or post the call is about (`naukri:123456`, `post c1a2b3c4d5e6f7a8`), never an address, a name, or text. */
  about?: string;
  /** True when the call asks again after its first reply was refused. */
  correction?: boolean;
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
  private usageWarned = false;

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
    const startedAt = Date.now();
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
    const ms = Date.now() - startedAt;
    const settledAt = this.now();
    await this.recordUsage(provider, messages, options, ms, failure === undefined ? { reply } : { failure });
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

  /** Appends the attempt to the usage log. A line that cannot be written is warned about once per chain and never changes the call's result. */
  private async recordUsage(
    provider: AiProviderConfig,
    messages: ChatMessage[],
    options: CompleteOptions,
    ms: number,
    outcome: { reply: ChatReply } | { failure: ProviderError },
  ): Promise<void> {
    const usage = this.opts.usage;
    if (usage === undefined) return;
    const runId = usage.runId?.();
    const line: AiUsageLine = {
      at: this.now().toISOString(),
      command: usage.command,
      ...(runId === undefined ? {} : { runId }),
      purpose: options.purpose ?? 'other',
      ...(options.correction === true ? { correction: true as const } : {}),
      ...(options.about === undefined ? {} : { about: options.about }),
      provider: provider.name,
      model: provider.model,
      ok: 'reply' in outcome,
      ...('failure' in outcome ? { kind: outcome.failure.kind, ...(outcome.failure.status === undefined ? {} : { status: outcome.failure.status }) } : {}),
      ms,
      promptChars: messages.reduce((sum, message) => sum + message.content.length, 0),
      ...('reply' in outcome ? { replyChars: outcome.reply.text.length, ...outcome.reply.usage } : {}),
    };
    try {
      await usage.store.append(line);
    } catch (err) {
      if (this.usageWarned) return;
      this.usageWarned = true;
      this.opts.log?.warn(`ai: the usage log could not be written: ${err instanceof Error ? err.message : String(err)}`);
    }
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
