import { Code, ConnectError } from "@connectrpc/connect";
import { isWindowKey, onWindowKeyChange } from "./windowKey";

/** Lifecycle of a long-lived server stream, for the daemon status row and tests. */
export type StreamStatus = "connecting" | "open" | "retrying" | "stopped";

export interface Backoff {
  initialMs: number;
  maxMs: number;
  factor: number;
}

export const defaultBackoff: Backoff = { initialMs: 250, maxMs: 10_000, factor: 2 };

/**
 * How often the daemon sends a StreamHeartbeat on a quiet long-lived stream
 * (ThreadService.WatchThread, TerminalService.Attach, EventService.Watch and the others
 * runStream watches). Mirrors api.HeartbeatInterval (internal/api/heartbeat.go): keep
 * them equal.
 */
export const HEARTBEAT_MS = 5_000;

/** A stream that has sent heartbeats and then nothing for this long is treated as dead. */
export const LIVENESS_MS = 3 * HEARTBEAT_MS;

/**
 * What a stream's `open` yields for a StreamHeartbeat. runStream consumes it (it arms
 * and feeds the liveness watchdog); it never reaches `onEvent`.
 */
export const HEARTBEAT: unique symbol = Symbol("heartbeat");
export type Heartbeat = typeof HEARTBEAT;

/** The liveness watchdog's reason for aborting an attempt. */
export class StreamSilentError extends Error {
  constructor(ms: number) {
    super(`no data for ${String(Math.round(ms / 1000))} s`);
    this.name = "StreamSilentError";
  }
}

/** Delay before retry number `attempt` (0-based), without jitter. */
export function backoffDelay(attempt: number, b: Backoff = defaultBackoff): number {
  return Math.min(b.maxMs, b.initialMs * b.factor ** Math.max(0, attempt));
}

export function isAbort(err: unknown): boolean {
  if (err instanceof ConnectError) return err.code === Code.Canceled;
  return err instanceof DOMException && err.name === "AbortError";
}

/** What the GUI says when a call never reached the daemon (it is down, restarting or updating). */
export const DAEMON_UNREACHABLE = "Code Foundry's daemon is not reachable";

/**
 * Whether a call failed in transport, never reaching the daemon: fetch rejects with a
 * TypeError (WebKit's bare "Load failed", "Failed to fetch") that connect-web wraps as
 * Unknown, or something between answered a bare HTTP error that maps to Unavailable. The
 * daemon's own Unavailable errors carry a message and are not this.
 */
export function isUnreachable(err: unknown): boolean {
  if (err instanceof TypeError) return true;
  if (!(err instanceof ConnectError)) return false;
  if (err.code === Code.Unknown && err.cause instanceof TypeError) return true;
  return err.code === Code.Unavailable && (err.rawMessage === "" || /^HTTP \d+$/.test(err.rawMessage));
}

/** A store's sentinel repeats the error code in words; the CLI drops it too (cmd/code-foundry invokeFailed). */
const SENTINEL_PREFIX = /^(?:failed precondition|invalid argument|not found): /;

/**
 * The sentinel before GitHub's own words (internal/store/gh ErrPermissionDenied, ErrNotFound;
 * internal/store/clone ErrNotFound): the user reads GitHub's sentence. The code keeps what it
 * says, and the CLI keeps the words, which tell an agent who refused.
 */
const GITHUB_PREFIX = /^(?:permission denied|(?:repository )?not found) on github: (?=\S)/;

/** Whether an error from the host says the daemon was stopped on purpose (internal/client ErrDaemonStopped). */
export function daemonStopped(error: string | null | undefined): boolean {
  return !!error?.includes("the daemon was stopped");
}

/**
 * The hint for a terminal that a refusal may end with: a bracket that names a `code-foundry …`
 * command to run (no space "sp-4" (`code-foundry layout get` lists them)).
 */
const CLI_HINT = /\s*\([^()]*\bcode-foundry [^()]*\)\s*$/;

/**
 * A command's refusal as the user's window says it: errorMessage without the parts that are the
 * CLI's. The registry puts the command's name before what it refuses (Registry.prepare), and a
 * refusal may end with a CLI_HINT. Only "<name>: " exactly at the start and a bracket at the very
 * end go, so that a plugin's and GitHub's words stay as they are, and what is left starts with a
 * capital. The daemon, the CLI and a page's or an agent's own call keep the whole text.
 */
export function commandRefusal(name: string, err: unknown): string {
  const said = errorMessage(err);
  if (err instanceof ConnectError && GITHUB_PREFIX.test(err.rawMessage.replace(SENTINEL_PREFIX, ""))) return said;
  const bare = (said.startsWith(`${name}: `) ? said.slice(name.length + 2) : said).replace(CLI_HINT, "");
  if (bare === said || bare === "") return said;
  return bare.charAt(0).toUpperCase() + bare.slice(1);
}

export function errorMessage(err: unknown): string {
  if (isUnreachable(err)) return `${DAEMON_UNREACHABLE}.`;
  if (err instanceof ConnectError) {
    const message = err.rawMessage.replace(SENTINEL_PREFIX, "");
    const github = message.replace(GITHUB_PREFIX, "");
    if (github !== message) return github.charAt(0).toUpperCase() + github.slice(1);
    return message || Code[err.code];
  }
  return err instanceof Error ? err.message : String(err);
}

