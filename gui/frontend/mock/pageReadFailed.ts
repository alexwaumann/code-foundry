import { Code, ConnectError } from "@connectrpc/connect";
import { PageCallFailureSchema, PageCallNotRunSchema } from "../src/gen/codefoundry/v1/plugin_pb";
import type { PageErrorCode } from "../src/pagelib/operations";
import { CommandError } from "./errors";
import { RENAMED } from "./gen";

/** A failed call of a page as the daemon answers it (internal/api pageCallError): the sentence for the
 * page, and the code as a detail. Refused arguments are InvalidArgument and end a watch. */
export const pageReadFailed = (text: string, code: PageErrorCode = "failed") =>
  new ConnectError(text, Code.FailedPrecondition, undefined, [{ desc: PageCallFailureSchema, value: { code } }]);
/** A page's call refused before any of it ran, as its page is not the one mounted (plugin.ErrNotRun): the window may send it again. */
export const pageNotRun = (text: string) =>
  new ConnectError(text, Code.FailedPrecondition, undefined, [{ desc: PageCallFailureSchema, value: { code: "unavailable" } }, { desc: PageCallNotRunSchema, value: {} }]);
export const pageReadRefused = (text: string) =>
  new ConnectError(text, Code.InvalidArgument, undefined, [{ desc: PageCallFailureSchema, value: { code: "invalid" } }]);
/** plugin.NowCalled: what a refusal of name adds when name is one from before 1.0.0, so that an old read answers as an old command does. */
export const nowCalled = (name: string) => (RENAMED[name] ? `; ${RENAMED[name]}` : "");
/** What is over a size limit (internal/api tooLarge). */
export const tooLarge = (text: string) =>
  new ConnectError(text, Code.ResourceExhausted, undefined, [{ desc: PageCallFailureSchema, value: { code: "too-large" } }]);

// internal/pageop failure(): a refusal that says nothing closer is not-applicable (internal/refuse).
const codes = new Map<Code, PageErrorCode>([
  [Code.FailedPrecondition, "not-applicable"], [Code.InvalidArgument, "invalid"], [Code.NotFound, "not-found"], [Code.PermissionDenied, "not-found"],
  [Code.Unavailable, "unavailable"], [Code.ResourceExhausted, "unavailable"], [Code.DeadlineExceeded, "unavailable"],
]);

/** What went wrong in the app's own services, as a page hears it. */
export function pageReadError(err: unknown): unknown {
  if (err instanceof CommandError) {
    // The code the command gave its failure, else its kind (plugin.CommandErrorCode).
    return pageReadFailed(err.message, err.detail?.why ?? err.detail?.said ?? ({ notfound: "not-found", invalid: "invalid", refused: "not-applicable" } as const)[err.kind]);
  }
  if (!(err instanceof ConnectError) || err.findDetails(PageCallFailureSchema).length) return err;
  // plugin.PageErrorText: without the kind of error in front.
  return pageReadFailed(err.rawMessage.replace(/^(?:(?:invalid arguments?|failed precondition|not found|unavailable): )+/, ""), codes.get(err.code));
}

/** A failed action or navigation (internal/api pageCallError): a read's failure, as refused arguments where they are why. */
export function pageCallError(err: unknown): unknown {
  const failed = pageReadError(err);
  if (!(failed instanceof ConnectError)) return failed;
  return failed.findDetails(PageCallFailureSchema)[0]?.code === "invalid" ? pageReadRefused(failed.rawMessage) : failed;
}
