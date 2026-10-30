/**
 * Readers for JSON that came from a remote reply. Each takes an unknown value and gives back a typed one, or undefined when
 * the value is not what the field should hold. None of them throws, so a reply that changes shape leaves fields out instead
 * of breaking the code that reads it.
 */

export function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/** A non-empty string, trimmed. A value of another type is not turned into text. */
export function textOf(value: unknown): string | undefined {
  if (typeof value !== 'string') return undefined;
  const text = value.trim();
  return text === '' ? undefined : text;
}

/** A finite number, from a number or from a string that holds a plain decimal (thousands separators are ignored). */
export function numberOf(value: unknown): number | undefined {
  if (typeof value === 'number') return Number.isFinite(value) ? value : undefined;
  if (typeof value !== 'string') return undefined;
  const digits = value.trim().replace(/,/g, '');
  return /^-?\d+(?:\.\d+)?$/.test(digits) ? Number(digits) : undefined;
}

/** A boolean, from a boolean or from the text "true" or "false". */
export function booleanOf(value: unknown): boolean | undefined {
  if (typeof value === 'boolean') return value;
  if (typeof value !== 'string') return undefined;
  const text = value.trim().toLowerCase();
  if (text === 'true') return true;
  if (text === 'false') return false;
  return undefined;
}

/** An id as text, from a non-empty string or a whole number. */
export function idOf(value: unknown): string | undefined {
  if (typeof value === 'number') return Number.isSafeInteger(value) ? String(value) : undefined;
  return textOf(value);
}

/**
 * An https address. A protocol-relative one (//host/path) is read as https. Any other scheme, or text that is no address at
 * all, gives undefined, so a value from a reply is never shown as a link or an image unless it is a secure web address.
 */
export function httpsUrlOf(value: unknown): string | undefined {
  const text = textOf(value);
  if (text === undefined) return undefined;
  try {
    const url = new URL(text.startsWith('//') ? `https:${text}` : text);
    return url.protocol === 'https:' ? url.href : undefined;
  } catch {
    return undefined;
  }
}

/**
 * The first value `read` accepts under a key that matches `key`, nearest the top, looking through nested objects (not
 * lists) down to `maxDepth` levels below the root. A reply's field can sit at the top or one wrapper down, and this finds
 * it either way. Keys are matched as they are, so the pattern carries the `i` flag when case should not matter.
 */
export function findByKey<T>(root: unknown, key: RegExp, read: (value: unknown) => T | undefined, maxDepth = 2): T | undefined {
  let level: unknown[] = [root];
  for (let depth = 0; depth <= maxDepth && level.length > 0; depth += 1) {
    const next: unknown[] = [];
    for (const node of level) {
      if (!isRecord(node)) continue;
      for (const [name, child] of Object.entries(node)) {
        if (key.test(name)) {
          const found = read(child);
          if (found !== undefined) return found;
        }
        if (isRecord(child)) next.push(child);
      }
    }
    level = next;
  }
  return undefined;
}

const MAX_KEYS_NAMED = 20;
const MAX_KEY_CHARS = 40;

/**
 * The key names of a reply's top level as one line of text, for a log line that says what a reply held when it was not what
 * was expected. Only names, never values: a reply can hold personal details.
 */
export function describeKeys(value: unknown): string {
  if (Array.isArray(value)) return 'a list';
  if (!isRecord(value)) return `a ${value === null ? 'null' : typeof value} value`;
  const names = Object.keys(value);
  if (names.length === 0) return 'an empty object';
  const shown = names.slice(0, MAX_KEYS_NAMED).map((name) => name.slice(0, MAX_KEY_CHARS));
  return `keys: ${shown.join(', ')}${names.length > MAX_KEYS_NAMED ? ', ...' : ''}`;
}

/**
 * The shape of a JSON value as one line of text: key names and value types, never the values themselves, down to `depth`
 * levels (a list shows its first item and how many there are). For a debug line that says what an unfamiliar reply looks
 * like without printing what is in it.
 */
export function describeShape(value: unknown, depth = 3): string {
  if (value === null) return 'null';
  if (Array.isArray(value)) {
    if (value.length === 0) return '[]';
    return depth <= 0 ? `[${value.length} items]` : `[${describeShape(value[0], depth - 1)} x${value.length}]`;
  }
  if (!isRecord(value)) return typeof value;
  const names = Object.keys(value);
  if (depth <= 0) return `{${names.length} keys}`;
  const shown = names
    .slice(0, MAX_KEYS_NAMED)
    .map((name) => `${name.slice(0, MAX_KEY_CHARS)}: ${describeShape(value[name], depth - 1)}`);
  return `{${shown.join(', ')}${names.length > MAX_KEYS_NAMED ? ', ...' : ''}}`;
}
