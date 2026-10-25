import type { IncomingHttpHeaders } from 'node:http';
import { isApplicationStatus } from './records';
import type { ApplicationFilter } from './stats';

export type ApplicationQuery = { filter: ApplicationFilter } | { error: string };

const DATE_PATTERN = /^\d{4}-\d{2}-\d{2}$/;
const MAX_QUERY_LENGTH = 200;

// Empty values count as absent, matching how filterApplications treats them.
export function parseApplicationQuery(params: URLSearchParams): ApplicationQuery {
  const status = params.get('status') ?? '';
  if (status && !isApplicationStatus(status)) return { error: 'invalid status' };
  const from = params.get('from') ?? '';
  if (from && !DATE_PATTERN.test(from)) return { error: 'invalid from' };
  const to = params.get('to') ?? '';
  if (to && !DATE_PATTERN.test(to)) return { error: 'invalid to' };
  const q = Array.from((params.get('q') ?? '').trim()).slice(0, MAX_QUERY_LENGTH).join('');
  return { filter: { status: status || undefined, from: from || undefined, to: to || undefined, q } };
}

const LOOPBACK_NAMES = ['127.0.0.1', 'localhost', '[::1]'];

// The Host values a browser sends for this server. Browsers leave out the port when it is the default, 80.
function allowedHosts(localPort: number): string[] {
  return LOOPBACK_NAMES.flatMap((name) => (localPort === 80 ? [name, `${name}:80`] : [`${name}:${localPort}`]));
}

// DNS rebinding: a page from another site can point its own name at 127.0.0.1 and read this server through the
// browser, but the Host header still names that site. So a request is served only when its Host names this server's
// loopback address. A browser that also sends Origin must send a loopback http origin.
export function isAllowedRequest(headers: IncomingHttpHeaders, localPort: number | undefined): boolean {
  if (localPort === undefined) return false;
  const hosts = allowedHosts(localPort);
  const host = headers.host?.toLowerCase();
  if (host === undefined || !hosts.includes(host)) return false;
  const origin = headers.origin;
  if (origin === undefined) return true;
  return hosts.some((allowed) => `http://${allowed}` === origin.toLowerCase());
}
