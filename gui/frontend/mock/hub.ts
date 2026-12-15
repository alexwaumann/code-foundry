/** A subscription with a `limit` fell that many values behind: it gets what was queued, then this. */
export class SlowSubscriberError extends Error {}

/** Minimal fan-out pub/sub, for mock streams; a subscriber's queue is unbounded unless it sets a `limit`. */
export class Hub<T> {
  private readonly subs = new Set<(v: T) => void>();
  private readonly enders = new Set<() => void>();

  /** `tap` sees every published value first (used to tee into the EventService hub). */
  constructor(private readonly tap?: (v: T) => void) {}

  get size(): number {
    return this.subs.size;
  }

  publish(v: T): number {
    this.tap?.(v);
    for (const s of this.subs) s(v);
    return this.subs.size;
  }

  /** Ends every current subscription, as a server going away would (a daemon restart). */
  endAll(): void {
    for (const end of [...this.enders]) end();
  }

  /**
   * Yields published values until the signal aborts (or endAll). `initial` values are yielded first.
   * With a `limit`, a subscriber that has that many waiting is dropped (SlowSubscriberError).
   */
  async *subscribe(signal: AbortSignal, initial: readonly T[] = [], limit = Infinity): AsyncGenerator<T> {
    const queue: T[] = [...initial];
    let wake: (() => void) | null = null;
    const push = (v: T) => {
      if (queue.length >= limit) {
        this.subs.delete(push);
        state.dropped = true;
      } else queue.push(v);
      wake?.();
    };
    const onAbort = () => wake?.();
    // An object, so the loop re-reads what endAll and push set from outside it.
    const state = { ended: false, dropped: false };
    const end = () => {
      state.ended = true;
      wake?.();
    };
    this.subs.add(push);
    this.enders.add(end);
    signal.addEventListener("abort", onAbort);
    try {
      while (!signal.aborted && !state.ended) {
        const next = queue.shift();
        if (next !== undefined) {
          yield next;
          continue;
        }
        if (state.dropped) throw new SlowSubscriberError();
        await new Promise<void>((r) => {
          wake = r;
        });
        wake = null;
      }
    } finally {
      this.subs.delete(push);
      this.enders.delete(end);
      signal.removeEventListener("abort", onAbort);
    }
  }
}
