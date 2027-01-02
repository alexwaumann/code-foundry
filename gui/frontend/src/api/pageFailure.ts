import { Code, ConnectError } from "@connectrpc/connect";
import { CommandFailedSchema } from "@/gen/codefoundry/v1/command_pb";
import { PageCallFailureSchema } from "@/gen/codefoundry/v1/plugin_pb";
import type { PageErrorCode } from "@/pagelib/operations";
import type { PageFailure } from "@/pagelib/result";
import { errorMessage, isUnreachable, StreamSilentError } from "./stream";

/**
 * What an RPC's own code means to a page, where the daemon says nothing closer. A refusal that
 * says nothing closer is one that the same call always gets: one that may pass says unavailable
 * in its PageCallFailure (internal/refuse).
 */
const codes: Partial<Record<Code, PageErrorCode>> = {
  [Code.InvalidArgument]: "invalid",
  [Code.NotFound]: "not-found",
  [Code.FailedPrecondition]: "not-applicable",
  [Code.Unavailable]: "unavailable",
  [Code.DeadlineExceeded]: "timeout",
  // As many as there may be, or a rate limit. What is too large says so itself.
  [Code.ResourceExhausted]: "unavailable",
  [Code.Canceled]: "cancelled",
};

/** A followed read's failure, thrown where the follower ends on it (reads.ts follow). */
export class FailedRead extends Error {
  constructor(readonly failure: PageFailure<never>) {
    super(failure.error);
    this.name = "FailedRead";
  }
}

function codeOf(err: unknown): PageErrorCode {
  if (err instanceof FailedRead) return err.failure.code;
  if (isUnreachable(err) || err instanceof StreamSilentError) return "unavailable";
  if (!(err instanceof ConnectError)) return "failed";
  const said = err.findDetails(PageCallFailureSchema)[0]?.code;
  if (said) return said as PageErrorCode;
  // A command that ran and refused, such as a setting that only the user changes, says why.
  const ran = err.findDetails(CommandFailedSchema)[0];
  if (ran) return (ran.code || "failed") as PageErrorCode;
  return codes[err.code] ?? "failed";
}

/** What a page is told of a call of its that failed in the daemon or on the way there. */
export function pageFailure(err: unknown): PageFailure<never> {
  return failed(codeOf(err), errorMessage(err));
}

/** A call that this window ends or refuses itself. */
export function failed(code: PageErrorCode, error: string): PageFailure<never> {
  return { ok: false, code, error };
}

export const cancelled = failed("cancelled", "this call was cancelled");
export const declined = failed("declined", "the user declined");
/** A page's question whose daemon went before the user answered. The daemon keeps questions in
 * memory only, so no yes can reach it, and nothing that it asked about ran. */
export const restartedBeforeAnswer = failed("unavailable", "Code Foundry restarted before the user answered; nothing ran");
/** To a plugin's page and a self-contained one (pageGesture.ts). A page in a frame has other rules
 * (lib/bridge.ts). */
export const noGesture = failed("gesture", "this runs only within 2 s of a click or key press in the page, or of the end of an action, read or fetch that it started, up to a minute after it, while the page is on screen: start it in the handler, or after reads that the handler started");
export const tooManyCalls = failed("too-many", "this page already has 8 reads and actions running, the most it may have");

/** A failure that a watch's stream delivered. */
export function streamedFailure(msg: { error: string; code: string }): PageFailure<never> {
  return failed((msg.code || "failed") as PageErrorCode, msg.error);
}
