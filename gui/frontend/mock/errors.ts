import type { MessageInitShape } from "@bufbuild/protobuf";
import { ConnectError } from "@connectrpc/connect";
import type { RemovedThreadSchema } from "../src/gen/codefoundry/v1/thread_lifecycle_pb";
import type { PageErrorCode } from "../src/pagelib/operations";

/**
 * A command failure with the Connect code the daemon would use (mock/server.ts maps kind to
 * it: FailedPrecondition, InvalidArgument, NotFound).
 */
export class CommandError extends Error {
  constructor(
    readonly kind: "unavailable" | "invalid" | "notfound",
    message: string,
    /**
     * command.Failed: the command ran and failed on its own terms, not on how it was called.
     * The error carries a CommandFailed detail (a CLI prints the words and exits 1 with no
     * help pointer; a page's bridge says "failed", not "unavailable", unless detail.why says
     * closer). Only with kind unavailable or invalid, as the daemon maps it.
     */
    readonly failed = false,
    /** What the daemon's error carries besides: a removed thread's RemovedThread (thread_removed.go), and why a command's own failure was one (CommandFailed.code). */
    readonly detail?: { removed?: MessageInitShape<typeof RemovedThreadSchema>; why?: PageErrorCode },
  ) {
    super(message);
  }
}

/**
 * errAskedAgain (asks_user.go): what the user's yes answered has changed since they were asked,
 * so nothing ran. The window's call gets the question again with its fresh words, and a thread's
 * request stands again on its card with them (mock/requests.ts reask).
 */
export class AskedAgain extends Error {
  constructor() {
    super("what you were asked about has changed since; asked again");
  }
}

/** The questions put again for an AskedAgain: a request's yes that meets one waits again, where any other question fails it. */
export const askedAgain = new WeakSet<Error>();

/**
 * fmt.Errorf("<prefix>: %w", err) as a client gets it (internal/api commandError's
 * withWords): the prefix and err's own words, with err's code and details. Anything else
 * (a confirmation, a settings refusal) is err as it is.
 */
export function wrapError(prefix: string, err: unknown): Error {
  if (err instanceof ConnectError) return new ConnectError(`${prefix}: ${err.rawMessage}`, err.code, err.metadata, err.details as ConstructorParameters<typeof ConnectError>[3]);
  if (err instanceof CommandError) return new CommandError(err.kind, `${prefix}: ${err.message}`, err.failed, err.detail);
  return err instanceof Error ? err : new Error(String(err));
}
