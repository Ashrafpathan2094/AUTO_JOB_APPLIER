import { spawn } from 'node:child_process';
import type { CommandContext } from '../cli';
import { SITES, type SiteInfo } from '../portals/sites';

/** One console window to open: its title and the command it runs. */
export interface LaunchWindow {
  title: string;
  command: string;
}

/** What `apply:all` and `all` do: one console window per run on Windows, or the commands to run in separate terminals elsewhere. */
export type LaunchPlan = { windows: LaunchWindow[] } | { lines: string[] };

/**
 * The one LinkedIn window `npm run all` opens, in place of LinkedIn's apply window and a posts window of its own: `npm run
 * linkedin` runs LinkedIn's applications and then its posts, one after the other, because the two runs drive one saved browser
 * profile and must not run at once.
 */
export const LINKEDIN_WINDOW: LaunchWindow = { title: 'LinkedIn', command: 'npm run linkedin' };

/** The plan for this system: each site's own `npm run apply:<site>`, titled with its name, then the `more` windows in their order. */
export function launchPlan(platform: NodeJS.Platform, sites: readonly SiteInfo[], more: readonly LaunchWindow[] = []): LaunchPlan {
  const commands = [...sites.map((site) => ({ title: site.name, command: `npm run apply:${site.id}` })), ...more];
  return platform === 'win32' ? { windows: commands } : { lines: commands.map((entry) => entry.command) };
}

/**
 * Starts every run of the plan at once, each in a console window of its own, and ends. Each window is a full run with its own
 * prompts, so a login or a check on one site is dealt with there while the others go on; a run already going refuses in its
 * own window. The windows take this command's settings, `DRY_RUN` included, and stay open when their run ends, so its summary
 * can be read.
 */
export function launch(plan: LaunchPlan): number {
  if ('lines' in plan) {
    console.log('Run each of these in a terminal of its own; each run goes on by itself:');
    for (const line of plan.lines) console.log(`  ${line}`);
    return 0;
  }
  for (const window of plan.windows) {
    // `start "<title>" cmd.exe /k <command>`: a new console window, titled with the run's name, left open when the run ends.
    const child = spawn('cmd.exe', ['/d', '/c', 'start', `"${window.title}"`, 'cmd.exe', '/k', window.command], {
      cwd: process.cwd(),
      env: process.env,
      detached: true,
      stdio: 'ignore',
      windowsVerbatimArguments: true,
    });
    child.unref();
    console.log(`${window.title}: started in a window of its own (${window.command})`);
  }
  console.log('Each window is a full run. Close a window, or press Ctrl+C in it, to stop that run; the others go on.');
  return 0;
}

/** `npm run apply:all` (spec section 8): every site's apply run at once, LinkedIn's among them, each in a window of its own. */
export async function run(_context: CommandContext): Promise<number> {
  return launch(launchPlan(process.platform, SITES));
}
