/** The reads and watches of a trusted HTML page (internal/api page_resources.go). */
import { setInterval } from "node:timers/promises";
import { Code, ConnectError } from "@connectrpc/connect";
import { isArtifactRead } from "../src/api/artifactReads";
import { EventSource } from "../src/gen/codefoundry/v1/events_pb";
import type { ArtifactResourceQuery, HoldArtifactRequest } from "../src/gen/codefoundry/v1/page_pb";
import { PageReadFailureSchema } from "../src/gen/codefoundry/v1/plugin_pb";
import { Hub } from "./hub";
import { pageReadError, pageReadFailed, pageReadRefused } from "./pageReadFailed";
import { pageReads } from "./pageReads";
import { declaredArgs, declaredResult } from "./pageResults";
import type { World } from "./world";

type ArtifactDocument = Pick<ArtifactResourceQuery, "path" | "artifactId" | "documentId">;

export function authorized<T extends ArtifactDocument>(
  world: World, q: T | undefined,
): q is T {
  if (!q?.documentId || !q.artifactId) return false;
  try {
    const page = world.pages.getPage(q.path).page;
    return !!page.artifactSdk && page.path === q.path && page.artifactId === q.artifactId && page.documentId === q.documentId;
  } catch {
    return false;
  }
}

export async function artifactResource(world: World, q: ArtifactResourceQuery | undefined, signal: AbortSignal, watch = false): Promise<string> {
  const name = q?.resource ?? "";
  if (!isArtifactRead(name, watch)) throw pageReadRefused("unavailable artifact resource");
  const refused = () => new ConnectError("refused", Code.PermissionDenied);
  if (!authorized(world, q)) throw refused();
  const args = declaredArgs(name, q.argsJson);
  const answer = pageReads.get(name);
  if (!answer) throw pageReadFailed(`${name} is unavailable`);
  let value: unknown;
  let failure: unknown;
  try { value = await answer({ world, args, path: q.path, view: viewKey(q, q.viewId), signal }); } catch (err) { failure = pageReadError(err); }
  // A page that lost its trust meanwhile hears neither the value nor what went wrong.
  if (signal.aborted || !authorized(world, q)) throw refused();
  // oxlint-disable-next-line typescript/only-throw-error
  if (failure) throw failure;
  return JSON.stringify(declaredResult(name, value));
}

const viewKey = (doc: ArtifactDocument, view: string) => JSON.stringify([doc.path, doc.artifactId, doc.documentId, view]);

/** PageService.HoldArtifact: until the window closes the view or the page's trust ends. */
export async function* holdArtifact(world: World, q: HoldArtifactRequest, signal: AbortSignal) {
  const refuse = () => { if (!q.viewId || !authorized(world, q)) throw new ConnectError("refused", Code.PermissionDenied); };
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

export async function* watchArtifactResource(world: World, query: ArtifactResourceQuery | undefined, signal: AbortSignal) {
  let previous: string | undefined;
  for await (const reason of changes(world, query, signal)) {
    void reason;
    const update = await watched(world, query, signal);
    const said = JSON.stringify(update);
    if (said !== previous) yield update;
    previous = said;
  }
}

/** The reasons to read a watch's value, first at once (the provider's Changes). */
async function* changes(world: World, query: ArtifactResourceQuery | undefined, signal: AbortSignal) {
  const source = query?.resource.startsWith("git.") ? EventSource.PROJECT : EventSource.GH;
  const reasons = new Hub<null>();
  const pass = async (from: AsyncIterable<unknown>) => { for await (const reason of from) { void reason; reasons.publish(null); } };
  const events = async function* () {
    for await (const e of world.events.subscribe(signal)) if (e.source === EventSource.PAGE || e.source === source) yield e;
  };
  // The stream ends with the events', as when the daemon goes away.
  void pass(events()).catch(() => {}).finally(() => { reasons.endAll(); });
  if (query?.resource === "git.changes") void pass(world.checkoutReads.subscribe(signal));
  // As the daemon, a file is asked for every second, and only another answer is news.
  if (query?.resource === "file.stat") void pass(setInterval(1000, undefined, { signal })).catch(() => {});
  yield* reasons.subscribe(signal, [null]);
}

/** A read of a watch. One that fails is an update too, unless the arguments are refused. */
async function watched(world: World, query: ArtifactResourceQuery | undefined, signal: AbortSignal) {
  try {
    return { dataJson: await artifactResource(world, query, signal, true) };
  } catch (err) {
    const code = err instanceof ConnectError ? err.findDetails(PageReadFailureSchema)[0]?.code : undefined;
    if (!code || !(err instanceof ConnectError) || err.code === Code.InvalidArgument) throw err;
    return { error: err.rawMessage, code };
  }
}
