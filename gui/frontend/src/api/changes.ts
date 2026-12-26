/**
 * A checkout's changes read by name (diff.get, diff.file), the public reads that pages use, in the
 * view models of compare.ts. Ember's review reads its worker's checkout with them, and a saved
 * result (emberVersions.ts) is mapped the same way.
 */
import { base64Decode } from "@bufbuild/protobuf/wire";
import type { ComparedFile, CompareTotals, DiffSourceKind, FileChange, GitFileVersion, ResolvedSource } from "@/pagelib/operations";
import { EMPTY_TREE } from "@/surfaces/diffTarget";
import type { CompareFileSidesView, CompareFileView, CompareSideView, CompareSource, CompareTarget, CompareView, ResolvedSourceView } from "./compare";
import { pageFailure } from "./pageFailure";
import { read } from "./reads";

/** As many files as the Diff tab listed. The totals count the rest, and the list says that it shows the first. */
export const MOST_FILES = 10_000;

/** The git letter that the lists show for each kind of change. */
const LETTER: Readonly<Record<FileChange, string>> = {
  added: "A", modified: "M", deleted: "D", renamed: "R", copied: "C", "type-changed": "T", conflicted: "U", untracked: "?",
};

/** A side as the comparison resolved it. One that names no commit and is not the checkout's own files has no files: the empty tree. */
export function toResolvedSide(s: ResolvedSource): ResolvedSourceView {
  const source: Readonly<Record<DiffSourceKind, CompareSource>> = {
    "merge-base": { kind: "merge-base" }, "working-tree": { kind: "working" }, index: { kind: "staged" }, ref: { kind: "ref", ref: s.ref ?? "" }, empty: { kind: "ref", ref: EMPTY_TREE },
  };
  const label: Readonly<Record<DiffSourceKind, string>> = {
    "merge-base": s.ref ?? "HEAD", "working-tree": "Working tree", index: "Staged", ref: s.ref ?? "", empty: "Empty tree",
  };
  const files = s.kind === "working-tree" || s.kind === "index";
  return { source: source[s.kind], label: label[s.kind], sha: s.commit ?? (files ? "" : EMPTY_TREE) };
}

export function toCompareFile(f: ComparedFile): CompareFileView {
  return {
    path: f.path, oldPath: f.oldPath ?? "", status: LETTER[f.status], added: f.added, deleted: f.deleted, binary: f.binary, submodule: f.submodule,
    ...(f.baseMode && f.headMode && { mode: { from: f.baseMode, to: f.headMode } }),
  };
}

/** What a comparison's files are, as diff.get and a saved result give them. */
export interface ComparedFiles {
  base: ResolvedSource;
  head: ResolvedSource;
  items: ComparedFile[];
  totals: CompareTotals;
  skippedNames: number;
  refusedFiles: number;
  error?: string;
}

/** A comparison as the lists show it; truncated when it has more files than items. */
export function toComparison(v: ComparedFiles, truncated: boolean): CompareView {
  return {
    files: v.items.map(toCompareFile),
    truncated,
    totalFiles: v.totals.files,
    totalAdded: v.totals.added,
    totalDeleted: v.totals.deleted,
    base: toResolvedSide(v.base),
    head: toResolvedSide(v.head),
    baseRef: v.base.kind === "merge-base" ? (v.base.ref ?? "") : "",
    error: v.error ?? "",
    skippedNames: v.skippedNames,
    refusedFiles: v.refusedFiles,
  };
}

/** A side as diff.get and diff.file take it. */
function sideArg(s: CompareSource): string {
  if (s.kind !== "ref") return s.kind;
  return s.ref === EMPTY_TREE || !s.ref ? "empty" : s.ref;
}

/** Every page of the comparison, up to MOST_FILES files. */
async function allPages(t: CompareTarget, signal?: AbortSignal): Promise<CompareView> {
  const args = { project: t.projectId, worktree: t.worktree, base: sideArg(t.base), head: sideArg(t.head) };
  const first = await read("diff.get", args, { signal });
  const items = [...first.items];
  let page = first;
  while (page.more && page.next && items.length < MOST_FILES) {
    page = await read("diff.get", { ...args, after: page.next }, { signal });
    items.push(...page.items);
  }
  return toComparison({ ...first, items: items.slice(0, MOST_FILES) }, page.more || items.length > MOST_FILES);
}

/**
 * The files that differ between two sides of a checkout (diff.get). Private files are left out,
 * as everywhere that reads by name. A failure throws, with the daemon's words.
 */
export async function readChanges(t: CompareTarget, signal?: AbortSignal): Promise<CompareView> {
  try {
    return await allPages(t, signal);
  } catch (err) {
    // The checkout changed between two pages: once more from the first.
    if (pageFailure(err).code !== "changed") throw err;
    return allPages(t, signal);
  }
}

const utf8 = new TextDecoder("utf-8");

/** One side of a file, its text decoded as UTF-8 (invalid bytes as U+FFFD), and its bytes when a binary preview asks for them. */
function toSide(v: GitFileVersion, includeBinary: boolean): CompareSideView {
  if (!v.exists) return { present: false, text: "", truncated: false, binary: false, submodule: false };
  const bytes = v.contents === undefined ? undefined : base64Decode(v.contents);
  const text = v.binary ? "" : (v.text ?? (bytes ? utf8.decode(bytes) : ""));
  const side: CompareSideView = { present: true, text, truncated: v.truncated, binary: v.binary, submodule: v.submodule };
  if (includeBinary && v.binary && !v.truncated && bytes) side.bytes = bytes;
  return side;
}

/** How the file differs, as the daemon decides it for the Diff tab (internal/store/project/filediff.go, diffStatus). */
function statusOf(old: GitFileVersion, now: GitFileVersion, renamed: boolean): string {
  if (!old.exists && !now.exists) return "";
  if (!old.exists) return "A";
  if (!now.exists) return "D";
  if (renamed) return "R";
  if (old.truncated || now.truncated || old.text !== now.text || old.contents !== now.contents) return "M";
  return "";
}

/**
 * Both sides of one file of a comparison (diff.file), each up to 1 MiB and read now: the old one
 * at oldPath, if the file was renamed. A failure throws, with the daemon's words.
 */
export async function readChangedFile(t: CompareTarget, file: string, oldPath: string, signal?: AbortSignal, options?: { includeBinary: boolean }): Promise<CompareFileSidesView> {
  const before = oldPath || file;
  const at = (side: CompareSource, path: string) => read("diff.file", { project: t.projectId, worktree: t.worktree, side: sideArg(side), path }, { signal });
  const [old, now] = await Promise.all([at(t.base, before), at(t.head, file)]);
  const bytes = options?.includeBinary ?? false;
  return { old: toSide(old, bytes), new: toSide(now, bytes), status: statusOf(old, now, before !== file), error: "" };
}
