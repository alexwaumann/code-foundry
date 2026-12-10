import type { MessageInitShape } from "@bufbuild/protobuf";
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
