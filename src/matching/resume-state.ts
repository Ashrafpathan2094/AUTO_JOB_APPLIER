import { createHash } from 'node:crypto';
import { mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { describeFailure } from '../core/failure-text';
import { isRecord } from '../core/json-fields';
import type { Logger } from '../core/logger';
import { indiaDay } from '../portals/sites';

/** The file in the data folder that says which resume text the last run read, and since when. */
export const RESUME_STATE_FILE = 'resume-state.json';

/**
 * The short hash of what the AI reads about the owner (`candidateFor(profile, resume).text`). Each stored score carries it, and
 * a score is reused only while the text hashes the same.
 */
export function resumeHashOf(candidateText: string): string {
  return createHash('sha256').update(candidateText).digest('hex').slice(0, 12);
}

/**
 * What `data/resume-state.json` holds: the hash of the resume text the last run read and when a run first read it, and the same
 * for the text before it, so the dashboard can say when the text changed and which scores came from an earlier one.
 */
export interface ResumeState {
  hash: string;
  /** When a run first read this text, as ISO text. */
  since: string;
  previous?: { hash: string; since: string };
}

function hashAndSince(value: unknown): { hash: string; since: string } | undefined {
  return isRecord(value) && typeof value.hash === 'string' && typeof value.since === 'string' ? { hash: value.hash, since: value.since } : undefined;
}

/** How many times a move over the file is tried: Windows refuses one while another run moves its own over the same file. */
const MOVE_TRIES = 5;

/** This process's writes so far, so two writes at once in one process never share a temp file either. */
let writes = 0;

/**
 * Moves the temp file over the state file. Three runs started at the same moment each move theirs over it, and Windows can
 * refuse a move while another is under way (EPERM, seen once in ten rounds of three processes at once), so a refused move waits
 * a moment and tries again.
 */
async function moveOver(temp: string, path: string): Promise<void> {
  for (let attempt = 1; ; attempt += 1) {
    try {
      await rename(temp, path);
      return;
    } catch (err) {
      const code = (err as NodeJS.ErrnoException).code;
      if (attempt >= MOVE_TRIES || (code !== 'EPERM' && code !== 'EACCES' && code !== 'EBUSY')) throw err;
      await new Promise((resolve) => setTimeout(resolve, 20 * attempt));
    }
  }
}

/** The resume state on record, or null when there is no readable one. */
export async function readResumeState(dataDir: string): Promise<ResumeState | null> {
  try {
    const parsed: unknown = JSON.parse(await readFile(join(dataDir, RESUME_STATE_FILE), 'utf8'));
    const current = hashAndSince(parsed);
    if (current === undefined) return null;
    // An earlier text that cannot be read is left out; the current one still stands.
    const previous = isRecord(parsed) ? hashAndSince(parsed.previous) : undefined;
    return previous === undefined ? current : { ...current, previous };
  } catch {
    // Missing or unreadable: no resume text is on record.
    return null;
  }
}

/**
 * Records the resume text a run has just read. The first run, or one that finds no readable file, writes the text as new; a run
 * reading the same text writes nothing; a run reading another text writes it with the one before as `previous`, and only then is
 * `changed` true.
 */
export async function noteResume(dataDir: string, hash: string, now: Date): Promise<{ state: ResumeState; changed: boolean }> {
  const old = await readResumeState(dataDir);
  if (old !== null && old.hash === hash) return { state: old, changed: false };
  const state: ResumeState = old === null ? { hash, since: now.toISOString() } : { hash, since: now.toISOString(), previous: { hash: old.hash, since: old.since } };
  const path = join(dataDir, RESUME_STATE_FILE);
  await mkdir(dirname(path), { recursive: true });
  // Written beside the file under a name of this process and this write, and moved over it, since three sites' runs can start
  // at once: a reader never sees half of it, and two writes never share a temp file.
  writes += 1;
  const temp = `${path}.${process.pid}-${writes}.tmp`;
  let moved = false;
  try {
    await writeFile(temp, JSON.stringify(state), 'utf8');
    await moveOver(temp, path);
    moved = true;
  } finally {
    // A write or move that failed leaves no temp file behind.
    if (!moved) await rm(temp, { force: true }).catch(() => {});
  }
  return { state, changed: old !== null };
}

/**
 * Records the resume text a run has just read, as noteResume does, and logs it when the text changed. Bookkeeping about the
 * resume never stops a run: a state that cannot be recorded is one warning, and the run goes on with the hash it has.
 */
export async function recordResume(dataDir: string, hash: string, now: Date, log: Logger): Promise<void> {
  try {
    const note = await noteResume(dataDir, hash, now);
    if (note.changed && note.state.previous) {
      log.info(
        `your resume text changed (the earlier text was first read ${indiaDay(note.state.previous.since)}): scores made from it stay on the dashboard, and a job is scored again when a run next meets it`,
      );
    }
  } catch (err) {
    log.warn(`the resume's state could not be recorded (${describeFailure(err)}); the run goes on`);
  }
}
