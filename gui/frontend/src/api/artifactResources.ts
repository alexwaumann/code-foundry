import { Code, ConnectError } from "@connectrpc/connect";
import { PageService } from "@/gen/codefoundry/v1/page_pb";
import type { PageResult } from "@/pagelib/result";
import { daemon } from "./endpoint";
import type { ArtifactDocument } from "./page";
import { prefetchPage, readPage } from "./pageRead";
import { htmlPageRef } from "./pageRef";
import { HEARTBEAT, type Heartbeat } from "./stream";

export interface ArtifactQuery extends ArtifactDocument {
  resource: string;
  argsJson: string;
  /** The fields of the result that are wanted. Without any it is all of it. */
  select?: string[];
  /** The view that asks, for a read whose value works only while holdArtifact holds it. */
  viewId?: string;
}

export function artifactAccessLost(error: unknown): boolean {
  return error instanceof ConnectError && error.code === Code.PermissionDenied;
}

/** The page in the view that reads, as a read names it. */
const queryPage = ({ path, artifactId, documentId, viewId }: ArtifactQuery) => htmlPageRef({ path, artifactId, documentId, viewId: viewId ?? "" });

export async function readArtifactResource(query: ArtifactQuery, signal: AbortSignal): Promise<PageResult<unknown>> {
  const json = await readPage(queryPage(query), query.resource, query.argsJson, query.select, { signal, timeoutMs: 15000 });
  return { ok: true, data: JSON.parse(json) as unknown };
}

/** Has the daemon read it now and keep the answer for the next read or watch of the same. */
export async function prefetchArtifactResource(query: ArtifactQuery, signal: AbortSignal): Promise<void> {
  await prefetchPage(queryPage(query), query.resource, query.argsJson, signal);
}

/** Tells the daemon that the page is open as this view, until the signal aborts. It yields once the daemon knows. */
export async function* holdArtifact(identity: ArtifactDocument, viewId: string, signal: AbortSignal): AsyncGenerator<"held" | Heartbeat> {
  const client = await daemon.client(PageService);
  const { path, artifactId, documentId } = identity;
  for await (const { update } of client.open({ page: { case: "html", value: { path, artifactId, documentId, viewId } } }, { signal })) {
    yield update.case === "heartbeat" ? HEARTBEAT : "held";
  }
}
