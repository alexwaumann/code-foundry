import { fromJsonString } from "@bufbuild/protobuf";
import { WorktreeDetailSchema, type WorktreeDetail } from "@/gen/codefoundry/v1/project_pb";
import { invokeCommand } from "./command";
import { daemon, type DaemonConnection } from "./endpoint";
import { WINDOW } from "./reads";
import { ms } from "./timestamp";

/** One changed path. `status` is a git letter (A M D R C T U) or "?" for untracked. */
export interface FileChangeView {
  path: string;
  oldPath: string;
  status: string;
  added: number;
  deleted: number;
  binary: boolean;
  uncommitted: boolean;
}

/** worktree.detail: a worktree against its base. */
export interface WorktreeDetailView {
  projectId: string;
  path: string;
  baseRef: string;
  mergeBase: string;
  head: string;
  files: FileChangeView[];
  filesTruncated: boolean;
  computedAtMs: number | null;
  error: string;
}

export function toWorktreeDetailView(d: WorktreeDetail): WorktreeDetailView {
  return {
    projectId: d.projectId,
    path: d.path,
    baseRef: d.baseRef,
    mergeBase: d.mergeBase,
    head: d.head,
    files: d.files.map((f) => ({
      path: f.path,
      oldPath: f.oldPath,
      status: f.status,
      added: f.added,
      deleted: f.deleted,
      binary: f.binary,
      uncommitted: f.uncommitted,
    })),
    filesTruncated: d.filesTruncated,
    computedAtMs: ms(d.computedAt),
    error: d.error,
  };
}

export async function getWorktreeDetail(projectId: string, path: string, conn: DaemonConnection = daemon, signal?: AbortSignal): Promise<WorktreeDetailView> {
  const r = await invokeCommand("worktree.detail", WINDOW, { project: projectId, worktree: path }, conn, { signal });
  return toWorktreeDetailView(fromJsonString(WorktreeDetailSchema, r.resultJson, { ignoreUnknownFields: true }));
}