/** A failed send's message under the composer, which keeps the draft: says so when the daemon was not reachable. */
export function sendErrorMessage(err: unknown): string {
  return isUnreachable(err) ? `${DAEMON_UNREACHABLE}; your message is kept. Retry when it is back.` : errorMessage(err);
}

/** Errors after which retrying will not help (the stream is closed for good). */
export function isPermanent(err: unknown): boolean {
  return err instanceof ConnectError && (err.code === Code.NotFound || err.code === Code.InvalidArgument);
}

/** Whether the page is visible now (true outside a browser). */
export function isPageVisible(): boolean {
  return typeof document === "undefined" || document.visibilityState !== "hidden";
}

/**
 * Whether the page's window is key now, so keystrokes go to it (true outside a
 * browser): an in-app dialog keeps it, another app (or its window) takes it, and a page
 * that has the keyboard in its own web view does not (windowKey.ts).
 */
export function isPageFocused(): boolean {
  return isWindowKey();
}

/**
 * Whether the user is looking at the page now: it is visible and its window is key. A
 * covered or minimized WKWebView reports hidden even while its app is active, and
 * another app being active takes the focus while the window may still show. The
 * daemon's presence uses the same rule over every GUI client.
 */
export function isPageAttended(): boolean {
  return typeof document === "undefined" || (document.visibilityState === "visible" && isWindowKey());
}

/** How long onPageStateChange waits for the page's visibility and focus to settle. */
export const PAGE_STATE_SETTLE_MS = 100;

/**
 * Calls `cb` once the page's visibility or focus changed and then held still for
 * `settleMs` (visibilitychange on the document, the window's key state: windowKey.ts),
 * so a quick flip (a blur and focus in a row as a native menu or sheet opens and closes,
 * or the keyboard going from the shell to a page, which blurs the shell's document while
 * the window stays key) becomes one call or none worth acting on. `cb` reads the state
 * itself. Returns the unsubscribe function.
 */
export function onPageStateChange(cb: () => void, settleMs = PAGE_STATE_SETTLE_MS): () => void {
  if (typeof window === "undefined" || typeof document === "undefined") return () => undefined;
  let timer: ReturnType<typeof setTimeout> | null = null;
  const onChange = () => {
    if (timer !== null) clearTimeout(timer);
    timer = setTimeout(() => {
      timer = null;
      cb();
    }, settleMs);
  };
  document.addEventListener("visibilitychange", onChange);
  const unwatchKey = onWindowKeyChange(onChange);
  return () => {
    if (timer !== null) clearTimeout(timer);
    document.removeEventListener("visibilitychange", onChange);
    unwatchKey();
  };
}

/**
 * Calls `cb` with the page's visibility each time it changes (the Wails window was
 * hidden, minimized or fully covered, or came back). Returns the unsubscribe function.
 */
export function onVisibilityChange(cb: (visible: boolean) => void): () => void {
  if (typeof document === "undefined") return () => undefined;
  let visible = isPageVisible();
  const onChange = () => {
    const now = isPageVisible();
    if (now === visible) return;
    visible = now;
    cb(now);
  };
  document.addEventListener("visibilitychange", onChange);
  return () => {
    document.removeEventListener("visibilitychange", onChange);
  };
}

/**
 * Calls `cb` each time the page becomes visible after having been hidden. Returns the
 * unsubscribe function.
 */
export function onBecameVisible(cb: () => void): () => void {
  return onVisibilityChange((visible) => {
    if (visible) cb();
  });
}

export interface StreamHandlers<T> {
  /** Opens one stream attempt. Must honour the signal. Yields HEARTBEAT for heartbeats. */
  open: (signal: AbortSignal) => AsyncIterable<T | Heartbeat>;
  onEvent: (event: T) => void;
  /**
   * Called on every (re)connect, concurrently with the stream. Events that arrive
   * while it runs are buffered and delivered after it resolves, so a List-then-Watch
   * resync never applies a stale list over newer events.
   */
  onConnect?: (signal: AbortSignal) => Promise<void>;
  onStatus?: (status: StreamStatus, error?: string) => void;
  /** Return false to stop instead of reconnecting after the stream ends cleanly. */
  shouldReconnectOnEnd?: () => boolean;
  /** Called when the attempt fails; e.g. invalidate the cached endpoint. */
  onError?: (err: unknown) => void;
  /** Called for each message of a live attempt, heartbeats included. */
  onMessage?: () => void;
  backoff?: Backoff;
  sleep?: (ms: number, signal: AbortSignal) => Promise<void>;
  /**
   * Liveness watchdog: once an attempt has delivered a heartbeat, it is aborted and
   * reconnected (with backoff) after this long without any message. Default LIVENESS_MS;
   * 0 turns it off. An attempt that never sends a heartbeat (a fake, the mock daemon)
   * is never watched.
   */
  livenessMs?: number;
}

