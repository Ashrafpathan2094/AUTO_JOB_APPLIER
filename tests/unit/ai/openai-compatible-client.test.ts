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

  it('asks for 1024 tokens when the call names no budget, which leaves a reasoning model room to think', async () => {
    const fetchFn = vi.fn(async () => jsonResponse(200, { choices: [{ message: { content: 'ok' } }] }));
    await new OpenAiCompatibleClient(fetchFn as unknown as typeof fetch).complete(provider, messages, { timeoutMs: 1000 });
    const [, init] = fetchFn.mock.calls[0] as unknown as [string, RequestInit];
    expect(JSON.parse(init.body as string).max_tokens).toBe(1024);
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

describe('OpenAiCompatibleClient reply that ran out of tokens', () => {
  const thinking = { role: 'assistant', content: '', reasoning: 'Let me work out which notice period fits...' };
  const cutOff = (usage?: unknown, message: unknown = thinking) =>
    jsonResponse(200, { choices: [{ index: 0, finish_reason: 'length', message }], ...(usage === undefined ? {} : { usage }) });

  it('says the reply was cut off before any answer, with the token counts, and stays kind empty', async () => {
    const usage = { prompt_tokens: 80, completion_tokens: 292, total_tokens: 372, completion_tokens_details: { reasoning_tokens: 292 } };
    const err = await failure(async () => cutOff(usage));
    expect(err.kind).toBe('empty');
    expect(err.status).toBe(200);
    expect(err.message).toBe(
      'reply was cut off before any answer (finish_reason length, 292 completion tokens, 292 of them reasoning; raise AI_MAX_TOKENS)',
    );
  });

  it.each<[string, unknown, string]>([
    ['no usage at all', undefined, 'reply was cut off before any answer (finish_reason length; raise AI_MAX_TOKENS)'],
    [
      'only the completion tokens',
      { completion_tokens: 200 },
      'reply was cut off before any answer (finish_reason length, 200 completion tokens; raise AI_MAX_TOKENS)',
    ],
    [
      'details with no reasoning count',
      { completion_tokens: 200, completion_tokens_details: {} },
      'reply was cut off before any answer (finish_reason length, 200 completion tokens; raise AI_MAX_TOKENS)',
    ],
    [
      'counts that are not numbers',
      { completion_tokens: '200', completion_tokens_details: { reasoning_tokens: null } },
      'reply was cut off before any answer (finish_reason length; raise AI_MAX_TOKENS)',
    ],
    [
      'only the reasoning tokens',
      { completion_tokens_details: { reasoning_tokens: 180 } },
      'reply was cut off before any answer (finish_reason length, 180 reasoning tokens; raise AI_MAX_TOKENS)',
    ],
  ])('says only what the provider reported: %s', async (_label, usage, expected) => {
    const err = await failure(async () => cutOff(usage));
    expect(err.kind).toBe('empty');
    expect(err.message).toBe(expected);
  });

  it.each<[string, unknown]>([
    ['content null', { role: 'assistant', content: null, reasoning: 'thinking' }],
    ['no content field', { role: 'assistant' }],
    ['whitespace only', { role: 'assistant', content: ' \n ' }],
    ['a content list with no text in it', { role: 'assistant', content: [{ type: 'thinking', thinking: 'hmm' }] }],
  ])('explains a cut-off the same way when the reply has %s', async (_label, message) => {
    const err = await failure(async () => cutOff(undefined, message));
    expect(err.kind).toBe('empty');
    expect(err.message).toContain('reply was cut off before any answer');
  });

  it.each<[string, Record<string, unknown>]>([
    ['finished normally', { finish_reason: 'stop' }],
    ['gave no finish reason', {}],
    ['was stopped by a filter', { finish_reason: 'content_filter' }],
  ])('keeps the plain message for an empty reply that %s', async (_label, extra) => {
    const err = await failure(async () =>
      jsonResponse(200, { choices: [{ message: { content: '' }, ...extra }], usage: { completion_tokens: 5 } }),
    );
    expect(err.kind).toBe('empty');
    expect(err.message).toBe('reply had no content');
  });

  it('keeps the plain message when there are no choices, whatever the usage says', async () => {
    const err = await failure(async () => jsonResponse(200, { choices: [], usage: { completion_tokens: 5 } }));
    expect(err.message).toBe('reply had no content');
  });

  it('returns content that stopped at the limit, since it holds some answer', async () => {
    const reply = jsonResponse(200, { choices: [{ finish_reason: 'length', message: { content: '{"optionIndexes":[1' } }] });
    const client = new OpenAiCompatibleClient((async () => reply) as unknown as typeof fetch);
    expect(await client.complete(provider, messages, { timeoutMs: 1000 })).toBe('{"optionIndexes":[1');
  });
});

describe('OpenAiCompatibleClient content given as parts', () => {
  const completeWith = (content: unknown) => {
    const reply = jsonResponse(200, { choices: [{ finish_reason: 'stop', message: { role: 'assistant', content } }] });
    return new OpenAiCompatibleClient((async () => reply) as unknown as typeof fetch).complete(provider, messages, { timeoutMs: 1000 });
  };
  const rejection = (pending: Promise<string>) =>
    pending.then(
      () => undefined,
      (reason: unknown) => reason,
    );

  it('joins the text parts in order', async () => {
    const parts = [
      { type: 'text', text: '{"optionIndexes":' },
      { type: 'text', text: '[2],"confidence":0.9}' },
    ];
    expect(await completeWith(parts)).toBe('{"optionIndexes":[2],"confidence":0.9}');
  });

  it('leaves out parts that are not text', async () => {
    const parts = [
      { type: 'thinking', thinking: 'the notice period is 30 days' },
      { type: 'text', text: 'answer' },
      { type: 'image_url', image_url: { url: 'https://example.test/a.png' } },
      { type: 'text', text: 7 },
      { text: 'no type' },
      'bare string',
      null,
      7,
    ];
    expect(await completeWith(parts)).toBe('answer');
  });

  it.each<[string, unknown]>([
    ['an empty list', []],
    ['a list with no text part', [{ type: 'thinking', thinking: 'hmm' }]],
    ['a list of blank text parts', [{ type: 'text', text: ' ' }, { type: 'text', text: '' }]],
  ])('treats %s as empty', async (_label, content) => {
    const err = await rejection(completeWith(content));
    expect(err).toBeInstanceOf(ProviderError);
    expect(err).toMatchObject({ kind: 'empty', message: 'reply had no content' });
  });

  it.each<[string, unknown]>([
    ['a number', 42],
    ['true', true],
    ['null', null],
    ['an object, even one shaped like a text part', { type: 'text', text: 'x' }],
  ])('still treats %s as empty', async (_label, content) => {
    const err = await rejection(completeWith(content));
    expect(err).toBeInstanceOf(ProviderError);
    expect(err).toMatchObject({ kind: 'empty', message: 'reply had no content' });
  });
});
