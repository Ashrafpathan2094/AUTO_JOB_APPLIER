import { describeFailure } from '../core/failure-text';
import { REFRESH_TASK_NAME, runPowerShell, unscheduleScript } from './refresh-task';

/** `npm run refresh:unschedule`: removes the Windows task that `npm run refresh:schedule` registered. */
export async function run(): Promise<number> {
  if (process.platform !== 'win32') {
    console.log('Remove the npm run refresh lines with crontab -e.');
    return 0;
  }
  try {
    const result = runPowerShell(unscheduleScript());
    console.log(result === 'removed' ? `Removed the scheduled task "${REFRESH_TASK_NAME}".` : `No scheduled task "${REFRESH_TASK_NAME}" was registered.`);
    return 0;
  } catch (err) {
    console.error(`Could not remove the scheduled task: ${describeFailure(err)}`);
    return 1;
  }
}
