import type { CommandContext } from '../cli';
import { SITES } from '../portals/sites';
import { launch, launchPlan, LINKEDIN_WINDOW } from './apply-all';

/**
 * `npm run all`: the apply runs of every site but LinkedIn, and one LinkedIn window running `npm run linkedin` (its applications,
 * then its posts), all at once, each in a console window of its own, the LinkedIn window last; elsewhere than Windows, the
 * commands to run in separate terminals. LinkedIn's two runs share one saved browser profile, so they take turns in one window
 * instead of getting a window each. Each window is a full run with its own settings, so `DRY_RUN=true` makes all of them dry, and
 * a run already going refuses in its window as a site's run does.
 */
export async function run(_context: CommandContext): Promise<number> {
  return launch(
    launchPlan(
      process.platform,
      SITES.filter((site) => site.id !== 'linkedin'),
      [LINKEDIN_WINDOW],
    ),
  );
}
