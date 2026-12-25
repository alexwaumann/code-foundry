import { EmberService } from "@/gen/codefoundry/v1/ember_pb";
import type { ComparedFile, DiffSourceKind, EmberVersionFiles, FileChange, ResolvedSource } from "@/pagelib/operations";
import { toSidesView, type CompareFileSidesView, type CompareSource, type CompareView, type ResolvedSourceView } from "./compare";
import { daemon } from "./endpoint";
import { read } from "./reads";

export interface EmberVersionView {
  taskId: string;
  version: number;
  updatedAtMs: number;
  title: string;
  outcome: string;
  branch: string;
  warning: string;
}

/** Newest first. An empty history is possible for tasks completed before capture. */
export async function listEmberVersions(taskId: string, signal?: AbortSignal): Promise<readonly EmberVersionView[]> {
  const { items } = await read("ember.task.versions", { id: taskId }, { signal });
  return items.map((v) => ({
    taskId: v.taskId, version: v.version, updatedAtMs: v.updatedAt ? Date.parse(v.updatedAt) : 0,
    title: v.title, outcome: v.outcome ?? "", branch: v.branch ?? "", warning: v.warning ?? "",
  }));
}

/** A saved result's files, as the Diff tab draws them. Files that file.read refuses are not among them. */
export async function getEmberVersion(taskId: string, version: number, signal?: AbortSignal): Promise<CompareView> {
  return toVersionView(await read("ember.task.version", { id: taskId, version }, { signal }));
}

/** The git letter the Diff tab shows for each kind of change. */
const LETTER: Readonly<Record<FileChange, string>> = {
  added: "A", modified: "M", deleted: "D", renamed: "R", copied: "C", "type-changed": "T", conflicted: "U", untracked: "?",
};

/** What the Diff tab calls a side, as the daemon's comparison named it (project.comparison.resolve). */
function sideOf(s: ResolvedSource): ResolvedSourceView {
  const source: Readonly<Record<DiffSourceKind, CompareSource>> = {
    "merge-base": { kind: "merge-base" }, "working-tree": { kind: "working" }, index: { kind: "staged" }, ref: { kind: "ref", ref: s.ref ?? "" }, empty: { kind: "ref", ref: "" },
  };
  const label: Readonly<Record<DiffSourceKind, string>> = {
    "merge-base": s.ref ?? "HEAD", "working-tree": "Working tree", index: "Staged", ref: s.ref ?? "", empty: "Empty tree",
  };
  return { source: source[s.kind], label: label[s.kind], sha: s.commit ?? "" };
}

function fileOf(f: ComparedFile): CompareView["files"][number] {
  return {
    path: f.path, oldPath: f.oldPath ?? "", status: LETTER[f.status], added: f.added, deleted: f.deleted, binary: f.binary, submodule: f.submodule,
    ...(f.baseMode && f.headMode && { mode: { from: f.baseMode, to: f.headMode } }),
  };
}

export function toVersionView(v: EmberVersionFiles): CompareView {
  return {
    files: v.items.map(fileOf),
    truncated: v.more,
    totalFiles: v.totals.files,
    totalAdded: v.totals.added,
    totalDeleted: v.totals.deleted,
    base: sideOf(v.base),
    head: sideOf(v.head),
    baseRef: v.base.kind === "merge-base" ? (v.base.ref ?? "") : "",
    error: v.error ?? "",
    skippedNames: v.skippedNames,
  };
}

/**
 * Both sides of one saved file, screenshots whole. It keeps its RPC: ember.task.version.file
 * cuts bytes at what one answer holds, and a saved screenshot is often more.
 */
export async function getEmberVersionFile(taskId: string, version: number, path: string, signal?: AbortSignal): Promise<CompareFileSidesView> {
  const client = await daemon.client(EmberService);
  const { sides } = await client.getVersionFile({ taskId, version, path }, { signal });
  if (!sides) throw new Error("This file was not saved with the version.");
  return toSidesView(sides, true);
}
