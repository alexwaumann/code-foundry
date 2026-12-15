import { Code, ConnectError } from "@connectrpc/connect";
import { PageService } from "@/gen/codefoundry/v1/page_pb";
import { daemon } from "./endpoint";
import type { ArtifactDocument } from "./page";
import { streamedFailure, type PageFailure } from "./pageFailure";
import { HEARTBEAT, type Heartbeat } from "./stream";

export interface ArtifactQuery extends ArtifactDocument {
  resource: string;
  argsJson: string;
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

export async function* watchArtifactResource(query: ArtifactQuery, signal: AbortSignal): AsyncGenerator<ArtifactResult | Heartbeat> {
  const client = await daemon.client(PageService);
  for await (const msg of client.watchArtifactResource({ query }, { signal })) {
    if (msg.heartbeat) yield HEARTBEAT;
    else if (msg.error) yield streamedFailure(msg);
    else yield { ok: true, data: JSON.parse(msg.dataJson) as unknown };
  }
}
