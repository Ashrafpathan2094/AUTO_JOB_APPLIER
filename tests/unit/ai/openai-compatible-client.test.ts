import { describe, expect, it, vi } from 'vitest';
import {
  classifyHttpError,
  OpenAiCompatibleClient,
  parseRetryAfter,
} from '../../../src/ai/openai-compatible-client';
import { ProviderError } from '../../../src/ai/types';

const provider = { name: 'groq', baseUrl: 'https://groq.test/v1/', apiKey: 'test-key', model: 'test-model' };
const messages = [{ role: 'user' as const, content: 'hi' }];

function jsonResponse(status: number, body: unknown, headers: Record<string, string> = {}) {
  return new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json', ...headers } });
}

async function failure(fetchFn: typeof fetch, timeoutMs = 1000): Promise<ProviderError> {
  try {
    await new OpenAiCompatibleClient(fetchFn).complete(provider, messages, { timeoutMs });
  } catch (err) {
    if (err instanceof ProviderError) return err;
    throw err;
  }
  throw new Error('expected a ProviderError');
}

describe('classifyHttpError', () => {
  it('maps statuses to kinds', () => {
    expect(classifyHttpError(429, '')).toBe('rate_limited');
    expect(classifyHttpError(402, '')).toBe('exhausted');
    expect(classifyHttpError(403, '{"error":"quota exceeded"}')).toBe('exhausted');
    expect(classifyHttpError(403, 'forbidden')).toBe('client_error');
    expect(classifyHttpError(401, '')).toBe('bad_key');
    expect(classifyHttpError(408, '')).toBe('transient');
    expect(classifyHttpError(500, '')).toBe('transient');
    expect(classifyHttpError(503, '')).toBe('transient');
    expect(classifyHttpError(400, '')).toBe('client_error');
  });
});

describe('parseRetryAfter', () => {
  it('reads seconds', () => {
    expect(parseRetryAfter('12')).toBe(12);
  });
  it('reads an HTTP date relative to now', () => {
    const now = new Date('2026-10-25T10:00:00Z');
    expect(parseRetryAfter('Sun, 25 Oct 2026 10:00:30 GMT', now)).toBe(30);
  });
  it('returns undefined for missing or junk values', () => {
    expect(parseRetryAfter(null)).toBeUndefined();
    expect(parseRetryAfter('soon')).toBeUndefined();
  });
  it('never returns less than one second', () => {
    expect(parseRetryAfter('0')).toBe(1);
  });
});

describe('OpenAiCompatibleClient', () => {
  it('posts to chat/completions with a bearer token and returns the content', async () => {
    const fetchFn = vi.fn(async () => jsonResponse(200, { choices: [{ message: { content: ' hello ' } }] }));
    const text = await new OpenAiCompatibleClient(fetchFn as unknown as typeof fetch).complete(provider, messages, {
      timeoutMs: 1000,
      temperature: 0.2,
      maxTokens: 50,
    });
    expect(text).toBe(' hello ');
    const [url, init] = fetchFn.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe('https://groq.test/v1/chat/completions');
    expect(init.method).toBe('POST');
    expect((init.headers as Record<string, string>).authorization).toBe('Bearer test-key');
    expect(JSON.parse(init.body as string)).toEqual({ model: 'test-model', messages, temperature: 0.2, max_tokens: 50 });
  });

  it('turns a 429 into rate_limited with retry-after', async () => {
    const err = await failure(async () => jsonResponse(429, { error: 'slow down' }, { 'retry-after': '7' }));
    expect(err.kind).toBe('rate_limited');
    expect(err.status).toBe(429);
    expect(err.retryAfterSeconds).toBe(7);
    expect(err.provider).toBe('groq');
  });

  it('turns a 401 into bad_key', async () => {
    expect((await failure(async () => jsonResponse(401, {}))).kind).toBe('bad_key');
  });

  it('turns a network error into transient', async () => {
    const err = await failure(async () => {
      throw new TypeError('fetch failed');
    });
    expect(err.kind).toBe('transient');
    expect(err.message).toContain('fetch failed');
  });

  it('turns a timeout into transient', async () => {
    const neverResolves = (_url: unknown, init?: RequestInit) =>
      new Promise<Response>((_resolve, reject) => {
        init?.signal?.addEventListener('abort', () => reject(new DOMException('aborted', 'AbortError')));
      });
    expect((await failure(neverResolves as unknown as typeof fetch, 5)).kind).toBe('transient');
  });

  it('turns an empty reply into empty', async () => {
    expect((await failure(async () => jsonResponse(200, { choices: [{ message: { content: '  ' } }] }))).kind).toBe('empty');
    expect((await failure(async () => jsonResponse(200, { choices: [] }))).kind).toBe('empty');
  });

  it('treats a JSON null reply as empty', async () => {
    expect((await failure(async () => new Response('null', { status: 200 }))).kind).toBe('empty');
  });

  it('redacts the api key from network error text', async () => {
    const err = await failure(async () => {
      throw new TypeError(`Headers.append: "Bearer ${provider.apiKey}" is an invalid header value`);
    });
    expect(err.kind).toBe('transient');
    expect(err.message).not.toContain(provider.apiKey);
    expect(err.message).toContain('[redacted]');
  });

  it('redacts the api key echoed back in an error body', async () => {
    const err = await failure(async () => jsonResponse(401, { error: `bad key ${provider.apiKey}` }));
    expect(err.kind).toBe('bad_key');
    expect(err.message).not.toContain(provider.apiKey);
  });

  it('times out a body that stalls after a 200 status', async () => {
    const err = await failure(async () => new Response(new ReadableStream({ start() {} }), { status: 200 }), 20);
    expect(err.kind).toBe('transient');
    expect(err.message).toContain('timed out');
  });

  it('times out a body that stalls after an error status and stays transient', async () => {
    const err = await failure(async () => new Response(new ReadableStream({ start() {} }), { status: 500 }), 20);
    expect(err.kind).toBe('transient');
    expect(err.message).toContain('timed out');
  });
});
