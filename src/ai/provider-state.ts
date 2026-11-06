import { mkdir, open, readFile, rename, rm, stat, writeFile } from 'node:fs/promises';
import { dirname } from 'node:path';

export interface ProviderStateEntry {
  cooldownUntil: string | null;
  consecutiveRateLimits: number;
  lastSuccessAt: string | null;
  totals: { calls: number; successes: number; rateLimits: number; failures: number };
}

export interface ProviderStateFile {
  providers: Record<string, ProviderStateEntry>;
}

export interface ProviderStatePersistence {
  load(): Promise<ProviderStateFile>;
  /** Saves the state and resolves with the state as it now stands: whatever another process saved meanwhile is merged in. */
  save(state: ProviderStateFile): Promise<ProviderStateFile>;
}

export function emptyProviderState(): ProviderStateEntry {
  return {
    cooldownUntil: null,
    consecutiveRateLimits: 0,
    lastSuccessAt: null,
    totals: { calls: 0, successes: 0, rateLimits: 0, failures: 0 },
  };
}

/** The later of two ISO times, with null the earliest of all. */
function later(a: string | null, b: string | null): string | null {
  if (a === null) return b;
  if (b === null) return a;
  return Date.parse(a) >= Date.parse(b) ? a : b;
}

/**
 * The state to write when `ours` is saved over `file`, the file as it is now, both having started from `base`: another
 * process's changes since base are kept beside ours. Each counter adds both sides' increases; a cooldown keeps the later end,
 * with null the earliest; consecutiveRateLimits is ours when we changed it, otherwise the file's; lastSuccessAt is the later.
 */
export function mergeProviderStates(file: ProviderStateFile, ours: ProviderStateFile, base: ProviderStateFile): ProviderStateFile {
  const providers: Record<string, ProviderStateEntry> = {};
  for (const name of new Set([...Object.keys(file.providers), ...Object.keys(ours.providers)])) {
    const theirs = file.providers[name] ?? emptyProviderState();
    const mine = ours.providers[name] ?? emptyProviderState();
    const before = base.providers[name] ?? emptyProviderState();
    const counter = (key: keyof ProviderStateEntry['totals']): number =>
      Math.max(0, theirs.totals[key] + mine.totals[key] - before.totals[key]);
    // A cooldown that has passed is as good as none, so the file does not keep stale times.
    const cooldownUntil = later(theirs.cooldownUntil, mine.cooldownUntil);
    providers[name] = {
      cooldownUntil: cooldownUntil !== null && Date.parse(cooldownUntil) > Date.now() ? cooldownUntil : null,
      consecutiveRateLimits:
        mine.consecutiveRateLimits !== before.consecutiveRateLimits ? mine.consecutiveRateLimits : theirs.consecutiveRateLimits,
      lastSuccessAt: later(theirs.lastSuccessAt, mine.lastSuccessAt),
      totals: { calls: counter('calls'), successes: counter('successes'), rateLimits: counter('rateLimits'), failures: counter('failures') },
    };
  }
  return { providers };
}

/** A lock older than this belongs to a process that died holding it. */
const LOCK_STALE_MS = 5000;
/** How long a save waits for another process's lock before going on without it, rather than losing the state. */
const LOCK_WAIT_MS = 3000;

/**
 * Runs `work` while holding the lock file, so two processes never read, merge, and write the state at the same time. A holder
 * that keeps the lock past LOCK_WAIT_MS is given up on: the work goes ahead without the lock and leaves the holder's lock alone.
 */
async function withLock<T>(lockPath: string, work: () => Promise<T>): Promise<T> {
  const deadline = Date.now() + LOCK_WAIT_MS;
  let acquired = false;
  while (!acquired) {
    try {
      const handle = await open(lockPath, 'wx');
      await handle.close();
      acquired = true;
      break;
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code !== 'EEXIST') throw err;
    }
    try {
      const { mtimeMs } = await stat(lockPath);
      if (Date.now() - mtimeMs > LOCK_STALE_MS) {
        await rm(lockPath, { force: true });
        continue;
      }
    } catch {
      continue; // the holder let go between the two calls
    }
    if (Date.now() > deadline) break;
    await new Promise((resolve) => setTimeout(resolve, 5 + Math.random() * 20));
  }
  try {
    return await work();
  } finally {
    if (acquired) await rm(lockPath, { force: true });
  }
}

export class ProviderStateStore implements ProviderStatePersistence {
  private queue: Promise<unknown> = Promise.resolve();
  /** The state as last loaded or saved: what this process's own changes are counted from at the next save. */
  private base: ProviderStateFile = { providers: {} };

  constructor(private readonly path: string) {}

  async load(): Promise<ProviderStateFile> {
    const state = await this.read();
    this.base = structuredClone(state);
    return state;
  }

  /** Saves are chained within the process, and a lock file keeps the processes in turn, so no write is lost. */
  save(state: ProviderStateFile): Promise<ProviderStateFile> {
    const next = this.queue.catch(() => {}).then(() => this.mergeAndWrite(state));
    this.queue = next;
    return next;
  }

  private async read(): Promise<ProviderStateFile> {
    let text: string;
    try {
      text = await readFile(this.path, 'utf8');
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code === 'ENOENT') return { providers: {} };
      throw err;
    }
    try {
      const parsed = JSON.parse(text) as Partial<ProviderStateFile>;
      if (parsed && typeof parsed === 'object' && parsed.providers && typeof parsed.providers === 'object') {
        return { providers: parsed.providers };
      }
    } catch {
      // fall through: a corrupt file is treated as empty
    }
    return { providers: {} };
  }

  private async mergeAndWrite(ours: ProviderStateFile): Promise<ProviderStateFile> {
    await mkdir(dirname(this.path), { recursive: true });
    return withLock(`${this.path}.lock`, async () => {
      const merged = mergeProviderStates(await this.read(), ours, this.base);
      // Written beside the file under this process's own name and moved over it, so two processes never share a temp file.
      const tmp = `${this.path}.${process.pid}.tmp`;
      await writeFile(tmp, JSON.stringify(merged, null, 2), 'utf8');
      await rename(tmp, this.path);
      this.base = structuredClone(merged);
      return merged;
    });
  }
}
