import { mkdir, rename, rm, writeFile } from 'node:fs/promises';
import { dirname } from 'node:path';
import { describeFailure } from '../core/failure-text';
import type { Logger } from '../core/logger';

/** How often a run in progress writes its state file. A reader can take a file much older than this for a run that died. */
export const HEARTBEAT_INTERVAL_MS = 30000;

export interface HeartbeatOptions {
  /** The state file: `{ runId, at }`, with `at` as ISO text. */
  path: string;
  runId: string;
  now: () => Date;
  log: Logger;
  intervalMs?: number;
}

export interface Heartbeat {
  /** Stops the beat, waits for a write in flight, and deletes the state file. Never rejects. */
  stop(): Promise<void>;
}

async function writeState(path: string, temp: string, state: { runId: string; at: string }): Promise<void> {
  await mkdir(dirname(path), { recursive: true });
  // Written beside the file and moved over it, so a reader never sees half of it.
  await writeFile(temp, JSON.stringify(state), 'utf8');
  await rename(temp, path);
}

/**
 * Writes the state file now and then every `intervalMs` until stopped, so something outside the run can tell a run in
 * progress from one that died. A write that fails is logged once and never reaches the run.
 */
export function startHeartbeat(options: HeartbeatOptions): Heartbeat {
  const { path, runId, now, log } = options;
  const temp = `${path}.tmp`;
  // Writes are chained: two at once would share the temp file.
  let writes: Promise<void> = Promise.resolve();
  let failed = false;
  const beat = () => {
    writes = writes
      .then(() => writeState(path, temp, { runId, at: now().toISOString() }))
      .catch((err: unknown) => {
        if (!failed) log.warn(`could not write ${path} (${describeFailure(err)}); the dashboard may not show this run as in progress`);
        failed = true;
      });
  };
  beat();
  const timer = setInterval(beat, options.intervalMs ?? HEARTBEAT_INTERVAL_MS);
  // The beat alone must never keep the process alive.
  timer.unref();
  return {
    async stop() {
      clearInterval(timer);
      await writes;
      await Promise.all([rm(path, { force: true }), rm(temp, { force: true })]).catch(() => {});
    },
  };
}
