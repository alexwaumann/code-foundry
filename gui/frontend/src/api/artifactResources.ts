import { Code, ConnectError } from "@connectrpc/connect";
import { PageService } from "@/gen/codefoundry/v1/page_pb";
import { daemon } from "./endpoint";
import type { ArtifactDocument } from "./page";
import { streamedFailure, type PageFailure } from "./pageFailure";
import { HEARTBEAT, type Heartbeat } from "./stream";

export interface ArtifactQuery extends ArtifactDocument {
  resource: string;
  argsJson: string;
  /** The fields of the result that are wanted. Without any it is all of it. */
  select?: string[];
  /** The view that asks: for a read whose value works only while holdArtifact holds it, and for
   * every watch, since each view has a limit of its own. */
  viewId?: string;
}

export type ArtifactResult = { ok: true; data: unknown } | ({ ok: false; revoked?: boolean } & PageFailure);

export function artifactAccessLost(error: unknown): boolean {
  return error instanceof ConnectError && error.code === Code.PermissionDenied;
}

export function artifactWatchUnavailable(error: unknown): boolean {
  return error instanceof ConnectError && [Code.FailedPrecondition, Code.InvalidArgument, Code.NotFound, Code.Unimplemented, Code.ResourceExhausted].includes(error.code);
}

export async function readArtifactResource(query: ArtifactQuery, signal: AbortSignal) {
  const client = await daemon.client(PageService);
  const response = await client.readArtifactResource({ query }, { signal, timeoutMs: 15000 });
  return { ok: true, data: JSON.parse(response.dataJson) as unknown, asked: false, exitCode: 0, message: "" };
}

/** Has the daemon read it now and keep the answer for the next read or watch of the same. */
export async function prefetchArtifactResource(query: ArtifactQuery, signal: AbortSignal): Promise<void> {
  const client = await daemon.client(PageService);
  await client.readArtifactResource({ query: { ...query, prefetch: true } }, { signal });
}

export interface ArtifactEvent {
  event: unknown;
  snapshot: boolean;
}

export async function* watchArtifactEvents(identity: ArtifactDocument, source: string, signal: AbortSignal): AsyncGenerator<ArtifactEvent | Heartbeat> {
  const client = await daemon.client(PageService);
  for await (const msg of client.watchArtifactEvents({ ...identity, source }, { signal })) {
    if (msg.heartbeat) yield HEARTBEAT;
    else yield { snapshot: msg.snapshot, event: JSON.parse(msg.eventJson) as unknown };
  }
}

/** Tells the daemon that the page is open as this view, until the signal aborts. It yields once the daemon knows. */
export async function* holdArtifact(identity: ArtifactDocument, viewId: string, signal: AbortSignal): AsyncGenerator<"held" | Heartbeat> {
  const client = await daemon.client(PageService);
  for await (const msg of client.holdArtifact({ ...identity, viewId }, { signal })) yield msg.heartbeat ? HEARTBEAT : "held";
}

export async function* watchArtifactResource(query: ArtifactQuery, signal: AbortSignal): AsyncGenerator<ArtifactResult | Heartbeat> {
  const client = await daemon.client(PageService);
  for await (const msg of client.watchArtifactResource({ query }, { signal })) {
    if (msg.heartbeat) yield HEARTBEAT;
    else if (msg.error) yield streamedFailure(msg);
    else yield { ok: true, data: JSON.parse(msg.dataJson) as unknown };
  }
}
