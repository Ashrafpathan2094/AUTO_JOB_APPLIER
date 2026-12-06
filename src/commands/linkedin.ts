import type { CommandContext } from '../cli';
import { ConfigError, loadConfig } from '../config/env';
import { describeFailure } from '../core/failure-text';
import { wasPromptInterrupted } from '../runner/pause';
import { LINKEDIN_NOT_SET_UP, run as runApplyCommand } from './apply';
import { run as runPostsCommand } from './posts';

/** What the posts part says when LINKEDIN_POST_SEARCHES names nothing to read. */
const NO_SEARCHES = 'LinkedIn posts skipped: LINKEDIN_POST_SEARCHES lists no search line (see .env.example)';

/**
 * `npm run linkedin`: LinkedIn's apply run (`npm run apply:linkedin`) and then its posts run (`npm run posts`), one after the
 * other in this one process, because the two drive one saved browser profile and must never be open at once; `npm run all`
 * opens it as its LinkedIn window. Each part is the command of its own, with its own settings, summary, and dry-run rules.
 *
 * A part whose search is not set is skipped with one line (LINKEDIN_KEYWORDS for the applications, LINKEDIN_POST_SEARCHES for the
 * posts) and the other still runs; the apply part's line is the one `apply --portal linkedin` prints on its own.
 *
 * The apply part can end in three ways. It returns, with its code (a run that finished, was stopped by Ctrl+C, or stopped on a
 * login, check, or question it could not put right): the posts run follows unless Ctrl+C came. It throws: a setting problem
 * (ConfigError) ends this command with its list, as on its own; anything else (the browser failing to open, Ctrl+C at the first
 * login prompt) is one plain line, that part counts as failed (1), and the posts run follows unless Ctrl+C came. Ctrl+C is told two ways, a process interrupt while a run works and a key press at a
 * prompt (which readline takes, raising no signal; wasPromptInterrupted tells it); either one means the posts run does not
 * start. The posts part is last, so it returns its code or throws, and a throw ends the command as it ends `npm run posts`.
 * The exit code is the worse of the two parts' (0 is the best); when both are skipped nothing ran, and it is 1.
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
    console.log(LINKEDIN_NOT_SET_UP);
  } else {
    try {
      applyCode = (await runApplyCommand({ ...context, portal: 'linkedin' })) ?? 0;
    } catch (err) {
      // A setting problem ends the command with its whole list, as it does on its own: the posts run would meet the same settings.
      if (err instanceof ConfigError) throw err;
      console.log(`The LinkedIn applications stopped: ${describeFailure(err)}`);
      applyCode = 1;
    }
  }

  let postsCode: number | undefined;
  if (interrupted || wasPromptInterrupted()) {
    interrupted = true;
    console.log('Interrupted: the LinkedIn posts run was not started.');
  } else if (config.linkedin.posts.searches.length === 0) {
    console.log(NO_SEARCHES);
  } else {
    postsCode = await runPostsCommand(context);
  }

  if (applyCode === undefined && postsCode === undefined) return interrupted ? 0 : 1;
  return Math.max(applyCode ?? 0, postsCode ?? 0);
}
