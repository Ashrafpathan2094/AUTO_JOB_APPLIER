import { sanitizeLogText } from './terminal-text';

export type LogLevel = 'debug' | 'info' | 'warn' | 'error';

export type LogSink = Pick<Console, 'debug' | 'info' | 'warn' | 'error'>;

export interface Logger {
  readonly level: LogLevel;
  debug(...args: unknown[]): void;
  info(...args: unknown[]): void;
  warn(...args: unknown[]): void;
  error(...args: unknown[]): void;
}

const ORDER: Record<LogLevel, number> = { debug: 0, info: 1, warn: 2, error: 3 };

export function createLogger(level: LogLevel = 'info', sink: LogSink = console): Logger {
  const emit = (at: LogLevel, args: unknown[]) => {
    if (ORDER[at] < ORDER[level]) return;
    // Log text can carry scraped or remote content: strip terminal controls and mark continuation lines so it cannot
    // move the cursor or pass for another log entry.
    const safeArgs = args.map((arg) => (typeof arg === 'string' ? sanitizeLogText(arg) : arg));
    sink[at](`${new Date().toISOString()} [${at}]`, ...safeArgs);
  };
  return {
    level,
    debug: (...args) => emit('debug', args),
    info: (...args) => emit('info', args),
    warn: (...args) => emit('warn', args),
    error: (...args) => emit('error', args),
  };
}
