import { Code, ConnectError } from "@connectrpc/connect";
import { CommandFailedSchema } from "@/gen/codefoundry/v1/command_pb";
import { PageCallFailureSchema } from "@/gen/codefoundry/v1/plugin_pb";
import type { PageErrorCode } from "@/pagelib/operations";
import type { PageFailure } from "@/pagelib/result";
import { errorMessage, isUnreachable, StreamSilentError } from "./stream";

/** What an RPC's own code means to a page, where the daemon says nothing closer. */
const codes: Partial<Record<Code, PageErrorCode>> = {
  [Code.InvalidArgument]: "invalid",
  [Code.NotFound]: "not-found",
  [Code.FailedPrecondition]: "unavailable",
  [Code.Unavailable]: "unavailable",
  [Code.DeadlineExceeded]: "timeout",
  [Code.ResourceExhausted]: "too-large",
  [Code.Canceled]: "cancelled",
};

function codeOf(err: unknown): PageErrorCode {
  if (isUnreachable(err) || err instanceof StreamSilentError) return "unavailable";
  if (!(err instanceof ConnectError)) return "failed";
  const said = err.findDetails(PageCallFailureSchema)[0]?.code;
  if (said) return said as PageErrorCode;
  // A command that ran and refused, such as a setting that only the user changes.
  if (err.code === Code.FailedPrecondition && err.findDetails(CommandFailedSchema).length > 0) return "failed";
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
/** To a plugin's page and a self-contained one, whose window takes one action for each input
 * (pageview_darwin.m). A page in a frame has other rules (lib/bridge.ts). */
export const noGesture = failed("gesture", "this runs only within 2 s of a click or key press in the page, while it is on screen, and each click or key press runs one action: start it in the handler, before slow awaits, and give another action a click of its own");
/** To a page of a plugin with a backend, which has no operations of its own. The same words as pageClient.js. */
export const inBackend = (command: unknown, readOnly: boolean) => failed("invalid", readOnly
  ? `a page of a plugin with a backend cannot read the app itself: read or watch ${JSON.stringify(command)} in Go (pluginsdk.Watch) and send the page what it shows as its model (Host.UpdatePage)`
  : `a page of a plugin with a backend cannot run the app's actions itself: run ${JSON.stringify(command)} in Go (Host.Invoke), in the page action or request that the page calls`);
export const tooManyCalls = failed("too-many", "this page already has 8 reads and actions running, the most it may have");

/** A failure that a watch's stream delivered. */
export function streamedFailure(msg: { error: string; code: string }): PageFailure<never> {
  return failed((msg.code || "failed") as PageErrorCode, msg.error);
}
