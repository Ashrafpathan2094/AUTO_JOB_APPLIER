import type { Logger } from '../core/logger';
import type { RunEvent } from '../core/types';
import { appendJsonl, readJsonl } from './jsonl';

/** The start and end of every run, one line each (`runs.jsonl`). */
export class RunStore {
  constructor(
    private readonly path: string,
    private readonly log?: Logger,
  ) {}

  async append(event: RunEvent): Promise<void> {
    await appendJsonl(this.path, event);
  }

  async readAll(): Promise<RunEvent[]> {
    return readJsonl<RunEvent>(this.path, (_line, lineNumber) =>
      this.log?.warn(`skipping malformed line ${lineNumber} in ${this.path}`),
    );
  }
}
