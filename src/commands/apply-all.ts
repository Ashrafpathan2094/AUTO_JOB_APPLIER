import { spawn } from 'node:child_process';
import type { CommandContext } from '../cli';
import { SITES, type SiteInfo } from '../portals/sites';

/** What `apply:all` does: one console window per site on Windows, or the commands to run in separate terminals elsewhere. */
export type LaunchPlan = { windows: Array<{ title: string; command: string }> } | { lines: string[] };

/** The plan for this system and these sites: each site's own `npm run apply:<site>`, titled with its name. */
export function launchPlan(platform: NodeJS.Platform, sites: readonly SiteInfo[]): LaunchPlan {
  const commands = sites.map((site) => ({ title: site.name, command: `npm run apply:${site.id}` }));
  return platform === 'win32' ? { windows: commands } : { lines: commands.map((entry) => entry.command) };
}

/**
 * `npm run apply:all` (spec section 8): starts every site's run at once, each in a console window of its own, and ends. Each
 * window is a full run with its own prompts, so a login or a check on one site is dealt with there while the others go on; a
 * site already running refuses in its own window. The windows take this command's settings, `DRY_RUN` included, and stay
 * open when their run ends, so its summary can be read.
 */
export async function run(_context: CommandContext): Promise<number> {
  const plan = launchPlan(process.platform, SITES);
  if ('lines' in plan) {
    console.log('Run each of these in a terminal of its own; each run goes on by itself:');
    for (const line of plan.lines) console.log(`  ${line}`);
    return 0;
  }
  for (const window of plan.windows) {
    // `start "<title>" cmd.exe /k <command>`: a new console window, titled with the site's name, left open when the run ends.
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
  console.log('Each window is a full run. Close a window, or press Ctrl+C in it, to stop that site; the others go on.');
  return 0;
}
