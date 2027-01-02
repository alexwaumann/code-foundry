import type { MessageInitShape } from "@bufbuild/protobuf";
import { Code, ConnectError } from "@connectrpc/connect";
import { PageCallFailureSchema } from "../src/gen/codefoundry/v1/plugin_pb";
import type { RemovedThreadSchema } from "../src/gen/codefoundry/v1/thread_lifecycle_pb";
import type { PageErrorCode } from "../src/pagelib/operations";

/**
 * A command failure with the Connect code the daemon would use (mock/server.ts maps kind to
 * it: FailedPrecondition, InvalidArgument, NotFound).
 */
export class CommandError extends Error {
  constructor(
    readonly kind: "refused" | "invalid" | "notfound",
    message: string,
    /**
     * command.Failed: the command ran and failed on its own terms, not on how it was called.
     * The error carries a CommandFailed detail (a CLI prints the words and exits 1 with no
     * help pointer; a page's bridge says "failed", not "unavailable", unless detail.why says
     * closer). Only with kind refused or invalid, as the daemon maps it.
     */
    readonly failed = false,
    /**
     * What the daemon's error carries besides: a removed thread's RemovedThread (thread_removed.go),
     * why a command's own failure was one (CommandFailed.code), and the code a refusal says in its
     * PageCallFailure (internal/refuse Said).
     */
    readonly detail?: { removed?: MessageInitShape<typeof RemovedThreadSchema>; why?: PageErrorCode; said?: PageErrorCode },
  ) {
    super(message);
  }
}

/** The Connect code of each kind, as the daemon's handlers give it. */
export const kindCodes = { refused: Code.FailedPrecondition, invalid: Code.InvalidArgument, notfound: Code.NotFound } as const;

/**
 * refuse.Passing (internal/refuse): a store's refusal that may pass once what it waits on is over,
 * as a thread that is starting. It stays FailedPrecondition, and says unavailable in its
 * PageCallFailure, so that a page and a watch ask again; a bare refusal reads as not-applicable.
 */
export function passing(message: string): CommandError {
  return new CommandError("refused", message, false, { said: "unavailable" });
}

/** refuse.Changed (internal/refuse): what the call was made over has moved on since it was shown; it says changed. */
export function changed(message: string): CommandError {
  return new CommandError("refused", message, false, { said: "changed" });
}

/** refuse.Gone (internal/refuse): what the call names is not there any more; it says not-found, as FailedPrecondition still. */
export function gone(message: string): CommandError {
  return new CommandError("refused", message, false, { said: "not-found" });
}

/** command.Passing (internal/command passing.go): a command's own refusal that may pass, which says unavailable in its CommandFailed. */
export function commandPassing(message: string): CommandError {
  return new CommandError("refused", message, true, { why: "unavailable" });
}

/** The PageCallFailure of a refusal that says its code (passing), as a Connect error's details. */
export function saidDetails(err: CommandError): { desc: typeof PageCallFailureSchema; value: { code: PageErrorCode } }[] {
  return err.detail?.said ? [{ desc: PageCallFailureSchema, value: { code: err.detail.said } }] : [];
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
