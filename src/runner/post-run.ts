import type { Config } from '../config/env';
import { redactContacts } from '../core/contacts';
import { describeFailure } from '../core/failure-text';
import type { Logger } from '../core/logger';
import { judgeOpenings, type PostScanner } from '../matching/post-scanner';
import { isAuthorName, isPersonProfile, maskAuthorName, withPlaceholders } from '../matching/post-placeholders';
import { LinkedInStop, postedAtFrom, type readPosts } from '../portals/linkedin/posts';
import type { OutboxStore } from '../storage/email-outbox-store';
import type { JdContactsStore } from '../storage/jd-contacts-store';
import type { JdTextStore } from '../storage/jd-text-store';
import { textHashOf, type LinkedInPostsStore, type PostLine, type PostOpening, type PostVerdict } from '../storage/linkedin-posts-store';
import type { PostRunLine, PostRunsStore } from '../storage/post-runs-store';
import { makeRunId } from './run';

export interface PostRunDeps {
  posts: Pick<LinkedInPostsStore, 'latestById' | 'latestByTextHash' | 'append'>;
  runs: Pick<PostRunsStore, 'append'>;
  contacts: Pick<JdContactsStore, 'record'>;
  texts: Pick<JdTextStore, 'record'>;
  outbox: Pick<OutboxStore, 'latest'>;
  /** Reads at most `max` new posts of one search line, leaving out the posts `skip` says are handled. */
  read: (words: string, skip: (id: string) => boolean, max: number) => ReturnType<typeof readPosts>;
  /** Undefined when AI_PROVIDERS is none: posts are then kept unscored. */
  scan: PostScanner['scan'] | undefined;
  /**
   * Writes and sends the emails for the addresses this run queued, and answers how many went out. Called once, after the last
   * search and before the run's finished line, only with LINKEDIN_POST_SEND_EMAILS on, in a live run, with addresses queued, and
   * not after a stop; it handles its own failures.
   */
  send?: (queued: PostRunSummary['queued']) => Promise<number>;
  settings: Config['linkedin']['posts'] & { dryRun: boolean; resumeHash: string };
  log: Logger;
  shouldStop?: () => boolean;
  /** The run's id, when the caller has already named it (its heartbeat file carries it); made from the clock otherwise. */
  runId?: string;
  now?: () => Date;
  sleep?: (ms: number) => Promise<void>;
}

type FinishedCounts = Extract<PostRunLine, { event: 'finished' }>['counts'];

export interface PostRunSummary {
  runId: string;
  counts: FinishedCounts;
  stoppedBecause?: string;
  login: 'ok' | 'needed' | 'check';
  /** The addresses this run handed to the Emails page, in memory only: they are never printed or logged. */
  queued: Array<{ address: string; postId: string }>;
}

/** Why a run ends when LinkedIn sends the browser off its own site; the command exits 1 on it. */
export const OFF_SITE_STOP = 'LinkedIn sent the browser away from the posts search';

/**
 * Writes the two lines of a run that stopped at its start, before any search: LinkedIn showed no login or showed a check. The
 * finished line carries the login state and no counts, as a stop in the middle of a run does.
 */
export async function recordRunNotStarted(input: {
  runs: Pick<PostRunsStore, 'append'>;
  runId: string;
  settings: Pick<Config['linkedin']['posts'], 'searches' | 'date' | 'sendEmails'> & { dryRun: boolean };
  login: 'needed' | 'check';
  stoppedBecause: string;
  log: Logger;
  now?: () => Date;
}): Promise<void> {
  const now = input.now ?? (() => new Date());
  const { settings } = input;
  // A failure to write is a warning, as in a run: the command still tells the owner what to do and exits 1.
  try {
    await input.runs.append({
      runId: input.runId,
      event: 'started',
      at: now().toISOString(),
      searches: settings.searches,
      date: settings.date,
      dryRun: settings.dryRun,
      sendEmails: settings.sendEmails,
    });
    await input.runs.append({
      runId: input.runId,
      event: 'finished',
      at: now().toISOString(),
      counts: { read: 0, new: 0, scored: 0, jobs: 0, fit: 0, withAddress: 0, queued: 0, sent: 0, unscored: 0, short: 0 },
      stoppedBecause: input.stoppedBecause,
      login: input.login,
    });
  } catch {
    input.log.warn('the run could not write its lines');
  }
}

