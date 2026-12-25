import type { ArtifactListResult } from "@/pagelib/operations";
import type { DaemonConnection } from "./endpoint";
import { pageFailure } from "./pageFailure";
import { follow, read } from "./reads";
import type { Heartbeat } from "./stream";

/** An artifact as the composer's tag shows it: what artifact.list gives, cut to that. */
export interface ArtifactView {
  id: string;
  kind: "page" | "document" | "images";
  title: string;
  files: string[];
  /** The threads that link it. */
  threadIds: string[];
  saved: boolean;
  updatedAtMs: number;
}

/** The most that one read lists, the daemon's own cap. */
const LIMIT = 200;

function viewsOf(page: ArtifactListResult): ArtifactView[] {
  return page.items.map((a) => ({
    id: a.id, kind: a.kind, title: a.title, files: a.files, threadIds: a.threads.map((t) => t.threadId), saved: a.saved,
    updatedAtMs: a.updatedAt ? Date.parse(a.updatedAt) : 0,
  }));
}

/**
 * artifact.list followed: the newest 200, the latest change first, now and on every change. A
 * value that cannot be read leaves the last one standing, unless it is cleared.
 */
export function watchArtifacts(signal: AbortSignal, conn?: DaemonConnection): AsyncGenerator<ArtifactView[] | Heartbeat> {
  return follow("artifact.list", { limit: LIMIT }, viewsOf, signal, { conn, cleared: () => [] });
}

/** The artifact of that id, read by itself; null when the daemon has none. */
export async function getArtifact(id: string, conn?: DaemonConnection): Promise<ArtifactView | null> {
  try {
    return viewsOf(await read("artifact.list", { artifact: id }, { conn }))[0] ?? null;
  } catch (err) {
    // The read's own not-found (a PageCallFailure), not a call that did not get through.
    if (pageFailure(err).code === "not-found") return null;
    throw err;
  }
}
