import { sanitizeLogText } from './core/terminal-text';
import type { PortalId } from './core/types';
import { isSiteId, SITES } from './portals/sites';

/** What a command runs for: the site (`--portal <id>` sets it, and Naukri is the default), and the file for a command that takes one. */
export interface CommandContext {
  portal: PortalId;
  /** True when `--portal` was given, so a command that covers every site by default (refresh) knows to cover one. */
  portalGiven?: boolean;
  /**
   * Set by `--portal linkedin`, which only check-login and browser take: LinkedIn's posts are a source of addresses and links
   * with a saved login of their own, not a site the tool applies on, so `portal` stays at its default.
   */
  source?: 'linkedin';
  file?: string;
}

/** A command may resolve with its exit code; resolving with nothing means 0. */
type CommandModule = { run(context: CommandContext): Promise<number | void> };

const COMMANDS: Record<string, () => Promise<CommandModule>> = {
  all: () => import('./commands/all'),
  apply: () => import('./commands/apply'),
  'apply-all': () => import('./commands/apply-all'),
  browser: () => import('./commands/browser'),
  'check-login': () => import('./commands/check-login'),
  dashboard: () => import('./commands/dashboard'),
  posts: () => import('./commands/posts'),
  refresh: () => import('./commands/refresh'),
  'refresh-schedule': () => import('./commands/refresh-schedule'),
  'refresh-unschedule': () => import('./commands/refresh-unschedule'),
  sync: () => import('./commands/sync'),
  'test-ai': () => import('./commands/test-ai'),
  'test-match': () => import('./commands/test-match'),
};

/** The commands that take one file as their first argument without `--`. */
const COMMANDS_WITH_FILE = new Set(["test-match"]);

/** The commands that take `--portal linkedin`: the login check and the plain browser, over LinkedIn's own saved profile. */
const COMMANDS_WITH_SOURCE = new Set(['check-login', 'browser']);

/** The answer to `--portal linkedin` on any other command. */
const NOT_A_SITE = 'linkedin is a source of posts, not a site the tool applies on: use npm run posts';

const siteList = (): string => SITES.map((site) => site.id).join(', ');

function usage(): string {
  const names = Object.keys(COMMANDS);
  return `Usage: npm run <command> [-- --portal <site>]\nCommands: ${names.join(', ')}\nSites: ${siteList()}; and linkedin for ${[...COMMANDS_WITH_SOURCE].join(' and ')} only
A command that takes a file: test-match <file>`;
}

/**
 * Reads `--portal <id>` or `--portal=<id>`, and one file for a command that takes one. `--portal linkedin` sets `source` for a
 * command that takes it (`takesSource`) and is refused by every other. Any other argument, and any site not in the list, is
 * refused with a line that says so.
 */
export function parseArguments(args: string[], options: { takesFile?: boolean; takesSource?: boolean } = {}): { context: CommandContext } | { error: string } {
  let portal = 'naukri';
  let portalGiven = false;
  let file: string | undefined;
  for (let i = 0; i < args.length; i += 1) {
    const arg = args[i];
    if (arg === '--portal') {
      const value = args[i + 1];
      if (value === undefined) return { error: `--portal needs a site. Sites: ${siteList()}.` };
      portal = value;
      portalGiven = true;
      i += 1;
    } else if (arg.startsWith('--portal=')) {
      portal = arg.slice('--portal='.length);
      portalGiven = true;
    } else if (options.takesFile && !arg.startsWith('--')) {
      if (file !== undefined) return { error: 'Only one file can be given.' };
      file = arg;
    } else {
      return { error: `Unknown argument "${sanitizeLogText(arg)}". Use --portal <site>.` };
    }
  }
  if (portal === 'linkedin') {
    if (!options.takesSource) return { error: NOT_A_SITE };
    return { context: { portal: 'naukri', source: 'linkedin', ...(file === undefined ? {} : { file }) } };
  }
  if (!isSiteId(portal)) return { error: `Unknown site "${sanitizeLogText(portal)}". Sites: ${siteList()}.` };
  return { context: { portal, ...(portalGiven ? { portalGiven } : {}), ...(file === undefined ? {} : { file }) } };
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
  const parsed = parseArguments(argv.slice(3), { takesFile: COMMANDS_WITH_FILE.has(name), takesSource: COMMANDS_WITH_SOURCE.has(name) });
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