/** Why a run ends when the owner stops it. */
const INTERRUPTED = 'you pressed Ctrl+C';

/** What a post with no role in it is recorded as, so the email writer has a title to go on. */
const DEFAULT_ROLE = 'the role in your post';

const wordCount = (text: string): number => text.split(/\s+/).filter((word) => word !== '').length;

/** What a post is kept unscored for when it is too short to be a job post and holds no address. */
const shortReason = (minWords: number): string => `fewer than ${minWords} words`;

/** A failure as one line with no address in it: a navigation error names the page it was going to. */
export function plainFailure(err: unknown): string {
  return redactContacts(describeFailure(err)).replace(/https?:\/\/\S+/gi, '').replace(/\s+/g, ' ').trim();
}

/**
 * The openings with a company that is the post's author (or the author's masked name) left out, when the author is a person (a
 * profile link, or none): a person is never a job's company. A post by a company page keeps its own name as the company.
 */
function withoutAuthorCompany<T extends { company?: string }>(openings: T[], author: { name: string; url?: string }): T[] {
  const authorName = author.name;
  if (author.url !== undefined && !isPersonProfile(author.url)) return openings;
  return openings.map((opening) => {
    if (opening.company === undefined || !(isAuthorName(opening.company, authorName) || /\[author\]/i.test(opening.company))) return opening;
    const { company: _company, ...rest } = opening;
    return rest as T;
  });
}

/**
 * One posts run: for each search line, the newest posts are read, each new one is scored by the AI (or its stored verdict is
 * reused), kept on the Posts store, and the addresses of its fitting openings are handed to the Emails page. The log counts
 * addresses, links, and posts and names none of them.
 */
