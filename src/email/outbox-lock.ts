import { readFile, stat, unlink, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

/** The file in the data folder that says who is writing or sending emails now: the dashboard and a posts run share it. */
export const OUTBOX_LOCK_FILE = 'email-outbox.lock';

export interface OutboxLockOptions {
  /** Who asks: `dashboard`, or a posts run's id. */
  owner: string;
  /** How long to wait for a lock someone else holds, polling every `pollMs`. */
  waitMs: number;
  /** A lock older than this is a crashed holder's, and is taken over. */
  staleMs: number;
  now?: () => Date;
  /** The pause between two looks at a held lock (2 s); a check shortens it. */
  pollMs?: number;
  /** How often a lock that is ours has its `at` renewed, so a long job is never taken over as stale (60 s); a check shortens it. */
  refreshMs?: number;
  /** Told once if a renewal fails; the message holds no address. */
  onWarn?: (message: string) => void;
}

export type OutboxLock = { ok: true; release: () => Promise<void> } | { ok: false; heldBy: string };

/** What the lock file holds. */
interface LockLine {
  owner: string;
  pid: number;
  at: string;
}

/** What is in the lock file now: its line and its raw text, or undefined when there is no file. A file that reads as no line has none. */
async function readLock(path: string): Promise<{ raw: string; line?: LockLine; modifiedAt: number } | undefined> {
  let raw: string;
  let modifiedAt: number;
  try {
    raw = await readFile(path, 'utf8');
    modifiedAt = (await stat(path)).mtimeMs;
  } catch {
    return undefined;
  }
  try {
    const parsed = JSON.parse(raw) as Partial<LockLine> | null;
    if (parsed !== null && typeof parsed === 'object' && typeof parsed.owner === 'string' && typeof parsed.pid === 'number' && typeof parsed.at === 'string') {
      return { raw, line: { owner: parsed.owner, pid: parsed.pid, at: parsed.at }, modifiedAt };
    }
  } catch {
    // Half written, or not ours: it is aged by the file's own time below.
  }
  return { raw, modifiedAt };
}

/** Whether a process with this id is running: signal 0 throws when there is none, and a refusal for permission means there is. */
function processAlive(pid: number): boolean {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (err) {
    return (err as NodeJS.ErrnoException).code === 'EPERM';
  }
}

/**
 * Takes the lock on the outbox, so the dashboard's Write emails and Send all and a posts run's sending never write it at once.
 * A lock someone else holds is waited for up to `waitMs`; one older than `staleMs`, or whose process is no longer running, is taken over (its holder died). The lock is
 * made with a create that fails when the file exists, so two askers never both get it. `release` deletes the file only while it
 * is still ours (the owner and the process match), so a lock taken over from us is never deleted by us.
 */
export async function acquireOutboxLock(dataDir: string, options: OutboxLockOptions): Promise<OutboxLock> {
  const path = join(dataDir, OUTBOX_LOCK_FILE);
  const now = options.now ?? (() => new Date());
  const pollMs = options.pollMs ?? 2000;
  const mine: LockLine = { owner: options.owner, pid: process.pid, at: now().toISOString() };
  const deadline = now().getTime() + options.waitMs;
  for (;;) {
    try {
      await writeFile(path, JSON.stringify({ ...mine, at: now().toISOString() }), { flag: 'wx' });
      const ours = async (): Promise<boolean> => {
        const held = await readLock(path);
        return held?.line?.owner === mine.owner && held.line.pid === mine.pid;
      };
      // The lock's `at` is renewed while the job runs, only while the file is still ours, so a job longer than the stale
      // limit is not taken over. The timer never keeps the process alive.
      let released = false;
      // The renewal going now, so `release` waits for it before it deletes the file and a late write cannot bring the file back.
      let renewing: Promise<void> | undefined;
      const timer = setInterval(() => {
        if (renewing !== undefined || released) return;
        renewing = (async () => {
          try {
            if ((await ours()) && !released) await writeFile(path, JSON.stringify({ ...mine, at: now().toISOString() }));
          } catch {
            clearInterval(timer);
            options.onWarn?.('emails: the lock on the outbox could not be renewed; it may be taken over if the job runs past 20 minutes');
          }
        })().finally(() => {
          renewing = undefined;
        });
      }, options.refreshMs ?? 60_000);
      timer.unref();
      return {
        ok: true,
        release: async () => {
          released = true;
          clearInterval(timer);
          await renewing;
          const held = await readLock(path);
          if (held?.line?.owner !== mine.owner || held.line.pid !== mine.pid) return;
          try {
            await unlink(path);
          } catch {
            // Already gone.
          }
        },
      };
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code !== 'EEXIST') throw err;
    }
    const held = await readLock(path);
    // Gone since the create failed: try again at once.
    if (held === undefined) continue;
    const since = held.line !== undefined ? Date.parse(held.line.at) : held.modifiedAt;
    // A lock whose process is gone (killed, so it never released) is stale at once, whatever its `at`.
    const dead = held.line !== undefined && !processAlive(held.line.pid);
    if (dead || !Number.isFinite(since) || now().getTime() - since > options.staleMs) {
      // Removed only if it still reads as the stale one, so a lock made a moment ago by another asker is not removed.
      const again = await readLock(path);
      if (again?.raw === held.raw) {
        try {
          await unlink(path);
        } catch {
          // Another asker took it over first.
        }
      }
      continue;
    }
    if (now().getTime() >= deadline) return { ok: false, heldBy: held.line?.owner ?? 'another process' };
    await new Promise((resolve) => setTimeout(resolve, Math.max(1, Math.min(pollMs, deadline - now().getTime()))));
  }
}