function abortableSleep(ms: number, signal: AbortSignal): Promise<void> {
  return new Promise((resolve) => {
    if (signal.aborted) {
      resolve();
      return;
    }
    const t = setTimeout(done, ms);
    function done() {
      clearTimeout(t);
      signal.removeEventListener("abort", done);
      resolve();
    }
    signal.addEventListener("abort", done);
  });
}

/** The wake-ups of runners now sleeping out a backoff (none while their attempt runs). */
const napping = new Set<() => void>();

/**
 * Cuts short the backoff sleep of every stream runner waiting to retry, so each starts its
 * next attempt at once. The health store calls it when the daemon answers again after it
 * did not: the streams would otherwise each sleep out their own backoff (up to
 * defaultBackoff.maxMs plus jitter) against a daemon that is already back. A runner whose
 * attempt is running (open, or connecting) is left alone. The wake does not reset the
 * backoff: an attempt that still fails waits longer next time, as before.
 */
export function wakeAllStreams(): void {
  for (const wake of [...napping]) wake();
}

/**
 * Keeps a server stream open: reconnects with exponential backoff (plus jitter) after
 * errors, a clean end or a silent stream (livenessMs), until the returned stop function
 * is called. Each attempt gets its own AbortController, chained to the outer one.
 */
export function runStream<T>(h: StreamHandlers<T>): () => void {
  const outer = new AbortController();
  const backoff = h.backoff ?? defaultBackoff;
  const sleep = h.sleep ?? abortableSleep;
  const liveness = h.livenessMs ?? LIVENESS_MS;
  const stopped = () => outer.signal.aborted;
  // Once stopped, a runner reports nothing: a replacement runner may own the status now.
  const status = (s: StreamStatus, err?: string) => {
    if (!stopped()) h.onStatus?.(s, err);
  };

  void (async () => {
    let attempt = 0;
    while (!outer.signal.aborted) {
      const ctl = new AbortController();
      const onAbort = () => {
        ctl.abort();
      };
      outer.signal.addEventListener("abort", onAbort);
      status(attempt === 0 ? "connecting" : "retrying");
      let failure: unknown = null;
      let watchdog: ReturnType<typeof setTimeout> | undefined;
      let armed = false;
      const feed = () => {
        if (!armed) return;
        clearTimeout(watchdog);
        watchdog = setTimeout(() => {
          ctl.abort(new StreamSilentError(liveness));
        }, liveness);
      };
      try {
        let buffering = h.onConnect !== undefined;
        const buffer: T[] = [];
        // The attempt counts as working once the stream brought a message and any resync
        // passed: either alone can pass while the other keeps failing.
        let heard = false;
        let resynced = h.onConnect === undefined;
        const proven = () => {
          if (heard && resynced) attempt = 0;
        };
        const connected = h.onConnect?.(ctl.signal).then(() => {
          buffering = false;
          for (const ev of buffer.splice(0)) h.onEvent(ev);
          status("open");
          resynced = true;
          proven();
        });
        // A failed resync fails the whole attempt.
        connected?.catch((err: unknown) => {
          ctl.abort(err);
        });
        // Without onConnect the attempt is open once its first message arrives: a request
        // that hangs (a stopped daemon) keeps reporting connecting or retrying.
        let first = !connected;
        for await (const ev of h.open(ctl.signal)) {
          // A stopped attempt's late events must not reach the client.
          if (ctl.signal.aborted) break;
          heard = true;
          proven();
          h.onMessage?.();
          if (first) {
            first = false;
            status("open");
          }
          if (ev === HEARTBEAT) {
            armed ||= liveness > 0;
            feed();
            continue;
          }
          feed();
          if (buffering) buffer.push(ev);
          else h.onEvent(ev);
        }
        // An abort can end the iteration cleanly (the break above): treat it as one.
        if (ctl.signal.aborted) throw ctl.signal.reason;
        await connected;
      } catch (err) {
        failure = ctl.signal.reason instanceof Error && !isAbort(ctl.signal.reason) ? ctl.signal.reason : err;
      } finally {
        // The attempt is over however it ended: a consumer that threw left the stream open,
        // and nothing else closes it (connect-web's iterator has no return).
        ctl.abort();
        clearTimeout(watchdog);
        outer.signal.removeEventListener("abort", onAbort);
      }
      if (stopped()) break;
      if (failure !== null) {
        h.onError?.(failure);
        if (isPermanent(failure)) {
          status("stopped", errorMessage(failure));
          return;
        }
        status("retrying", errorMessage(failure));
      } else if (h.shouldReconnectOnEnd && !h.shouldReconnectOnEnd()) {
        status("stopped");
        return;
      }
      const delay = backoffDelay(attempt, backoff) * (0.8 + Math.random() * 0.4);
      attempt++;
      const nap = new AbortController();
      const cut = () => {
        nap.abort();
      };
      outer.signal.addEventListener("abort", cut);
      napping.add(cut);
      await sleep(delay, nap.signal);
      napping.delete(cut);
      outer.signal.removeEventListener("abort", cut);
    }
  })();

  return () => {
    outer.abort();
  };
}
