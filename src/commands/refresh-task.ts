import { spawnSync } from 'node:child_process';
import { resolve } from 'node:path';
import { minutesOfDay, type Config } from '../config/env';

/** The name of the Windows scheduled task that runs `npm run refresh`. */
export const REFRESH_TASK_NAME = 'Job Auto Applier profile refresh';

/**
 * A PowerShell string literal: single quotes, with every quote mark inside doubled. PowerShell ends a single-quoted string at
 * the curly single quotes as well as the plain one, so those are doubled too.
 */
const psQuote = (text: string): string => `'${text.replace(/['‘’‚‛]/g, (mark) => mark + mark)}'`;

/**
 * Refuses a folder path cmd.exe cannot carry safely inside the task's command: a double quote would end the quoted path, and
 * a percent sign would be read as a variable even inside quotes.
 */
function cmdSafe(path: string, what: string): string {
  if (/["%]/.test(path)) throw new Error(`the ${what} path has a " or a % in it, which the scheduled command cannot carry; move it to a plainer folder`);
  return path;
}

/**
 * The PowerShell that registers (or replaces) the scheduled task: `npm run refresh` in the project folder, its output added
 * to the refresh log, every `everyMinutes` from `from` to `to` (both included) each day. It runs only while the owner is
 * logged on (the browser must show: Naukri refuses a hidden one), starts a missed run when the computer is next available,
 * runs on battery too, never runs two at once, and gives up on a run after 20 minutes.
 */
export function scheduleScript(projectDir: string, config: Config): string {
  const { from, to, everyMinutes } = config.refresh.schedule;
  // One minute past the last start, so the run at `to` itself is inside the repetition.
  const durationMinutes = minutesOfDay(to) - minutesOfDay(from) + 1;
  const log = cmdSafe(resolve(projectDir, config.run.dataDir, 'refresh.log'), 'refresh log');
  const command = `/c cd /d "${cmdSafe(projectDir, 'project folder')}" && npm run refresh >> "${log}" 2>&1`;
  return [
    "$ErrorActionPreference = 'Stop'",
    `$action = New-ScheduledTaskAction -Execute 'cmd.exe' -Argument ${psQuote(command)} -WorkingDirectory ${psQuote(projectDir)}`,
    `$trigger = New-ScheduledTaskTrigger -Daily -At ${psQuote(from)}`,
    `$repeat = New-ScheduledTaskTrigger -Once -At ${psQuote(from)} -RepetitionInterval (New-TimeSpan -Minutes ${everyMinutes}) -RepetitionDuration (New-TimeSpan -Minutes ${durationMinutes})`,
    '$trigger.Repetition = $repeat.Repetition',
    '$settings = New-ScheduledTaskSettingsSet -StartWhenAvailable -MultipleInstances IgnoreNew -ExecutionTimeLimit (New-TimeSpan -Minutes 20) -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries',
    '$principal = New-ScheduledTaskPrincipal -UserId ([System.Security.Principal.WindowsIdentity]::GetCurrent().Name) -LogonType Interactive',
    `Register-ScheduledTask -TaskName ${psQuote(REFRESH_TASK_NAME)} -Action $action -Trigger $trigger -Settings $settings -Principal $principal -Description ${psQuote('Refreshes the job-site profiles (npm run refresh) so recruiters find them.')} -Force | Out-Null`,
    `(Get-ScheduledTask -TaskName ${psQuote(REFRESH_TASK_NAME)} | Get-ScheduledTaskInfo).NextRunTime.ToString('yyyy-MM-dd HH:mm')`,
  ].join('\n');
}

/** The PowerShell that removes the scheduled task, saying `none` when there was none. */
export function unscheduleScript(): string {
  return [
    "$ErrorActionPreference = 'Stop'",
    `$task = Get-ScheduledTask -TaskName ${psQuote(REFRESH_TASK_NAME)} -ErrorAction SilentlyContinue`,
    "if ($null -eq $task) { 'none' } else { Unregister-ScheduledTask -TaskName " + psQuote(REFRESH_TASK_NAME) + " -Confirm:$false; 'removed' }",
  ].join('\n');
}

/** Runs a PowerShell script and resolves with its output, or throws with its error text. */
export function runPowerShell(script: string): string {
  const result = spawnSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-Command', script], {
    encoding: 'utf8',
    windowsHide: true,
  });
  if (result.error) throw result.error;
  if (result.status !== 0) throw new Error((result.stderr || result.stdout || `PowerShell exited with ${result.status}`).trim().split('\n')[0]);
  return result.stdout.trim();
}

/** The cron lines that run the refresh on macOS or Linux at the same times, for the owner to add with `crontab -e`. */
export function cronLines(projectDir: string, config: Config): string[] {
  const { from, to, everyMinutes } = config.refresh.schedule;
  const lines: string[] = [];
  // Single quotes keep the shell from expanding $ and backticks in a path; a % starts a new line in crontab unless escaped.
  const shellQuote = (text: string): string => `'${text.replace(/'/g, "'\\''")}'`.replace(/%/g, '\\%');
  const log = shellQuote(resolve(projectDir, config.run.dataDir, 'refresh.log'));
  for (let at = minutesOfDay(from); at <= minutesOfDay(to); at += everyMinutes) {
    lines.push(`${at % 60} ${Math.floor(at / 60)} * * * cd ${shellQuote(projectDir)} && npm run refresh >> ${log} 2>&1`);
  }
  return lines;
}
