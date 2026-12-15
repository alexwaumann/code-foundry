import { Code, ConnectError } from "@connectrpc/connect";
import { PageReadFailureSchema } from "../src/gen/codefoundry/v1/plugin_pb";
import type { PageErrorCode } from "../src/pagelib/operations";

// What a failed read says to the page: the daemon's error detail (internal/api pageReadError).
const codes = new Map<Code, PageErrorCode>([
  [Code.InvalidArgument, "invalid"], [Code.NotFound, "not-found"], [Code.Unavailable, "unavailable"], [Code.ResourceExhausted, "unavailable"],
]);

export const pageReadFailed = (message: string, code: Code, page: PageErrorCode = codes.get(code) ?? "failed") =>
  new ConnectError(message, code, undefined, [{ desc: PageReadFailureSchema, value: { code: page } }]);
