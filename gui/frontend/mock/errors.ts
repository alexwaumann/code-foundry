import type { MessageInitShape } from "@bufbuild/protobuf";
import { ConnectError } from "@connectrpc/connect";
import type { RemovedThreadSchema } from "../src/gen/codefoundry/v1/thread_lifecycle_pb";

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
     * help pointer; a page's bridge says "failed", not "unavailable"). Only with kind
     * unavailable or invalid, as the daemon maps it.
     */
    readonly failed = false,
    /** What the daemon's error carries besides: a removed thread's RemovedThread (thread_removed.go). */
    readonly detail?: { removed?: MessageInitShape<typeof RemovedThreadSchema> },
  ) {
    super(message);
  }
}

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
