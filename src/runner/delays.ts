export function randomDelayMs(minMs: number, maxMs: number, random: () => number = Math.random): number {
  const lo = Math.min(minMs, maxMs);
  const hi = Math.max(minMs, maxMs);
  return Math.floor(lo + random() * (hi - lo + 1));
}

export function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/**
 * Waits `ms` in slices of `sliceMs`, and no further once `shouldStop` answers true, so a long pause (the gap after a comment)
 * still lets Ctrl+C end a run within a slice. The slices are whole except the last, which is what is left.
 */
export async function waitUnlessStopped(
  ms: number,
  shouldStop: () => boolean,
  sleepFn: (ms: number) => Promise<void> = sleep,
  sliceMs = 1000,
): Promise<void> {
  let left = ms;
  while (left > 0 && !shouldStop()) {
    const slice = Math.min(sliceMs, left);
    await sleepFn(slice);
    left -= slice;
  }
}

/** A range of milliseconds a pause is drawn from. */
export interface Pace {
  minMs: number;
  maxMs: number;
}

/**
 * The pause before a smaller move: a scroll, a choice in a list, a field, closing a popup, a sort pick, a "Show more", and the
 * next page of a search. The bigger presses (Apply, Send, Save) wait for their site's own step pace instead.
 */
export const SMALL_PAUSE: Pace = { minMs: 800, maxMs: 3000 };

/** The time between two typed characters, chosen once for each field so a field is typed at one speed, as a person types. */
export const TYPING_PACE: Pace = { minMs: 35, maxMs: 95 };

/** Waits a random time inside the pace; `sleepFn` and `random` are replaceable so a check does not have to wait. */
export function pause(
  pace: Pace,
  sleepFn: (ms: number) => Promise<void> = sleep,
  random: () => number = Math.random,
): Promise<void> {
  return sleepFn(randomDelayMs(pace.minMs, pace.maxMs, random));
}

/** The time to wait between two characters of one field, from TYPING_PACE. */
export function typingDelayMs(random: () => number = Math.random): number {
  return randomDelayMs(TYPING_PACE.minMs, TYPING_PACE.maxMs, random);
}

/**
 * The pause before each button press on a site, from that site's step settings (NAUKRI_STEP_DELAY_*, INDEED_STEP_DELAY_*,
 * WELLFOUND_STEP_DELAY_*, LINKEDIN_STEP_DELAY_*). Call the function it returns before every press.
 */
export function stepPace(
  settings: { stepDelayMinMs: number; stepDelayMaxMs: number },
  sleepFn: (ms: number) => Promise<void> = sleep,
): () => Promise<void> {
  return () => pause({ minMs: settings.stepDelayMinMs, maxMs: settings.stepDelayMaxMs }, sleepFn);
}
