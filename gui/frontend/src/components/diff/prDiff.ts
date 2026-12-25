/**
 * A pull request's diff from GitHub (components/diff/diffModel.ts parsePrDiff) as the Diff tab's
 * file list reads a checkout's comparison: rows and counts, so the list, its keys and its steps
 * are the same code. Pure.
 */
import type { PrDiffFile, PrDiffModel } from "@/components/diff/diffModel";
import type { ListedView } from "@/components/changes/FileList";
import type { FileRow } from "@/lib/changes";

/** The list's rows, in the diff's order (a pull request has no conflicts to put first). */
export function prFileRows(model: PrDiffModel): FileRow[] {
  return model.files.map((f): FileRow => {
    const { prevMode: from, mode: to } = f.fileDiff;
    return {
      key: `f:${f.path}`,
      dir: f.dir,
      name: f.name,
      path: f.path,
      status: f.status,
      added: f.added,
      deleted: f.deleted,
      binary: f.binary,
      submodule: false,
      conflict: false,
      oldPath: f.prevPath,
      ...(from && to && from !== to && { mode: { from, to } }),
    };
  });
}

/** The counts the list and the files control show: every file the diff holds. */
export function prListedView(model: PrDiffModel): ListedView {
  return { files: model.files, totalFiles: model.files.length, totalAdded: model.added, totalDeleted: model.deleted, truncated: false, skippedNames: 0 };
}

/** The diff's file a row names, by path; undefined for a row no longer in the diff. */
export function prFileOf(model: PrDiffModel, row: FileRow): PrDiffFile | undefined {
  return model.files.find((f) => f.path === row.path);
}
