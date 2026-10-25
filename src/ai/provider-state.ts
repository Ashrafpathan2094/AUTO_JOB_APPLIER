import { mkdir, readFile, rename, writeFile } from 'node:fs/promises';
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
  save(state: ProviderStateFile): Promise<void>;
}

export function emptyProviderState(): ProviderStateEntry {
  return {
    cooldownUntil: null,
    consecutiveRateLimits: 0,
    lastSuccessAt: null,
    totals: { calls: 0, successes: 0, rateLimits: 0, failures: 0 },
  };
}

export class ProviderStateStore implements ProviderStatePersistence {
  constructor(private readonly path: string) {}

  async load(): Promise<ProviderStateFile> {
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

  async save(state: ProviderStateFile): Promise<void> {
    await mkdir(dirname(this.path), { recursive: true });
    const tmp = `${this.path}.tmp`;
    await writeFile(tmp, JSON.stringify(state, null, 2), 'utf8');
    await rename(tmp, this.path);
  }
}
