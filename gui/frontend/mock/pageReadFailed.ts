import { Code, ConnectError } from "@connectrpc/connect";
import { PageReadFailureSchema } from "../src/gen/codefoundry/v1/plugin_pb";
import type { PageErrorCode } from "../src/pagelib/operations";
import { CommandError } from "./errors";

/** A failed read as the daemon answers it (internal/api pageReadError): the sentence for the
 * page, and the code as a detail. Refused arguments are InvalidArgument and end a watch. */
export const pageReadFailed = (text: string, code: PageErrorCode = "failed") =>
  new ConnectError(text, Code.FailedPrecondition, undefined, [{ desc: PageReadFailureSchema, value: { code } }]);
export const pageReadRefused = (text: string) =>
  new ConnectError(text, Code.InvalidArgument, undefined, [{ desc: PageReadFailureSchema, value: { code: "invalid" } }]);

// internal/pageop failure().
const codes = new Map<Code, PageErrorCode>([
  [Code.InvalidArgument, "invalid"], [Code.NotFound, "not-found"], [Code.PermissionDenied, "not-found"],
  [Code.Unavailable, "unavailable"], [Code.ResourceExhausted, "unavailable"], [Code.DeadlineExceeded, "unavailable"],
]);

/** What went wrong in the app's own services, as a page hears it. */
export function pageReadError(err: unknown): unknown {
  if (err instanceof CommandError) {
    return pageReadFailed(err.message, ({ notfound: "not-found", invalid: "invalid", unavailable: "failed" } as const)[err.kind]);
  }
  if (!(err instanceof ConnectError) || err.findDetails(PageReadFailureSchema).length) return err;
  // plugin.PageErrorText: without the kind of error in front.
  return pageReadFailed(err.rawMessage.replace(/^(?:(?:invalid arguments?|failed precondition|not found|unavailable): )+/, ""), codes.get(err.code));
}

/** A failed action or navigation (internal/api pageCallError): the sentence for the page. */
export function pageCallError(err: unknown): unknown {
  const failed = pageReadError(err);
  if (!(failed instanceof ConnectError)) return failed;
  const invalid = failed.findDetails(PageReadFailureSchema)[0]?.code === "invalid";
  return new ConnectError(failed.rawMessage, invalid ? Code.InvalidArgument : Code.FailedPrecondition);
}
