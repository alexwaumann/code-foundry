import { isFailedPrecondition, isInputBacklog, isNotFound } from "@/api/errors";
import { errorMessage, isAbort, isUnreachable } from "@/api/stream";
import type { Notice } from "@/lib/notify";

const TITLE = "Terminal input was not delivered";

/**
 * The toast for input that could not be written to terminal id, or null when something else
 * already says so: the terminal was closed or has exited (its tab says it ended), the daemon is
 * unreachable (the app's disconnected state), or the write was cancelled. One per terminal: a
 * repeat replaces it.
 */
export function writeFailureNotice(terminalId: string, err: unknown): Notice | null {
  if (isNotFound(err) || isFailedPrecondition(err) || isUnreachable(err) || isAbort(err)) return null;
  const description = isInputBacklog(err)
    ? "The program in this terminal is not reading its input, so the rest of what you pasted or typed was dropped."
    : errorMessage(err);
  return { id: `terminal-write:${terminalId}`, level: "error", title: TITLE, description };
}
