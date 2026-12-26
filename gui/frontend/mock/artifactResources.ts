/** The reads and watches of a trusted HTML page (internal/api page_resources.go). */
import { Code, ConnectError } from "@connectrpc/connect";
import { isArtifactRead } from "../src/api/artifactReads";
import { EventSource } from "../src/gen/codefoundry/v1/events_pb";
import type { HtmlPageRef, PageWatch } from "../src/gen/codefoundry/v1/data_pb";
import type { OpenHtmlPage } from "../src/gen/codefoundry/v1/page_pb";
import { HOME } from "./filesystem";
import { nowCalled, pageReadRefused } from "./pageReadFailed";
import { pageResource, type PageCaller } from "./pageResources";
import { watchPage } from "./pageWatches";
import type { World } from "./world";

interface ArtifactDocument { path: string; artifactId: string; documentId: string }

/** An HTML page as the daemon's windowPage takes it: its "~/" path expanded, once, so that every
 * check and key after it has the resolved path. */
export const resolvedPage = <T extends { path: string }>(page: T): T =>
  ({ ...page, path: page.path.startsWith("~/") ? HOME + page.path.slice(1) : page.path });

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

export const refused = () => new ConnectError("refused", Code.PermissionDenied);

/** The page that asks for q, if it may. */
export function artifactCaller(world: World, q: ArtifactDocument & { resource: string; viewId?: string } | undefined, watch: boolean): PageCaller {
  if (!isArtifactRead(q?.resource ?? "", watch)) throw pageReadRefused(`unavailable artifact resource${nowCalled(q?.resource ?? "")}`);
  if (!authorized(world, q)) throw refused();
  // A page can lose its trust while it reads.
  return { path: q.path, view: viewKey(q, q.viewId ?? ""), check: () => { if (!authorized(world, q)) throw refused(); } };
}

/** A read of an HTML page: the page in the view that reads, and what it reads. */
export interface ArtifactQuery extends ArtifactDocument { viewId?: string; resource: string; argsJson: string; select?: string[]; prefetch?: boolean }

/** A read of an HTML page (CommandService.Invoke with the page), or with prefetch its read ahead. */
export async function artifactResource(world: World, q: ArtifactQuery, signal: AbortSignal): Promise<string> {
  return pageResource(world, artifactCaller(world, q, false), q, signal);
}

/** DataService.Watch of one view of an HTML page, while it is trusted. */
export async function* watchArtifactResources(world: World, q: HtmlPageRef, session: string, start: PageWatch[], signal: AbortSignal) {
  if (!authorized(world, q)) throw refused();
  const { path, artifactId, documentId } = resolvedPage(q);
  yield* watchPage(world, session, start, resource => artifactCaller(world, { ...q, resource }, true), [path, artifactId, documentId].join("\0"), signal);
}

const viewKey = (doc: ArtifactDocument, view: string) => JSON.stringify([doc.path, doc.artifactId, doc.documentId, view]);

/** PageService.Open of an HTML page's view: until the window closes the view or the page's trust ends. */
export async function* holdArtifact(world: World, given: OpenHtmlPage, signal: AbortSignal) {
  // Held by the resolved path, which the page's reads name.
  const q = resolvedPage(given);
  const refuse = () => { if (!q.viewId || !authorized(world, q)) throw refused(); };
  refuse();
  const release = world.pageLinks?.hold(viewKey(q, q.viewId));
  try {
    yield { update: { case: "html" as const, value: {} } };
    for await (const e of world.events.subscribe(signal, [{ source: EventSource.PAGE, event: { event: { case: "page", value: { all: true } } } }])) {
      if (e.source === EventSource.PAGE) refuse();
    }
  } finally {
    release?.();
  }
}