export async function runPosts(deps: PostRunDeps): Promise<PostRunSummary> {
  const { settings, log } = deps;
  const now = deps.now ?? (() => new Date());
  const runId = deps.runId ?? makeRunId(now());
  const counts: FinishedCounts = { read: 0, new: 0, scored: 0, jobs: 0, fit: 0, withAddress: 0, queued: 0, sent: 0, unscored: 0, short: 0 };
  const queued: PostRunSummary['queued'] = [];
  const queuedAddresses = new Set<string>();
  let stoppedBecause: string | undefined;
  let login: PostRunSummary['login'] = 'ok';

  await deps.runs.append({
    runId,
    event: 'started',
    at: now().toISOString(),
    searches: settings.searches,
    date: settings.date,
    dryRun: settings.dryRun,
    sendEmails: settings.sendEmails,
  });

  // A line can stand in for a reading when it was scored against the current resume text (a post left unscored is read again).
  // A post is handled when its line also queued what it should: a dry run's line from an earlier run did not, so a live run reads the post again.
  const byId = await deps.posts.latestById();
  const byText = await deps.posts.latestByTextHash();
  const outboxAddresses = new Set([...(await deps.outbox.latest()).keys()].map((address) => address.toLowerCase()));
  const scoredNow = (line: PostLine | undefined): line is PostLine =>
    line !== undefined && line.resumeHash === settings.resumeHash && !('unscored' in line.verdict);
  // A post kept unscored for being short has nothing to queue or to score again while its text is still under the setting and
  // still holds no address, whatever resume or run wrote the line.
  const stillShort = (line: PostLine | undefined): boolean =>
    line !== undefined && 'unscored' in line.verdict && line.emails.length === 0 && wordCount(line.text) < settings.minWords;
  const handled = (line: PostLine | undefined): boolean => (scoredNow(line) && (line.dryRun !== true || line.runId === runId)) || stillShort(line);

  // The AI could not be used: the reason, kept for every later post.
  let scanOff: string | undefined = deps.scan === undefined ? 'AI_PROVIDERS is none' : undefined;
  // True once the AI stopped answering during this run (not when it was never asked): the other searches are then not read.
  let scanLost = false;
  let stopNow = false;
  const stopped = (): boolean => deps.shouldStop?.() === true;

  // The counts of the search in hand, added to the run's when the search ends, or when a failure ends the run in the middle of it.
  let search = { read: 0, new: 0, jobs: 0, fit: 0, withAddress: 0 };
  const addSearch = (): void => {
    counts.read += search.read;
    counts.new += search.new;
    counts.jobs += search.jobs;
    counts.fit += search.fit;
    counts.withAddress += search.withAddress;
    search = { read: 0, new: 0, jobs: 0, fit: 0, withAddress: 0 };
  };
  try {
    for (const words of settings.searches) {
      if (stopped()) {
        stoppedBecause = INTERRUPTED;
        break;
      }
      // readPosts opens the page even for none, so a run at its cap never asks.
      const room = Math.min(settings.maxPerSearch, settings.maxPerRun - counts.new);
      if (room <= 0) break;
      search = { read: 0, new: 0, jobs: 0, fit: 0, withAddress: 0 };
      const skipped = new Set<string>();
      const skip = (id: string): boolean => {
        if (!handled(byId.get(id))) return false;
        skipped.add(id);
        return true;
      };

      let result: Awaited<ReturnType<typeof readPosts>>;
      try {
        result = await deps.read(words, skip, room);
      } catch (err) {
        if (err instanceof LinkedInStop) {
          login = err.kind === 'login' ? 'needed' : err.kind === 'check' ? 'check' : 'ok';
          stoppedBecause = err.kind === 'login' ? 'LinkedIn asked for a login' : err.kind === 'check' ? 'LinkedIn showed a check' : OFF_SITE_STOP;
          log.warn(`linkedin: the run stopped (${stoppedBecause}); nothing is retried`);
          break;
        }
        throw err;
      }
      search.read += skipped.size;
      // Posts were on the page but none could be read: the reader's guesses no longer match LinkedIn's page.
      if (result.posts.length === 0 && result.unreadable > 0) {
        log.warn(`"${words}": ${result.unreadable} posts were found but none could be read: LinkedIn's page may have changed; run npm run spike:linkedin`);
      }

      for (const post of result.posts.slice(0, room)) {
        // The same post found again by another search line of this run is already handled.
        search.read += 1;
        if (handled(byId.get(post.id))) continue;
        search.new += 1;
        // The AI's copy and the text kept for the email writer: a person's own name is masked in it, a company page's is not.
        const found = withPlaceholders(post.text);
        const placed = isPersonProfile(post.author.url) ? { ...found, text: maskAuthorName(found.text, post.author.name) } : found;
        const textHash = textHashOf(post.text);
        const earlier = byText.get(textHash);
        const at = now().toISOString();

        let verdict: PostVerdict;
        let keptShort = false;
        if (scoredNow(earlier) && !('unscored' in earlier.verdict)) {
          // A repost: the stored reading is kept (its provider and model with it) and the rule is applied again.
          verdict = withJudgement(earlier.verdict, settings, post.author);
        } else if (wordCount(post.text) < settings.minWords && placed.emails.length === 0) {
          // Too short to be a job post and with no address to write to: kept without a request. A short post with an address is scanned.
          verdict = { unscored: shortReason(settings.minWords) };
          keptShort = true;
        } else if (scanOff !== undefined) {
          verdict = { unscored: scanOff === 'AI_PROVIDERS is none' ? scanOff : `no AI provider could score posts (${scanOff})` };
        } else {
          const outcome = await deps.scan!({ text: placed.text, emailCount: placed.emails.length, linkCount: placed.links.length, id: post.id });
          if (outcome.kind === 'unavailable') {
            scanOff = outcome.reason;
            scanLost = true;
            stoppedBecause = `no AI provider could score posts (${outcome.reason})`;
            verdict = { unscored: stoppedBecause };
          } else if (outcome.kind === 'invalid') {
            verdict = { unscored: `the AI reply could not be read (${outcome.provider})` };
          } else if (!outcome.parsed.job) {
            verdict = { job: false, openings: [], provider: outcome.provider, model: outcome.model };
          } else {
            verdict = {
              job: true,
              openings: judgeOpenings(withoutAuthorCompany(outcome.parsed.openings, post.author), { minScore: settings.minScore, places: settings.locations }),
              provider: outcome.provider,
              model: outcome.model,
            };
          }
        }

        const handedOver: string[] = [];
        if ('unscored' in verdict) {
          if (keptShort) counts.short += 1;
          else counts.unscored += 1;
        } else {
          counts.scored += 1;
          if (verdict.job) search.jobs += 1;
          // Fitting does not depend on an address; only a fitting opening that names one is handed to the Emails page.
          const fitting = verdict.openings.filter((opening) => opening.fits);
          if (fitting.length > 0) search.fit += 1;
          const withEmail = fitting.filter((opening) => opening.emailRef !== undefined && placed.emails[opening.emailRef - 1] !== undefined);
          if (withEmail.length > 0) search.withAddress += 1;
          for (const opening of withEmail) {
            const address = placed.emails[(opening.emailRef as number) - 1] as string;
            const key = address.toLowerCase();
            if (outboxAddresses.has(key) || queuedAddresses.has(key)) continue;
            if (settings.dryRun) continue;
            await deps.contacts.record(
              { portal: 'linkedin', id: post.id, title: opening.role ?? DEFAULT_ROLE, company: opening.company ?? '' },
              [{ kind: 'email', value: address }, ...placed.links.map((link) => ({ kind: 'link' as const, value: link.value, ...(link.text === undefined ? {} : { text: link.text }) }))],
              at,
            );
            // The placeholder copy, not the post: its other addresses and phone numbers must not reach the email writer.
            await deps.texts.record({ portal: 'linkedin', id: post.id }, placed.text, at);
            queuedAddresses.add(key);
            handedOver.push(address);
            queued.push({ address, postId: post.id });
          }
        }

        const postedAt = postedAtFrom(post.age, new Date(at));
        const line: PostLine = {
          id: post.id,
          url: post.url,
          search: words,
          author: post.author,
          age: post.age,
          ...(postedAt === undefined ? {} : { postedAt }),
          text: post.text,
          textHash,
          emails: placed.emails,
          links: placed.links,
          verdict,
          resumeHash: settings.resumeHash,
          queued: handedOver,
          ...(settings.dryRun ? { dryRun: true } : {}),
          runId,
          at,
        };
        await deps.posts.append(line);
        byId.set(post.id, line);
        byText.set(textHash, line);

        if (stopped()) {
          stoppedBecause = INTERRUPTED;
          stopNow = true;
          break;
        }
      }

      const done = search;
      addSearch();
      log.info(`"${words}": ${done.read} posts, ${done.new} new, ${done.jobs} job posts, ${done.fit} fit, ${done.withAddress} with an address`);
      if (stopNow) break;
      // The AI stopped answering: this search's posts are kept, and no more of LinkedIn is read for posts that cannot be scored.
      if (scanLost) {
        log.info('the AI could not score posts, so the other searches are not read; run again when it is back');
        break;
      }
    }

    counts.queued = queued.length;
    if (deps.send !== undefined && settings.sendEmails && !settings.dryRun && queued.length > 0) {
      if (stoppedBecause !== undefined) {
        log.info('the run stopped, so its queued addresses are not emailed; they are on the Emails page');
      } else {
        try {
          counts.sent = await deps.send(queued);
        } catch (err) {
          log.warn(`the run's emails could not be sent (${redactContacts(describeFailure(err))}); the addresses are on the Emails page`);
        }
      }
    }
  } catch (err) {
    // A failure the run cannot go on from still leaves its finished line, saying so, before it is thrown again.
    addSearch();
    counts.queued = queued.length;
    stoppedBecause = `the run failed: ${plainFailure(err)}`;
    throw err;
  } finally {
    log.info(
      `posts run ${runId}${settings.dryRun ? ' (dry run)' : ''}: ${counts.read} read, ${counts.new} new, ${counts.jobs} job posts, ${counts.fit} fit, ` +
        `${counts.withAddress} with an address, ${counts.queued} addresses queued, ${counts.sent} emails sent, ${counts.short} too short, ${counts.unscored} not scored`,
    );
    try {
      await deps.runs.append({
        runId,
        event: 'finished',
        at: now().toISOString(),
        counts,
        ...(stoppedBecause === undefined ? {} : { stoppedBecause }),
        login,
      });
    } catch {
      log.warn('the run could not write its finished line');
    }
  }
  return { runId, counts, ...(stoppedBecause === undefined ? {} : { stoppedBecause }), login, queued };
}

/** A stored verdict with `fits` and `why` worked out again, since the minimum score or the places may have changed since. */
function withJudgement(verdict: Extract<PostVerdict, { job: boolean }>, settings: PostRunDeps['settings'], author: { name: string; url?: string }): PostVerdict {
  if (!verdict.job) return { ...verdict };
  const bare = verdict.openings.map((opening): Omit<PostOpening, 'fits' | 'why'> => {
    const { fits: _fits, why: _why, ...rest } = opening;
    return rest;
  });
  return { ...verdict, openings: judgeOpenings(withoutAuthorCompany(bare, author), { minScore: settings.minScore, places: settings.locations }) };
}
