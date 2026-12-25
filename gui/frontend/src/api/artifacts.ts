import { CommandService } from "@/gen/codefoundry/v1/command_pb";
import type { ArtifactListResult } from "@/pagelib/operations";
import { invokeCommand, toUiContext, type UiContextView } from "./command";
import { daemon, type DaemonConnection } from "./endpoint";
import { pageFailure } from "./pageFailure";
import { HEARTBEAT, type Heartbeat } from "./stream";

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
const LIMIT = "200";

/** The window's context: it sees all of them. */
const WINDOW: UiContextView = { activeView: "thread", activeThreadId: "", activeWorkspaceId: "", activeTerminalId: "", activeProjectId: "", activeWorktreePath: "" };

function viewsOf(page: ArtifactListResult): ArtifactView[] {
  return page.items.map((a) => ({
    id: a.id, kind: a.kind, title: a.title, files: a.files, threadIds: a.threads.map((t) => t.threadId), saved: a.saved,
    updatedAtMs: a.updatedAt ? Date.parse(a.updatedAt) : 0,
  }));
}

/**
 * artifact.list's watch (CommandService.Watch): the newest 200, the latest change first, now and
 * on every change. A value that cannot be read leaves the last one standing, unless it is cleared.
 */
export async function* watchArtifacts(signal: AbortSignal, conn: DaemonConnection = daemon): AsyncGenerator<ArtifactView[] | Heartbeat> {
  const c = await conn.client(CommandService);
  for await (const m of c.watch({ name: "artifact.list", context: toUiContext(WINDOW), args: { limit: LIMIT } }, { signal })) {
    if (m.heartbeat) yield HEARTBEAT;
    else if (m.dataJson) yield viewsOf(JSON.parse(m.dataJson) as ArtifactListResult);
    else if (m.cleared) yield [];
  }
}

/** The artifact of that id, read by itself; null when the daemon has none. */
export async function getArtifact(id: string, conn: DaemonConnection = daemon): Promise<ArtifactView | null> {
  try {
    const res = await invokeCommand("artifact.list", WINDOW, { artifact: id }, conn);
    if (res.exitCode) throw new Error(res.message);
    return viewsOf(JSON.parse(res.resultJson) as ArtifactListResult)[0] ?? null;
  } catch (err) {
    // The read's own not-found (a PageCallFailure), not a call that did not get through.
    if (pageFailure(err).code === "not-found") return null;
    throw err;
  }
}
