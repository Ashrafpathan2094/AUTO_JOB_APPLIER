import { sanitizeLogText } from './core/terminal-text';

/** A command may resolve with its exit code; resolving with nothing means 0. */
type CommandModule = { run(): Promise<number | void> };

const COMMANDS: Record<string, () => Promise<CommandModule>> = {
  apply: () => import('./commands/apply'),
  browser: () => import('./commands/browser'),
  'check-login': () => import('./commands/check-login'),
  dashboard: () => import('./commands/dashboard'),
  sync: () => import('./commands/sync'),
  'test-ai': () => import('./commands/test-ai'),
};

function usage(): string {
  const names = Object.keys(COMMANDS);
  return `Usage: npm run <command>\nCommands: ${names.length ? names.join(', ') : '(none implemented yet)'}`;
}

export async function main(argv: string[]): Promise<number> {
  const name = argv[2];
  if (!name) {
    console.error(usage());
    return 2;
  }
  const load = Object.hasOwn(COMMANDS, name) ? COMMANDS[name] : undefined;
  if (!load) {
    console.error(`Unknown command "${name}".\n${usage()}`);
    return 2;
  }
  const mod = await load();
  const code = await mod.run();
  return typeof code === 'number' ? code : 0;
}

main(process.argv).then(
  (code) => process.exit(code),
  (err) => {
    console.error(err instanceof Error ? sanitizeLogText(err.message) : err);
    process.exit(1);
  },
);
