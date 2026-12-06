import type { CommandContext } from '../cli';
import { loadConfig } from '../config/env';
import { run as runApplyCommand } from './apply';
import { run as runPostsCommand } from './posts';

/** What the apply part says when LINKEDIN_KEYWORDS names nothing to search for. */
const NO_KEYWORDS = 'LinkedIn applications skipped: LINKEDIN_KEYWORDS lists no keyword (see .env.example)';

/** What the posts part says when LINKEDIN_POST_SEARCHES names nothing to read. */
const NO_SEARCHES = 'LinkedIn posts skipped: LINKEDIN_POST_SEARCHES lists no search line (see .env.example)';

/**
 * `npm run linkedin`: LinkedIn's apply run (`npm run apply:linkedin`) and then its posts run (`npm run posts`), one after the
 * other in this one process, because the two drive one saved browser profile and must never be open at once; `npm run all`
 * opens it as its LinkedIn window. Each part is the command of its own, with its own settings, summary, and dry-run rules.
 *
 * A part whose search is not set is skipped with one line (LINKEDIN_KEYWORDS for the applications, LINKEDIN_POST_SEARCHES for the
 * posts) and the other still runs. Ctrl+C during the applications ends them after the job in hand, as it does on its own, and
 * the posts run does not start. The exit code is the worse of the two parts' (0 is the best); when both are skipped nothing ran,
 * and it is 1.
 */
export async function run(context: CommandContext): Promise<number> {
  // Only the search settings are read here; each part loads and checks its own settings when it starts.
  const config = loadConfig({ requireAi: false, requireKeywords: false });
  // Both commands install their own once-only Ctrl+C handler, which ends that command alone. This one is set before either and
  // only notes that Ctrl+C came, so the posts run is not started after the person asked to stop.
  let interrupted = false;
  process.once('SIGINT', () => {
    interrupted = true;
  });

  let applyCode: number | undefined;
  if (config.linkedin.apply.filters.keywords.length === 0) {
    console.log(NO_KEYWORDS);
  } else {
    applyCode = (await runApplyCommand({ ...context, portal: 'linkedin' })) ?? 0;
  }

  let postsCode: number | undefined;
  if (interrupted) {
    console.log('Interrupted: the LinkedIn posts run was not started.');
  } else if (config.linkedin.posts.searches.length === 0) {
    console.log(NO_SEARCHES);
  } else {
    postsCode = await runPostsCommand(context);
  }

  if (applyCode === undefined && postsCode === undefined) return interrupted ? 0 : 1;
  return Math.max(applyCode ?? 0, postsCode ?? 0);
}
