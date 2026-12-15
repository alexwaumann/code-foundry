/** Work done on the thread that draws the page, a slice at a time, with the page's own between. */

/** How long one slice may take before the page gets its thread back. */
export const SLICE_MS = 8;

interface Job {
  /** Does one slice, and says whether there is more. */
  step: () => boolean;
  fail: (error: unknown) => void;
}

const jobs: Job[] = [];
const turn = new MessageChannel();
let running = false;

// One slice for each turn of the event loop, whichever job it is of: two large files share
// the time instead of doubling what the page waits.
turn.port1.onmessage = () => {
  const job = jobs.shift();
  if (job) {
    try {
      if (job.step()) jobs.push(job);
    } catch (error) {
      job.fail(error);
    }
  }
  if (jobs.length > 0) turn.port2.postMessage(0);
  else running = false;
};

/** Does the first slices of `steps` now, for as long as `ms`; what it came to if that was all of it. */
export function atOnce<T>(steps: Generator<undefined, T>, ms: number): { value: T } | null {
  for (const start = performance.now(); performance.now() - start < ms; ) {
    const result = steps.next();
    if (result.done) return { value: result.value };
  }
  return null;
}

/** Runs `steps` to its end, one `next()` a turn. Null once `wanted` says the rest is not worth doing. */
export function inTurns<T>(steps: Generator<undefined, T>, wanted: () => boolean): Promise<T | null> {
  return new Promise((finish, fail) => {
    const step = () => {
      const result = wanted() ? steps.next() : ({ done: true, value: null } as const);
      if (result.done) finish(result.value);
      return !result.done;
    };
    jobs.push({ step, fail });
    if (running) return;
    running = true;
    turn.port2.postMessage(0);
  });
}
