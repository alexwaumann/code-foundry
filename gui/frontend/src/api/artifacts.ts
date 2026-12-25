import type { ArtifactListResult } from "@/pagelib/operations";
import { invokeCommand } from "./command";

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

/** The artifacts, the latest change first, as the window sees them: all of them. */
export async function listArtifacts(signal?: AbortSignal): Promise<ArtifactView[]> {
  const ctx = { activeView: "thread", activeThreadId: "", activeWorkspaceId: "", activeTerminalId: "", activeProjectId: "", activeWorktreePath: "" };
  const res = await invokeCommand("artifact.list", ctx, { limit: LIMIT }, undefined, signal ? { signal } : {});
  if (res.exitCode) throw new Error(res.message);
  const page = JSON.parse(res.resultJson) as ArtifactListResult;
  return page.items.map((a) => ({
    id: a.id, kind: a.kind, title: a.title, files: a.files, threadIds: a.threads.map((t) => t.threadId), saved: a.saved,
    updatedAtMs: a.updatedAt ? Date.parse(a.updatedAt) : 0,
  }));
}
