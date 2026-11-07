import { sanitizeLogText } from './core/terminal-text';
import type { PortalId } from './core/types';
import { isSiteId, SITES } from './portals/sites';

/** What a command runs for: the site. `--portal <id>` sets it, and Naukri is the default. */
export interface CommandContext {
  portal: PortalId;
}

/** A command may resolve with its exit code; resolving with nothing means 0. */
type CommandModule = { run(context: CommandContext): Promise<number | void> };

const COMMANDS: Record<string, () => Promise<CommandModule>> = {
  apply: () => import('./commands/apply'),
  'apply-all': () => import('./commands/apply-all'),
  browser: () => import('./commands/browser'),
  'check-login': () => import('./commands/check-login'),
  dashboard: () => import('./commands/dashboard'),
  sync: () => import('./commands/sync'),
  'test-ai': () => import('./commands/test-ai'),
};

const siteList = (): string => SITES.map((site) => site.id).join(', ');

function usage(): string {
  const names = Object.keys(COMMANDS);
  return `Usage: npm run <command> [-- --portal <site>]\nCommands: ${names.join(', ')}\nSites: ${siteList()}`;
}

/** Reads `--portal <id>` or `--portal=<id>`. Any other argument, and any site not in the list, is refused with a line that says so. */
export function parseArguments(args: string[]): { context: CommandContext } | { error: string } {
  let portal = 'naukri';
  for (let i = 0; i < args.length; i += 1) {
    const arg = args[i];
    if (arg === '--portal') {
      const value = args[i + 1];
      if (value === undefined) return { error: `--portal needs a site. Sites: ${siteList()}.` };
      portal = value;
      i += 1;
    } else if (arg.startsWith('--portal=')) {
      portal = arg.slice('--portal='.length);
    } else {
      return { error: `Unknown argument "${sanitizeLogText(arg)}". Use --portal <site>.` };
    }
  }
  if (!isSiteId(portal)) return { error: `Unknown site "${sanitizeLogText(portal)}". Sites: ${siteList()}.` };
  return { context: { portal } };
}

export async function main(argv: string[]): Promise<number> {
  const name = argv[2];
  if (!name) {
    console.error(usage());
    return 2;
  }
  const load = Object.hasOwn(COMMANDS, name) ? COMMANDS[name] : undefined;
  if (!load) {
    console.error(`Unknown command "${sanitizeLogText(name)}".\n${usage()}`);
    return 2;
  }
  const parsed = parseArguments(argv.slice(3));
  if ('error' in parsed) {
    console.error(parsed.error);
    return 2;
  }
  const mod = await load();
  const code = await mod.run(parsed.context);
  return typeof code === 'number' ? code : 0;
}

main(process.argv).then(
  (code) => process.exit(code),
  (err) => {
    console.error(err instanceof Error ? sanitizeLogText(err.message) : err);
    process.exit(1);
  },
);
