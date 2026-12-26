/**
 * A page wrote a file (file.write, page.export): the path goes back to the page, and the app shows the
 * user where it went, with a way to it. The bridge host calls this after each action of a page's
 * that succeeded (stores/bridgeHost.ts); only an action that names a written file in its result
 * shows anything.
 */
import { notify } from "@/lib/notify";
import { revealInFinder } from "@/components/viewer/fileActions";
import { fileName } from "@/lib/filePath";
import { tildify } from "@/lib/path";
import { openFileInPanel } from "./filePanel";
import { useThreadsStore } from "./threads";

/** The actions whose result's `path` is a file the page just wrote. */
const WRITES_A_FILE: ReadonlySet<string> = new Set(["file.write", "page.export"]);

/** The written file's absolute path in a writing action's result, or "". */
export function savedPath(action: string, data: unknown): string {
  if (!WRITES_A_FILE.has(action) || !data || typeof data !== "object") return "";
  const { path } = data as { path?: unknown };
  return typeof path === "string" && path.startsWith("/") ? path : "";
}

/**
 * Shows "Saved <name>" for a page's action that wrote a file, with Open (a File tab in the
 * tab beside the thread) and Show in Finder; nothing, and false, for any other action.
 */
export function noticePageResult(threadId: string, action: string, data: unknown): boolean {
  const path = savedPath(action, data);
  if (!path) return false;
  const t = useThreadsStore.getState().byId[threadId];
  const project = t?.projectId ?? "";
  const dir = t?.worktreePath || path.slice(0, path.lastIndexOf("/"));
  notify({
    level: "success",
    title: `Saved ${fileName(path)}`,
    description: tildify(path),
    action: {
      label: "Open",
      onClick: () => {
        openFileInPanel(`thread:${threadId}`, { project, base: dir, path });
      },
    },
    cancel: {
      label: "Show in Finder",
      onClick: () => {
        revealInFinder({ project, dir, file: path });
      },
    },
  });
  return true;
}
