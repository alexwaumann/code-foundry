/**
 * The daemon's stream heartbeat (internal/api newHeartbeat, HeartbeatInterval): a stream that
 * has sent nothing for 5 s sends a heartbeat, and every message it sends starts the 5 s again.
 */
export const HEARTBEAT_MS = 5_000;

/**
 * src with beat() sent after every ms of silence. src is pulled only when the last value was
 * taken (never ahead), so a stream that ends or fails does so when the daemon's would.
 */
export async function* withHeartbeat<T>(src: AsyncGenerator<T>, beat: () => T, signal: AbortSignal, ms = HEARTBEAT_MS): AsyncGenerator<T> {
  let pending: Promise<IteratorResult<T>> | null = null;
  try {
    for (;;) {
      pending ??= src.next();
      let timer: ReturnType<typeof setTimeout> | undefined;
      const tick = new Promise<"beat">((resolve) => {
        timer = setTimeout(() => {
          resolve("beat");
        }, ms);
      });
      const r = await Promise.race([pending, tick]);
      clearTimeout(timer);
      if (r === "beat") {
        if (signal.aborted) return;
        yield beat();
        continue;
      }
      pending = null;
      if (r.done) return;
      yield r.value;
    }
  } finally {
    // Not awaited: a pull in flight ends when the signal aborts, not before.
    void src.return(undefined).catch(() => undefined);
  }
}
