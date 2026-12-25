import { Code, ConnectError } from "@connectrpc/connect";

/** True for a Connect NotFound (e.g. closing a terminal the daemon already removed). */
export function isNotFound(err: unknown): boolean {
  return err instanceof ConnectError && err.code === Code.NotFound;
}

/** True for a Connect FailedPrecondition: the daemon's word that the moment for this has passed. */
export function isFailedPrecondition(err: unknown): boolean {
  return err instanceof ConnectError && err.code === Code.FailedPrecondition;
}

/**
 * True for the daemon dropping an Attach stream that fell behind (terminal.ErrSlowSubscriber), the
 * only ResourceExhausted that RPC returns. The next stream's snapshot has all of it, so nothing failed.
 */
export function isSlowSubscriber(err: unknown): boolean {
  return err instanceof ConnectError && err.code === Code.ResourceExhausted;
}

/**
 * True for the daemon refusing a terminal Write because the program has not read the input
 * already queued (terminal.ErrInputBacklog), the only ResourceExhausted that RPC returns. The
 * daemon queued none of that Write, so it may be sent again.
 */
export function isInputBacklog(err: unknown): boolean {
  return err instanceof ConnectError && err.code === Code.ResourceExhausted;
}
