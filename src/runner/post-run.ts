import type { Config } from '../config/env';
import { redactContacts } from '../core/contacts';
import { describeFailure } from '../core/failure-text';
import { extractContacts } from '../core/jd-contacts';
import type { Logger } from '../core/logger';
import { askedCommentOf, judgeOpenings, type PostScanner } from '../matching/post-scanner';
import { isAuthorName, isPersonProfile, maskAuthorName, withPlaceholders } from '../matching/post-placeholders';
import { LinkedInStop, postedAtFrom, type readPosts } from '../portals/linkedin/posts';
import type { OutboxStore } from '../storage/email-outbox-store';
import type { JdContactsStore } from '../storage/jd-contacts-store';
import { indiaDay } from '../portals/sites';
import type { JdTextStore } from '../storage/jd-text-store';
import { MADE_RESULTS, type CommentLine, type CommentOutcome, type LinkedInCommentsStore } from '../storage/linkedin-comments-store';
import { textHashOf, type LinkedInPostsStore, type PostLine, type PostOpening, type PostVerdict } from '../storage/linkedin-posts-store';
import type { PostRunLine, PostRunsStore } from '../storage/post-runs-store';
import { isMessageable } from '../whatsapp/recipients';
import { randomDelayMs, sleep as realSleep, waitUnlessStopped } from './delays';
import { makeRunId } from './run';

