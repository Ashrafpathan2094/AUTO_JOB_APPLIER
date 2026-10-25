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
