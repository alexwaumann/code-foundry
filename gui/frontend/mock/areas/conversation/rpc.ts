/**
 * What the conversation's RPCs share: an error as the daemon's Connect error (the mapping
 * mock/server.ts rpcError makes, which an area cannot import without a cycle), and a
 * command's JSON result as protojson.
 */
import { create, toJsonString, type DescMessage, type MessageInitShape } from "@bufbuild/protobuf";
import { Code, ConnectError } from "@connectrpc/connect";
import { RemovedThreadSchema } from "../../../src/gen/codefoundry/v1/thread_lifecycle_pb";
import { CommandError } from "../../errors";
import type { InvokeOut } from "../../gitops";
import { removedWaitResult } from "../lifecycleWords";

/** A CommandError as the Connect error the daemon answers with; any other error as it is. */
export function connectError(err: unknown): ConnectError {
  if (err instanceof ConnectError) return err;
  if (err instanceof CommandError) {
    const code = { unavailable: Code.FailedPrecondition, invalid: Code.InvalidArgument, notfound: Code.NotFound }[err.kind];
    // A removed thread's NotFound carries its RemovedThread (internal/api threadError).
    if (err.detail?.removed) return new ConnectError(err.message, code, undefined, [{ desc: RemovedThreadSchema, value: err.detail.removed }]);
    return new ConnectError(err.message, code);
  }
  return ConnectError.from(err);
}

/** fn's answer, its errors as the daemon's Connect errors. */
export function rpc<T>(fn: () => T): T {
  try {
    return fn();
  } catch (err) {
    throw connectError(err);
  }
}

/** fn's answer, awaited, its errors as the daemon's Connect errors. */
export async function rpcAsync<T>(fn: () => Promise<T>): Promise<T> {
  try {
    return await fn();
  } catch (err) {
    throw connectError(err);
  }
}

/**
 * fn's answer, or, when it finds the thread removed (a NotFound with its RemovedThread),
 * removedWaitResult: thread.send's, thread.read's and thread.items' exit 1 (removedFrom).
 */
export async function orRemoved(fn: () => Promise<InvokeOut>): Promise<InvokeOut> {
  try {
    return await fn();
  } catch (err) {
    if (err instanceof CommandError && err.detail?.removed) return removedWaitResult(create(RemovedThreadSchema, err.detail.removed), "");
    throw err;
  }
}

/** What a command's Result may add: its warnings, and the exit status it reports (Result.ExitCode). */
export type ResultExtra = Partial<InvokeOut> & { exitCode?: number };

/** A command's Result: its message and its JSON as protojson of schema. */
export function result<S extends DescMessage>(message: string, schema: S, init: MessageInitShape<S>, extra: ResultExtra = {}): Promise<InvokeOut> {
  return Promise.resolve({ message, resultJson: toJsonString(schema, create(schema, init)), ...extra });
}

/** A command's Result whose JSON is a plain value (a Go struct, encoding/json). */
export function plainResult(message: string, json: unknown, extra: ResultExtra = {}): Promise<InvokeOut> {
  return Promise.resolve({ message, resultJson: JSON.stringify(json), ...extra });
}
