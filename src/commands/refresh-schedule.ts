import { loadConfig } from '../config/env';
import { describeFailure } from '../core/failure-text';
import { cronLines, REFRESH_TASK_NAME, runPowerShell, scheduleScript } from './refresh-task';

/**
 * `npm run refresh:schedule`: on Windows, registers (or replaces) the task that runs `npm run refresh` every
 * REFRESH_SCHEDULE_EVERY_MINUTES from REFRESH_SCHEDULE_FROM to REFRESH_SCHEDULE_TO each day, from this project folder. On
 * other systems it prints the cron lines to add. Run it again after changing those settings.
 */
export async function run(): Promise<number> {
  const config = loadConfig({ requireAi: false, requireKeywords: false });
  const projectDir = process.cwd();
  const { from, to, everyMinutes } = config.refresh.schedule;
  const when = `every ${everyMinutes} minutes from ${from} to ${to}, every day`;
  if (process.platform !== 'win32') {
    console.log(`Add these lines with crontab -e to refresh the profiles ${when}:`);
    for (const line of cronLines(projectDir, config)) console.log(line);
    return 0;
  }
  try {
    const next = runPowerShell(scheduleScript(projectDir, config));
    console.log(`Scheduled "${REFRESH_TASK_NAME}": npm run refresh ${when}, while you are logged on to Windows.`);
    console.log(`Next run: ${next || 'unknown'}. Output goes to ${config.run.dataDir.replace(/[\\/]+$/, '')}/refresh.log.`);
    console.log('Remove it with npm run refresh:unschedule.');
    return 0;
  } catch (err) {
    console.error(`Could not register the scheduled task: ${describeFailure(err)}`);
    return 1;
  }
}
