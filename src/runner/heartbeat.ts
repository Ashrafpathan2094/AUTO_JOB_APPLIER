import { mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { describeFailure } from '../core/failure-text';
import { isRecord } from '../core/json-fields';
import type { Logger } from '../core/logger';
import { stripTerminalControls } from '../core/terminal-text';
import type { PortalId } from '../core/types';

/** How often a run in progress writes its state file. A reader can take a file much older than this for a run that died. */
export const HEARTBEAT_INTERVAL_MS = 30000;

/** The run-in-progress file of one site, `<dataDir>/run-state-<site>.json`: each site has its own, since each runs on its own. */
export function runStatePath(dataDir: string, site: PortalId): string {
  return join(dataDir, `run-state-${site}.json`);
}

/**
 * The run-in-progress file of the LinkedIn posts run (`npm run posts`). LinkedIn's apply run keeps `runStatePath(dataDir,
 * 'linkedin')`, as any site's run does, so the two can tell each other apart while sharing one saved browser profile.
 */
export function linkedinPostsStatePath(dataDir: string): string {
  return join(dataDir, 'run-state-linkedin-posts.json');
}

/**
 * LinkedIn's apply run and its posts run drive one saved browser profile, and two sessions of one account at once is the
 * pattern a site notices, so each refuses to start while the other is going. `mine` is the run asking: it looks for the other
 * one's fresh beat. Answers the line to show (naming the run that is going, and how long ago it was last seen) when the other
 * run is going, and undefined when the way is clear. A beat that has gone stale is a run that died, and does not hold the way.
 */
export async function otherLinkedInRunGoing(dataDir: string, mine: 'apply' | 'posts', now: Date = new Date()): Promise<string | undefined> {
  const other = mine === 'apply' ? 'posts' : 'apply';
  const beat = await readHeartbeat(other === 'posts' ? linkedinPostsStatePath(dataDir) : runStatePath(dataDir, 'linkedin'));
  if (!beat || !isFresh(beat, now)) return undefined;
  const seconds = Math.max(0, Math.round((now.getTime() - Date.parse(beat.at)) / 1000));
  return (
    `A LinkedIn ${other} run is going over the same saved browser profile (run ${stripTerminalControls(beat.runId)}, last seen ${seconds} s ago). ` +
    `Wait for it to end, or stop it, before starting a LinkedIn ${mine} run.`
  );
}

/** What a run-in-progress file holds, or null when there is no readable one. */
export async function readHeartbeat(path: string): Promise<{ runId: string; at: string } | null> {
  try {
    const parsed: unknown = JSON.parse(await readFile(path, 'utf8'));
    if (isRecord(parsed) && typeof parsed.runId === 'string' && typeof parsed.at === 'string') {
      return { runId: parsed.runId, at: parsed.at };
    }
  } catch {
    // Missing or unreadable: no run is on record.
  }
  return null;
}

/** A beat within three intervals of now is a run still going; an older one is a run that died without cleaning up. */
export function isFresh(state: { at: string }, now: Date, intervalMs = HEARTBEAT_INTERVAL_MS): boolean {
  const beat = Date.parse(state.at);
  return !Number.isNaN(beat) && now.getTime() - beat <= 3 * intervalMs;
}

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
