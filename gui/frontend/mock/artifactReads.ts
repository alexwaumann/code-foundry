/** The artifacts as pages read them (internal/pageop artifacts.go). */
import { artifactRecord, linkedBy } from "./artifacts";
import { artifactsKept } from "./artifactsKept";
import type { ChatAsker } from "./emberChatKept";
import { goQuote } from "./invoke";
import { listPage } from "./listPage";
import { limited } from "./pageOwnReads";
import { pageReadFailed } from "./pageReadFailed";
import { registerReads } from "./readRegistry";
import type { World } from "./world";

type Args = Record<string, unknown>;

/** artifact.list, as by sees it: without what is kept from it (artifactsKept.ts) before the page is cut. */
function artifactList({ world, args, by }: { world: World; args: Args; by?: ChatAsker }) {
  const [artifact = "", thread = "", named = "", after = ""] = ["artifact", "thread", "project", "after"].map((k) => (typeof args[k] === "string" ? args[k].trim() : ""));
  const kept = artifactsKept(world, by ?? {});
  const limit = limited(args.limit, 50, 200), all = world.artifacts.list().flatMap((a) => (!kept ? [a] : kept.kept(a) ? [] : [kept.shown(a)]));
  if (artifact && !all.some((a) => a.id === artifact)) throw pageReadFailed(`no artifact with the id ${goQuote(artifact)}`, "not-found");
  if (thread && !world.threads.has(thread)) throw pageReadFailed(`no thread with the id ${goQuote(thread)}`, "not-found");
  const project = named && world.projectRef(named).id;
  const saved = typeof args.saved === "boolean" ? args.saved : undefined;
  const found = all.filter((a) => (!artifact || a.id === artifact) && (!thread || linkedBy(a, thread)) && (!project || a.projectIds.includes(project)) &&
    (saved === undefined || !!a.saved === saved));
  const { page, next } = listPage(found, after, limit);
  return { items: page.map(artifactRecord), more: next !== "", ...(next && { next }) };
}

export const artifactReads = { "artifact.list": artifactList };

registerReads(artifactReads);
