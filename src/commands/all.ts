import type { CommandContext } from '../cli';
import { SITES } from '../portals/sites';
import { launch, launchPlan, POSTS_WINDOW } from './apply-all';

/**
 * `npm run all`: every site's run and the LinkedIn posts run at once, each in a console window of its own, the posts window
 * last; elsewhere than Windows, the four commands to run in four terminals. Each window is a full run with its own settings,
 * so `DRY_RUN=true` makes all four dry, and a posts run already going refuses in its window as a site's run does.
 */
export async function run(_context: CommandContext): Promise<number> {
  return launch(launchPlan(process.platform, SITES, [POSTS_WINDOW]));
}
