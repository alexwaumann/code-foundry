import type { FileVersion, GetWorktreeCompareFileResponse } from "@/gen/codefoundry/v1/project_pb";

/**
 * One side of a comparison: the merge base with the checkout's base ref (what the branch
 * changed), the files on disk, the index, or the commit a ref names.
 */
export type CompareSource = { kind: "merge-base" } | { kind: "working" } | { kind: "staged" } | { kind: "ref"; ref: string };

/** A side as the daemon resolved it. */
export interface ResolvedSourceView {
  source: CompareSource;
  /** "origin/main", "HEAD", the ref as given, "Working tree", "Staged". */
  label: string;
  sha: string;
}

/** Git's modes of a file that has another one on each side: "100644", "100755" for an executable file, "120000" for a symlink. */
export interface ModeChange {
  from: string;
  to: string;
}

/** One file of a comparison, base to head. */
export interface CompareFileView {
  path: string;
  /** A rename's or copy's source; "" otherwise. */
  oldPath: string;
  /** A git letter (A M D R C T), U unmerged, ? untracked. */
  status: string;
  added: number;
  deleted: number;
  binary: boolean;
  submodule: boolean;
  /** Only when it changed. */
  mode?: ModeChange;
}

/** A checkout's comparison as diff.get answers it (api/changes.ts), for Ember's review. */
export interface CompareView {
  /** Sorted by path, at most 10000. */
  files: CompareFileView[];
  /** More differ than `files` lists; the totals count them all. */
  truncated: boolean;
  totalFiles: number;
  totalAdded: number;
  totalDeleted: number;
  base: ResolvedSourceView;
  head: ResolvedSourceView;
  /** "origin/main"; "" without a base. */
  baseRef: string;
  /** Why a side cannot be compared (a ref deleted since); the list is then empty. */
  error: string;
  /** Files left out of the list and the totals: their names are not UTF-8. */
  skippedNames: number;
  /** Files left out of the list and the totals because they are private, as file.read refuses them: keys, and Code Foundry's own data. */
  refusedFiles: number;
}

/** One side of a file. */
export interface CompareSideView {
  /** On this side at all (absent: an added file's old side, a deleted file's new side). */
  present: boolean;
  /** The decoded contents (UTF-8, invalid bytes as U+FFFD); "" for a binary or absent side. */
  text: string;
  /** Larger than 1 MiB: text holds its first MiB. */
  truncated: boolean;
  binary: boolean;
  /** Complete binary contents, only when requested for a preview. */
  bytes?: Uint8Array;
  submodule: boolean;
}

/** A file's two sides as diff.file answers them (api/changes.ts), or as Ember keeps a version's. */
export interface CompareFileSidesView {
  old: CompareSideView;
  new: CompareSideView;
  /** A, D, M, R, or "" (the sides are equal, or neither exists). */
  status: string;
  error: string;
}

export interface CompareTarget {
  projectId: string;
  /** The checkout's path. */
  worktree: string;
  base: CompareSource;
  head: CompareSource;
}

const utf8 = new TextDecoder("utf-8");

function toSide(v: FileVersion | undefined, includeBinary: boolean): CompareSideView {
  if (!v) return { present: false, text: "", truncated: false, binary: false, submodule: false };
  const side: CompareSideView = { present: v.present, text: v.present && !v.binary ? utf8.decode(v.contents) : "", truncated: v.truncated, binary: v.binary, submodule: v.submodule };
  if (includeBinary && v.present && v.binary && !v.truncated) side.bytes = v.contents;
  return side;
}

export function toSidesView(r: GetWorktreeCompareFileResponse, includeBinary = false): CompareFileSidesView {
  return { old: toSide(r.old, includeBinary), new: toSide(r.new, includeBinary), status: r.status, error: r.error };
}
