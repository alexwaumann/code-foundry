import { Code, ConnectError } from "@connectrpc/connect";
import { PageService } from "@/gen/codefoundry/v1/page_pb";
import { daemon } from "./endpoint";
import type { ArtifactDocument } from "./page";
import type { PageFailure } from "./pageFailure";
import { HEARTBEAT, type Heartbeat } from "./stream";

export interface ArtifactQuery extends ArtifactDocument {
  resource: string;
  argsJson: string;
  /** The fields of the result that are wanted. Without any it is all of it. */
  select?: string[];
  /** The view that asks, for a read whose value works only while holdArtifact holds it. */
  viewId?: string;
}

/** The data of a failure is that of a watch: the last that was read. */
export type ArtifactResult = { ok: true; data: unknown } | ({ ok: false; revoked?: boolean; data?: unknown } & PageFailure);

export function artifactAccessLost(error: unknown): boolean {
  return error instanceof ConnectError && error.code === Code.PermissionDenied;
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

/** Tells the daemon that the page is open as this view, until the signal aborts. It yields once the daemon knows. */
export async function* holdArtifact(identity: ArtifactDocument, viewId: string, signal: AbortSignal): AsyncGenerator<"held" | Heartbeat> {
  const client = await daemon.client(PageService);
  for await (const msg of client.holdArtifact({ ...identity, viewId }, { signal })) yield msg.heartbeat ? HEARTBEAT : "held";
}