export interface PostRunDeps {
  posts: Pick<LinkedInPostsStore, 'latestById' | 'latestByTextHash' | 'append'>;
  runs: Pick<PostRunsStore, 'append'>;
  contacts: Pick<JdContactsStore, 'record'>;
  texts: Pick<JdTextStore, 'record'>;
  outbox: Pick<OutboxStore, 'latest'>;
  /** Where the comments made are kept; with none, or with no `comment`, a run comments on nothing. */
  comments?: Pick<LinkedInCommentsStore, 'latestByPost' | 'latestByTextHash' | 'countMadeOnDay' | 'append'>;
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
  /**
   * Writes and sends the WhatsApp messages for the phone numbers (with a country code) this run recorded for its fitting posts, and
   * answers the counts. Called once, after the emails, only when the caller sets it (WHATSAPP_SEND_FROM_RUNS on), in a live run that
   * was not stopped, with at least one number; it handles its own failures.
   */
  sendPhones?: (numbers: string[]) => Promise<{ written: number; sent: number }>;
  /**
   * Comments the words a post asks for on the post and answers what came of it, or that a stop was asked for. Called only in a
   * live run with LINKEDIN_POST_COMMENTS on, for a post whose fitting opening asks for a comment, that has none yet, within the
   * run's cap and the day's cap. It throws `LinkedInStop` for a login page, a check, or a page off the search, as `read` does.
   */
  comment?: (post: { id: string; text: string; url: string; search: string; comment: string }) => Promise<CommentOutcome>;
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
  /** What the run's WhatsApp step wrote and sent, when it ran (WHATSAPP_SEND_FROM_RUNS); counts only, kept off the stored finished line. */
  whatsapp?: { written: number; sent: number };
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
  settings: Pick<Config['linkedin']['posts'], 'searches' | 'date' | 'sendEmails' | 'comments'> & { dryRun: boolean };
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
      comments: settings.comments && !settings.dryRun,
    });
    await input.runs.append({
      runId: input.runId,
      event: 'finished',
      at: now().toISOString(),
      counts: { read: 0, new: 0, scored: 0, jobs: 0, fit: 0, withAddress: 0, queued: 0, sent: 0, unscored: 0, short: 0, commentAsked: 0, commented: 0 },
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
  return plainText(describeFailure(err));
}

/** A text as one line with no address, link, or phone number in it. */
function plainText(text: string): string {
  return redactContacts(text).replace(/https?:\/\/\S+/gi, '').replace(/\s+/g, ' ').trim();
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
  const counts: FinishedCounts = { read: 0, new: 0, scored: 0, jobs: 0, fit: 0, withAddress: 0, queued: 0, sent: 0, unscored: 0, short: 0, commentAsked: 0, commented: 0 };
  const queued: PostRunSummary['queued'] = [];
  const queuedAddresses = new Set<string>();
  // The phone numbers with a country code this run recorded for its fitting posts, and what the WhatsApp step made of them.
  const runPhones = new Set<string>();
  let whatsapp: { written: number; sent: number } | undefined;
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
    comments: settings.comments && !settings.dryRun,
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
  // The comments already made, by post and by text, and today's count: read once, and kept up to date in memory as the run comments.
  const commentsByPost = deps.comments ? await deps.comments.latestByPost() : new Map<string, CommentLine>();
  const commentsByText = deps.comments ? await deps.comments.latestByTextHash() : new Map<string, CommentLine>();
  let madeToday = deps.comments ? await deps.comments.countMadeOnDay(indiaDay(now().toISOString())) : 0;
  const waitFor = deps.sleep ?? realSleep;
  // Each of the two limits is said once in a run.
  let saidRunLimit = false;
  let saidDayLimit = false;

  // A post that asked for a comment and was held back (by a cap or a stop) has no line in the comments store, of any result: a live run
  // reads it again, so the comment step can run for it. A line of this run is left alone, so a search line later in the run does not read it twice.
  const canComment = settings.comments && !settings.dryRun && deps.comment !== undefined && deps.comments !== undefined;
  // Once the day's limit is spent a later read could not comment either, so such a post is passed over as any handled post is.
  const awaitingComment = (line: PostLine | undefined): boolean =>
    canComment &&
    settings.commentMaxPerRun > 0 &&
    madeToday < settings.commentMaxPerDay &&
    line !== undefined &&
    line.runId !== runId &&
    askedCommentOf(line.verdict) !== undefined &&
    commentsByPost.get(line.id) === undefined &&
    commentsByText.get(line.textHash) === undefined;
  const handled = (line: PostLine | undefined): boolean =>
    ((scoredNow(line) && (line.dryRun !== true || line.runId === runId)) || stillShort(line)) && !awaitingComment(line);

  // The AI could not be used: the reason, kept for every later post.
  let scanOff: string | undefined = deps.scan === undefined ? 'AI_PROVIDERS is none' : undefined;
  // True once the AI stopped answering during this run (not when it was never asked): the other searches are then not read.
  let scanLost = false;
  let stopNow = false;
  const stopped = (): boolean => deps.shouldStop?.() === true;

  // A login page, a check, or a page off the search ends the run, whether the reading or a comment met it.
  const endsRun = (err: LinkedInStop): void => {
    login = err.kind === 'login' ? 'needed' : err.kind === 'check' ? 'check' : 'ok';
    stoppedBecause = err.kind === 'login' ? 'LinkedIn asked for a login' : err.kind === 'check' ? 'LinkedIn showed a check' : OFF_SITE_STOP;
    log.warn(`linkedin: the run stopped (${stoppedBecause}); nothing is retried`);
  };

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
          endsRun(err);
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
          // A post with a fitting opening keeps its phone numbers whether or not it names an address ("WhatsApp your CV to ..."), once,
          // under the first fitting opening. They come from the post's own text, as the AI's copy shows only [phone]; they go to the
          // Phones page alone. A dry run keeps nothing.
          const first = fitting[0];
          if (first !== undefined && !settings.dryRun) {
            const phones = extractContacts({ text: post.text }).filter((contact) => contact.kind === 'phone');
            if (phones.length > 0) {
              await deps.contacts.record({ portal: 'linkedin', id: post.id, title: first.role ?? DEFAULT_ROLE, company: first.company ?? '' }, phones, at);
              // The placeholder copy again, never the post: a WhatsApp message to these numbers is written from it, and a text
              // already kept for the post (an address it named) is left as it is.
              await deps.texts.record({ portal: 'linkedin', id: post.id }, placed.text, at);
              for (const phone of phones) if (isMessageable(phone.value)) runPhones.add(phone.value);
            }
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

        // A post asks for a comment when a fitting opening says to comment and the post holds the words. The post is counted as
        // asking whether or not it is commented on; the skips below are taken in this order.
        const asked = askedCommentOf(verdict);
        if (asked !== undefined) {
          counts.commentAsked += 1;
          if (!settings.comments) {
            log.debug('a post asks for a comment, but LINKEDIN_POST_COMMENTS is off');
          } else if (settings.dryRun) {
            log.info(`dry run: a live run would comment "${asked}" on a post`);
          } else if (deps.comment === undefined || deps.comments === undefined) {
            log.debug('a post asks for a comment, but this run has no way to comment');
          } else if (commentsByPost.get(post.id) !== undefined || commentsByText.get(textHash) !== undefined) {
            // One attempt per post, ever: a comment that failed is not tried again.
            log.debug('a post asks for a comment, and one was already tried on it');
          } else if (counts.commented >= settings.commentMaxPerRun) {
            if (!saidRunLimit) {
              saidRunLimit = true;
              log.info(`the run's comment limit (${settings.commentMaxPerRun}) is reached: the other posts asking for a comment wait for a later run`);
            }
          } else if (madeToday >= settings.commentMaxPerDay) {
            if (!saidDayLimit) {
              saidDayLimit = true;
              log.info(`the day's comment limit (${settings.commentMaxPerDay}) is reached: the other posts asking for a comment wait for tomorrow`);
            }
          } else if (!stopped()) {
            await waitFor(randomDelayMs(settings.minDelayMs, settings.maxDelayMs));
            if (!stopped()) {
              let outcome: CommentOutcome;
              try {
                outcome = await deps.comment({ id: post.id, text: post.text, url: post.url, search: words, comment: asked });
              } catch (err) {
                if (err instanceof LinkedInStop) {
                  endsRun(err);
                  stopNow = true;
                  break;
                }
                throw err;
              }
              if (outcome.result === 'stopped') {
                stoppedBecause = INTERRUPTED;
                stopNow = true;
                break;
              }
              const made: CommentLine = {
                postId: post.id,
                textHash,
                search: words,
                text: asked,
                result: outcome.result,
                ...(outcome.detail === undefined ? {} : { detail: outcome.detail }),
                runId,
                at: now().toISOString(),
              };
              try {
                await deps.comments.append(made);
              } catch (err) {
                log.warn(`the comment's line could not be written: ${plainFailure(err)}; a later run may comment on this post again`);
              }
              commentsByPost.set(post.id, made);
              commentsByText.set(textHash, made);
              if (MADE_RESULTS.has(outcome.result)) {
                counts.commented += 1;
                madeToday += 1;
                log.info(`commented "${asked}" on a post (${counts.commented} of ${settings.commentMaxPerRun} this run, ${madeToday} of ${settings.commentMaxPerDay} today)`);
              } else {
                log.info(`could not comment on a post (${outcome.result}${outcome.detail === undefined ? '' : `: ${plainText(outcome.detail)}`})`);
              }
              // After every comment tried, whatever came of it, a longer random pause before the next post (LINKEDIN_COMMENT_GAP_MIN_MS
              // to _MAX_MS), so the comments do not come at a machine's pace; not once a limit is reached, as no comment follows then.
              // Ctrl+C ends it within a second; the check below then stops the run.
              if (counts.commented < settings.commentMaxPerRun && madeToday < settings.commentMaxPerDay) {
                await waitUnlessStopped(randomDelayMs(settings.commentGapMinMs, settings.commentGapMaxMs), stopped, waitFor);
              }
            }
          }
        }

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
    // After the emails: the numbers of the fitting posts, written to and sent when the caller turned it on (WHATSAPP_SEND_FROM_RUNS),
    // in a live run that was not stopped.
    if (deps.sendPhones !== undefined && !settings.dryRun && runPhones.size > 0) {
      if (stoppedBecause !== undefined) {
        log.info('the run stopped, so its phone numbers are not messaged; they are on the Phones page');
      } else {
        try {
          whatsapp = await deps.sendPhones([...runPhones]);
        } catch (err) {
          log.warn(`the run's WhatsApp messages could not be sent (${redactContacts(describeFailure(err))}); the numbers are on the Phones page`);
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
        `${counts.withAddress} with an address, ${counts.queued} addresses queued, ${counts.sent} emails sent, ${counts.short} too short, ${counts.unscored} not scored` +
        (whatsapp === undefined ? '' : `, ${whatsapp.written} WhatsApp messages written, ${whatsapp.sent} sent`),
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
  return { runId, counts, ...(stoppedBecause === undefined ? {} : { stoppedBecause }), login, queued, ...(whatsapp === undefined ? {} : { whatsapp }) };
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
