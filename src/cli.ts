import { sanitizeLogText } from './core/terminal-text';
import type { PortalId } from './core/types';
import { isSiteId, SITES } from './portals/sites';

/** What a command runs for: the site (`--portal <id>` sets it, and Naukri is the default), and the file for a command that takes one. */
export interface CommandContext {
  portal: PortalId;
  /** True when `--portal` was given, so a command that covers every site by default (refresh) knows to cover one. */
  portalGiven?: boolean;
  /**
   * True for `--portal whatsapp`, which only `check-login` and `browser` take: WhatsApp is not a site the tool applies on, so it
   * is no PortalId (`portal` stays at the default and is not to be read when this is set).
   */
  whatsapp?: boolean;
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
  linkedin: () => import('./commands/linkedin'),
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

/** The commands that also take `--portal whatsapp`: log in to WhatsApp Web, and open its saved browser. No other command does. */
const COMMANDS_WITH_WHATSAPP = new Set(['check-login', 'browser']);

const siteList = (): string => SITES.map((site) => site.id).join(', ');

function usage(): string {
  const names = Object.keys(COMMANDS);
  return `Usage: npm run <command> [-- --portal <site>]\nCommands: ${names.join(', ')}\nSites: ${siteList()} (linkedin has no sync or refresh; npm run linkedin runs its applications and then its posts)
A command that takes a file: test-match <file>
WhatsApp (for the Phones page's messages) is no site to apply on: only check-login and browser take --portal whatsapp`;
}

/**
 * Reads `--portal <id>` or `--portal=<id>`, and one file for a command that takes one. Any other argument, and any site not in
 * the list, is refused with a line that says so. A command that has nothing for a site (sync and refresh for LinkedIn) says so itself.
 */
export function parseArguments(
  args: string[],
  options: { takesFile?: boolean; takesWhatsApp?: boolean } = {},
): { context: CommandContext } | { error: string } {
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
  if (portal === 'whatsapp') {
    if (!options.takesWhatsApp) {
      return { error: 'WhatsApp is not a site the tool applies on. Only check-login and browser take --portal whatsapp.' };
    }
    return { context: { portal: 'naukri', portalGiven: true, whatsapp: true } };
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
  const parsed = parseArguments(argv.slice(3), {
    takesFile: COMMANDS_WITH_FILE.has(name),
    takesWhatsApp: COMMANDS_WITH_WHATSAPP.has(name),
  });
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
