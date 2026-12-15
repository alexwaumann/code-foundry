import { Code, ConnectError } from "@connectrpc/connect";
import { PageReadFailureSchema } from "@/gen/codefoundry/v1/plugin_pb";
import type { PageErrorCode } from "@/pagelib/operations";
import { errorMessage, isUnreachable, StreamSilentError } from "./stream";

export interface PageFailure { error: string; code?: PageErrorCode }

/** What a page is told when a read or a watch fails: the daemon's code beside the text, and
 * "unavailable" for a daemon that did not answer. */
export function pageFailure(err: unknown): PageFailure {
  const error = errorMessage(err);
  const code = err instanceof ConnectError ? err.findDetails(PageReadFailureSchema)[0]?.code : undefined;
  if (code) return { error, code: code as PageErrorCode };
  const silent = isUnreachable(err) || err instanceof StreamSilentError ||
    (err instanceof ConnectError && [Code.Unavailable, Code.DeadlineExceeded].includes(err.code));
  return silent ? { error, code: "unavailable" } : { error };
}

/** A failure that a watch's stream delivered. */
export function streamedFailure(msg: { error: string; code: string }): { ok: false } & PageFailure {
  return { ok: false, error: msg.error, ...(msg.code && { code: msg.code as PageErrorCode }) };
}
