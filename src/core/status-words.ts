/**
 * Statuses a site gives that are not the employer acting on an application: it went in and waits (Naukri's and Indeed's
 * "Applied" or "Application sent", Wellfound's Pending), it was put away or taken back, it expired (Wellfound expires an
 * application no company acts on in two weeks), or the employer handles it in a system of its own (Wellfound's "Status Updates
 * Offsite"; help.wellfound.com/article/763-status-applications). Any other status is the employer doing something with it:
 * viewed, shortlisted, accepted, rejected.
 */
const NO_EMPLOYER_ACTION = /^(applied|application (sent|submitted)|submitted|pending|archived|withdrawn|expired)$|offsite/i;

/** True when a site's status says the employer did something with the application. One rule for every site and the dashboard. */
export function isEmployerAction(status: string): boolean {
  return !NO_EMPLOYER_ACTION.test(status.trim());
}
