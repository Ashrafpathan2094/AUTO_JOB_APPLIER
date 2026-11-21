// The only place the page talks to the server. Every address is relative: the server refuses a request whose Host is not its own
// loopback name, so the page never builds an absolute URL. A request that changes data carries the header the server requires.

export class ApiError extends Error {
  /** `status` is the HTTP status (0 when there was none), `network` is true when the server could not be reached, `data` is the JSON body when there was one. */
  constructor(message, { status = 0, network = false, data = null } = {}) {
    super(message);
    this.name = 'ApiError';
    this.status = status;
    this.network = network;
    this.data = data;
  }
}

/** True for the error a cancelled request throws. */
export function isAbort(error) {
  return typeof error === 'object' && error !== null && error.name === 'AbortError';
}

/** A query string from an object. A list repeats the key; empty values are left out. */
export function queryOf(params) {
  const search = new URLSearchParams();
  for (const [key, value] of Object.entries(params ?? {})) {
    const items = Array.isArray(value) ? value : [value];
    for (const item of items) {
      if (item !== undefined && item !== null && item !== '') search.append(key, String(item));
    }
  }
  const text = search.toString();
  return text === '' ? '' : `?${text}`;
}

function messageOf(data, status) {
  const text = data !== null && typeof data === 'object' && typeof data.error === 'string' ? data.error.trim() : '';
  if (status >= 500) return 'The server hit an internal error. Try again in a moment.';
  if (text !== '') return text.charAt(0).toUpperCase() + text.slice(1);
  return `The server answered with HTTP ${status}.`;
}

export async function request(path, { method = 'GET', params, body, signal } = {}) {
  const writes = method !== 'GET';
  let response;
  let text;
  try {
    response = await fetch(`${path}${queryOf(params)}`, {
      method,
      headers: {
        Accept: 'application/json',
        ...(writes ? { 'X-Requested-With': 'job-auto-applier', 'Content-Type': 'application/json' } : {}),
      },
      body: writes ? JSON.stringify(body ?? {}) : undefined,
      cache: 'no-store',
      signal,
    });
    text = await response.text();
  } catch (error) {
    if (isAbort(error)) throw error;
    throw new ApiError('Could not reach the dashboard server. Is it still running?', { network: true });
  }
  let data = null;
  try {
    data = text === '' ? null : JSON.parse(text);
  } catch {
    data = null;
  }
  if (!response.ok) throw new ApiError(messageOf(data, response.status), { status: response.status, data });
  return data;
}

export const api = {
  get: (path, params, options) => request(path, { ...options, params }),
  post: (path, body, options) => request(path, { ...options, method: 'POST', body }),
};

/**
 * Runs one request at a time: a new `run` cancels the one before it, and the answer of a cancelled request is dropped. The
 * `parentSignal` (a page's) cancels it too. `run` resolves to `{ value }` for the newest request that finished, to null for one
 * that was replaced or cancelled, and rejects only for a real failure of the newest.
 */
export function createLoader(parentSignal) {
  let current = null;
  let serial = 0;
  return {
    async run(task) {
      current?.abort();
      const mine = new AbortController();
      current = mine;
      serial += 1;
      const id = serial;
      const abortMine = () => mine.abort();
      parentSignal?.addEventListener('abort', abortMine, { once: true });
      try {
        const value = await task(mine.signal);
        return id === serial && !mine.signal.aborted ? { value } : null;
      } catch (error) {
        if (isAbort(error) || id !== serial || mine.signal.aborted) return null;
        throw error;
      } finally {
        parentSignal?.removeEventListener('abort', abortMine);
      }
    },
    cancel() {
      current?.abort();
    },
  };
}

/** Saves a change to an application's annotation (stage, note, tags, followUpAt, starred; null clears a field). Answers with the annotation as it now stands. */
export function saveAnnotation(applicationId, patch) {
  return api.post(`/api/applications/${encodeURIComponent(applicationId)}/annotation`, patch);
}

/** Flags an answer as wrong, or takes the flag off. */
export function flagAnswer(applicationId, questionKey, wrong) {
  return api.post('/api/qa/flag', { applicationId, questionKey, wrong });
}

const MIN_SCORE_TTL_MS = 60_000;
let minScore = { at: 0, promise: null };

/**
 * AI_MATCH_MIN_SCORE, the score each AI score is toned against and that the AI score filter's "your score" choices go by, as the
 * list of applications carries it; read at most once a minute. Null when it cannot be read. A page whose list answer carries
 * it uses that; this is for the detail panel, and for a list that must send a filter by it before its first answer.
 */
export function aiMinScore() {
  if (minScore.promise === null || Date.now() - minScore.at > MIN_SCORE_TTL_MS) {
    minScore = {
      at: Date.now(),
      promise: api
        .get('/api/applications', { pageSize: 1 })
        .then((data) => (Number.isInteger(data?.aiMinScore) ? data.aiMinScore : null))
        .catch(() => null),
    };
  }
  return minScore.promise;
}
