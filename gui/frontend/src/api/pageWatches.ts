import { timestampFromMs } from "@bufbuild/protobuf/wkt";
import { DataService, type PageWatchValue as WireValue } from "@/gen/codefoundry/v1/data_pb";
import { daemon } from "./endpoint";
import { htmlPageRef, pluginPageRef } from "./pageRef";
import type { ArtifactDocument } from "./page";
import type { PageResult } from "@/pagelib/result";
import { streamedFailure } from "./pageFailure";
import { HEARTBEAT, type Heartbeat } from "./stream";

export interface PageWatch {
  id: number;
  resource: string;
  argsJson: string;
  /** The fields of the result that are wanted. Without any it is all of it. */
  select?: string[];
}

export interface PageWatchValue {
  id: number;
  /** With a failure the data is the last that was read, if that still stands. */
  result: PageResult<unknown>;
  /** The watch did not start, and has no other value. */
  refused: boolean;
  /** There is no value to have, so the page drops the one it still has. A failure with neither this nor data leaves it that one. */
  cleared?: true;
}

/**
 * The watches of one page that have another value, all of one revision together, and those whose
 * value for that revision is still to come (`later`): their read was slow, and the others did not
 * wait for it.
 */
export interface PageWatchMessage { values: PageWatchValue[]; later: number[] }

/**
 * One message of the daemon. The first one has no values: from then on changePageWatches knows the
 * session. The values of the watches that the stream was opened with come after it. `number` follows the values of each message, to be known once they were taken
 * (settlePageWatches).
 */
export type PageWatchUpdate = PageWatchMessage | { number: number } | Heartbeat;

function* toUpdates({ values, later, heartbeat, number }: { values: WireValue[]; later: bigint[]; heartbeat?: unknown; number: bigint }): Generator<PageWatchUpdate> {
  if (heartbeat) {
    yield HEARTBEAT;
    return;
  }
  if (values.length || later.length || !number) yield { later: later.map(Number), values: values.map((v) => {
    const data = v.dataJson ? { data: JSON.parse(v.dataJson) as unknown } : undefined;
    return { id: Number(v.id), refused: v.refused, result: v.error ? { ...streamedFailure(v), ...data } : { ok: true, data: data?.data }, ...(v.cleared && { cleared: true as const }) };
  }) };
  if (number) yield { number: Number(number) };
}

const wireWatches = (watches: PageWatch[]) => watches.map((w) => ({ ...w, id: BigInt(w.id) }));

/** The watches of a plugin's page as it is mounted, beginning with `start`. */
export async function* watchFrontendResources(page: { instance: string; binding: string; version: number; tabId?: string }, session: string, start: PageWatch[], signal: AbortSignal): AsyncGenerator<PageWatchUpdate> {
  const client = await daemon.client(DataService);
  for await (const msg of client.watch({ page: pluginPageRef(page), session, start: wireWatches(start) }, { signal })) yield* toUpdates(msg);
}

/** The watches of one view of an HTML page, beginning with `start`. */
export async function* watchArtifactResources(page: ArtifactDocument, session: string, start: PageWatch[], signal: AbortSignal): AsyncGenerator<PageWatchUpdate> {
  const client = await daemon.client(DataService);
  for await (const msg of client.watch({ page: htmlPageRef(page), session, start: wireWatches(start) }, { signal })) yield* toUpdates(msg);
}

/** Ends watches and starts others, on the open stream of either kind of page. */
export async function changePageWatches(session: string, start: PageWatch[], end: number[], signal: AbortSignal): Promise<void> {
  const client = await daemon.client(DataService);
  await client.change({ session, start: wireWatches(start), end: end.map(BigInt) }, { signal });
}

/**
 * Waits until what has changed since `began` (Date.now() when the action began) is in the watches
 * of the open stream, and returns the number of the message that has the last of it. That message
 * comes on another connection, before or after this answer. Without `began` it is all that has
 * changed by now. `action` is the page's action or navigation (pageapi): only its watches of the
 * reads that it declares it changes are waited for. Without one, all of them.
 */
export async function settlePageWatches(session: string, signal: AbortSignal, began?: number, action?: string): Promise<number> {
  const client = await daemon.client(DataService);
  return Number((await client.settle({ session, ...(began !== undefined && { began: timestampFromMs(began) }), ...(action && { action }) }, { signal })).number);
}
