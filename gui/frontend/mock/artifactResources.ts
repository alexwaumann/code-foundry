/** The reads and watches of a trusted HTML page (internal/api page_resources.go). */
import { Code, ConnectError } from "@connectrpc/connect";
import { isArtifactRead } from "../src/api/artifactReads";
import { EventSource } from "../src/gen/codefoundry/v1/events_pb";
import type { ArtifactResourceQuery, HoldArtifactRequest, WatchArtifactResourcesRequest } from "../src/gen/codefoundry/v1/page_pb";
import { pageReadRefused } from "./pageReadFailed";
import { pageResource, watchPageResource, type PageCaller } from "./pageResources";
import { watchPage } from "./pageWatches";
import type { World } from "./world";

type ArtifactDocument = Pick<ArtifactResourceQuery, "path" | "artifactId" | "documentId">;

export function authorized<T extends ArtifactDocument>(
  world: World, q: T | undefined,
): q is T {
  if (!q) return false;
  const framed = !q.documentId && !q.artifactId;
  try {
    const page = world.pages.getPage(q.path).page;
    // A page in a frame is named by its path alone (internal/store/page ArtifactDocument).
    if (framed) return page.trusted === true && page.path === q.path;
    return !!page.artifactSdk && page.path === q.path && page.artifactId === q.artifactId && page.documentId === q.documentId;
  } catch {
    return false;
  }
}

const refused = () => new ConnectError("refused", Code.PermissionDenied);

function caller(world: World, q: ArtifactDocument & { resource: string; viewId?: string } | undefined, watch: boolean): PageCaller {
  if (!isArtifactRead(q?.resource ?? "", watch)) throw pageReadRefused("unavailable artifact resource");
  if (!authorized(world, q)) throw refused();
  // A page can lose its trust while it reads.
  return { path: q.path, view: viewKey(q, q.viewId ?? ""), check: () => { if (!authorized(world, q)) throw refused(); } };
}

export async function artifactResource(world: World, q: ArtifactResourceQuery | undefined, signal: AbortSignal): Promise<string> {
  return pageResource(world, caller(world, q, false), q as ArtifactResourceQuery, signal);
}

export async function* watchArtifactResource(world: World, q: ArtifactResourceQuery | undefined, signal: AbortSignal) {
  yield* watchPageResource(world, caller(world, q, true), q as ArtifactResourceQuery, signal);
}

export async function* watchArtifactResources(world: World, q: WatchArtifactResourcesRequest, signal: AbortSignal) {
  if (!authorized(world, q)) throw refused();
  yield* watchPage(world, q.session, resource => caller(world, { ...q, resource }, true), signal);
}

const viewKey = (doc: ArtifactDocument, view: string) => JSON.stringify([doc.path, doc.artifactId, doc.documentId, view]);

/** PageService.HoldArtifact: until the window closes the view or the page's trust ends. */
export async function* holdArtifact(world: World, q: HoldArtifactRequest, signal: AbortSignal) {
  const refuse = () => { if (!q.viewId || !authorized(world, q)) throw refused(); };
  refuse();
  const release = world.pageLinks?.hold(viewKey(q, q.viewId));
  try {
    yield {};
    for await (const e of world.events.subscribe(signal, [{ source: EventSource.PAGE, event: { event: { case: "page", value: { all: true } } } }])) {
      if (e.source === EventSource.PAGE) refuse();
    }
  } finally {
    release?.();
  }
}
