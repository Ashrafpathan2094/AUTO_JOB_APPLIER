import { isRecord } from '../core/json-fields';
import type { Logger } from '../core/logger';
import type { Annotation, MergedAnnotation, PortalId } from '../core/types';
import { appendJsonl, appendJsonlMany, readJsonl } from './jsonl';
import { flaggedAnswerKey } from './qa-store';

/** The fields a line can set or clear. `portal`, `jobId`, and `at` identify and date the line. */
const FIELDS = ['stage', 'note', 'tags', 'followUpAt', 'starred', 'wrongQa', 'appliedByHandAt', 'discardedAt'] as const;

/** The key of one application's annotation, `<portal>:<jobId>`. A line without a portal, from before there were two sites, is Naukri's. */
export function annotationKey(portal: string | undefined, jobId: string): string {
  return `${portal ?? 'naukri'}:${jobId}`;
}

/**
 * Each application's annotation, by site and job id (see `annotationKey`): the lines for it merged in order, field by field.
 * A later line's value replaces an earlier one's (an array replaces the whole array), a field a line leaves out keeps its
 * earlier value, and a field set to null is cleared, so the merged annotation has no such field. `at` is the time of the
 * newest line. A line with no job id is skipped.
 */
export function mergeAnnotations(lines: readonly unknown[]): Map<string, MergedAnnotation> {
  const merged = new Map<string, MergedAnnotation>();
  for (const line of lines) {
    if (!isRecord(line) || typeof line.jobId !== 'string' || line.jobId === '') continue;
    const portal = typeof line.portal === 'string' ? line.portal : 'naukri';
    const key = annotationKey(portal, line.jobId);
    const before = merged.get(key);
    const next: Record<string, unknown> = {
      ...before,
      portal,
      jobId: line.jobId,
      at: typeof line.at === 'string' ? line.at : (before?.at ?? ''),
    };
    for (const field of FIELDS) {
      const value = line[field];
      if (value === undefined) continue;
      if (value === null) delete next[field];
      else next[field] = value;
    }
    merged.set(key, next as unknown as MergedAnnotation);
  }
  return merged;
}

/**
 * The answers the owner flagged as wrong, as `applicationId|questionKey` pairs (the application id is `portal:jobId`). The
 * apply command hands these to the answer cache, which then leaves those answers out.
 */
export function flaggedAnswerPairs(annotations: ReadonlyMap<string, MergedAnnotation>): Set<string> {
  const pairs = new Set<string>();
  for (const annotation of annotations.values()) {
    if (!Array.isArray(annotation.wrongQa)) continue;
    for (const key of annotation.wrongQa) {
      if (typeof key === 'string' && key !== '') pairs.add(flaggedAnswerKey(`${annotation.portal}:${annotation.jobId}`, key));
    }
  }
  return pairs;
}

/** The jobs of one site the owner marked on the dashboard as applied to by hand, by job id. That site's runs never apply to them again. */
export function appliedByHandIds(annotations: ReadonlyMap<string, MergedAnnotation>, portal: PortalId): Set<string> {
  const ids = new Set<string>();
  for (const annotation of annotations.values()) {
    if (annotation.portal !== portal) continue;
    if (typeof annotation.appliedByHandAt === 'string' && annotation.appliedByHandAt !== '') ids.add(annotation.jobId);
  }
  return ids;
}

/** The jobs of one site the owner discarded on the dashboard, by job id. That site's runs never apply to them or to a posting of their opening, and pass such postings over with no record. */
export function discardedIds(annotations: ReadonlyMap<string, MergedAnnotation>, portal: PortalId): Set<string> {
  const ids = new Set<string>();
  for (const annotation of annotations.values()) {
    if (annotation.portal !== portal) continue;
    if (typeof annotation.discardedAt === 'string' && annotation.discardedAt !== '') ids.add(annotation.jobId);
  }
  return ids;
}

/** The owner's own notes on applications (`annotations.jsonl`): each line changes some fields of one application. */

export class AnnotationStore {
  constructor(
    private readonly path: string,
    private readonly log?: Logger,
  ) {}

  async append(annotation: Annotation): Promise<void> {
    await appendJsonl(this.path, annotation);
  }

  /**
   * Writes several lines in one write. It is not all-or-nothing: a failure part-way can leave some of the lines, and a last line
   * left torn is skipped when the file is read.
   */
  async appendMany(annotations: readonly Annotation[]): Promise<void> {
    await appendJsonlMany(this.path, annotations);
  }

  async readAll(): Promise<Annotation[]> {
    return readJsonl<Annotation>(this.path, (_line, lineNumber) =>
      this.log?.warn(`skipping malformed line ${lineNumber} in ${this.path}`),
    );
  }

  /** Each application's annotation, by job id (see `mergeAnnotations`). */
  async latestByJob(): Promise<Map<string, MergedAnnotation>> {
    return mergeAnnotations(await this.readAll());
  }
}
