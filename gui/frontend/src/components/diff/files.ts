import type { CompareFileSidesView, CompareFileView, CompareSideView, CompareSource, CompareView, ModeChange } from "@/api/compare";
import { splitPath } from "@/lib/path";
import { plainPath } from "@/lib/plainText";

/** One row of the file list: a changed path, its directory apart from its name so the row can cut the directory and keep the name. */
export interface FileRow {
  /** Unique within the list: "f:<path>". */
  key: string;
  /** "gui/frontend/src/" (with its trailing slash); "" at the top level. */
  dir: string;
  /** The basename. */
  name: string;
  path: string;
  /** A git letter (A M D R C T U), or "?" for untracked. */
  status: string;
  added: number;
  deleted: number;
  binary: boolean;
  submodule: boolean;
  /** Unmerged (status U): listed first, with a conflict tag. */
  conflict: boolean;
  /** A rename's or copy's source; "" otherwise. */
  oldPath: string;
  /** Only when it changed. */
  mode?: ModeChange;
}

/** What became of the file's mode, in a sentence, which says whether it can be executed. Undefined when that is the same. */
export const modeChange = ({ mode }: Pick<FileRow, "mode">): string | undefined => mode && `Its mode changed from ${mode.from} to ${mode.to}.`;

/** The list's rows: conflicted files first, then the daemon's order. */
export function buildFileRows(files: readonly CompareFileView[]): FileRow[] {
  const rows = files.map((f): FileRow => {
    const [dir, name] = splitPath(f.path);
    return { key: `f:${f.path}`, dir, name, path: f.path, status: f.status, added: f.added, deleted: f.deleted, binary: f.binary, submodule: f.submodule, conflict: f.status === "U", oldPath: f.oldPath, ...(f.mode && { mode: f.mode }) };
  });
  // Array.prototype.sort is stable: the rest keep their order.
  return rows.sort((a, b) => Number(b.conflict) - Number(a.conflict));
}

/** Totals over a file list: "29 files · +24525 −0". */
export function fileTotals(files: readonly { added: number; deleted: number }[]): { count: number; added: number; deleted: number } {
  const t = { count: 0, added: 0, deleted: 0 };
  for (const f of files) {
    t.count += 1;
    t.added += f.added;
    t.deleted += f.deleted;
  }
  return t;
}

/** The rows whose path (or a rename's source) holds `query`, case aside; all of them without one. */
export function filterRows(rows: readonly FileRow[], query: string): readonly FileRow[] {
  const q = query.trim().toLowerCase();
  if (!q) return rows;
  return rows.filter((r) => r.path.toLowerCase().includes(q) || r.oldPath.toLowerCase().includes(q));
}

/** A row for a file that is not in the list, which `status ""` says. */
function unlistedRow(path: string): FileRow {
  const [dir, name] = splitPath(path);
  return { key: `f:${path}`, dir, name, path, status: "", added: 0, deleted: 0, binary: false, submodule: false, conflict: false, oldPath: "" };
}

/**
 * The row to show: the tab's file, whether or not it is still listed, as the file being read
 * stays until the reader moves; the first only while the tab has none. A file no longer listed
 * reads under its own name: the rename the tab remembers was another comparison's, and its
 * source read as this one's old side made every line an addition. A rename this comparison
 * still has is listed, with its own source.
 */
export function pickRow(rows: readonly FileRow[], file: string): FileRow | null {
  if (!file) return rows[0] ?? null;
  return rows.find((r) => r.path === file) ?? unlistedRow(file);
}

function sameSide(a: CompareSideView, b: CompareSideView): boolean {
  return a.present === b.present && a.binary === b.binary && a.submodule === b.submodule && a.truncated === b.truncated && a.text === b.text;
}

/** Two reads of a file answered the same: nothing to parse or draw again. A MiB's compare is about a millisecond. */
export function sameSides(a: CompareFileSidesView, b: CompareFileSidesView): boolean {
  return a.status === b.status && a.error === b.error && sameSide(a.old, b.old) && sameSide(a.new, b.new);
}

/** What a side is called before the comparison has answered, or when it could not: never another side's failure. */
export function sourceLabel(s: CompareSource, mergeBase: string): string {
  if (s.kind === "ref") return s.ref;
  if (s.kind === "working") return "Working tree";
  return s.kind === "staged" ? "Staged" : mergeBase;
}

/** Heights the list on top is fitted to: the compare bar, the list's totals, its filter, the file's header. */
const BAR_H = 44;
const TOTALS_H = 36;
const FILTER_H = 32;
const FILE_HEADER_H = 48;
/** The list on top leaves the code at least this: about nine lines. */
export const CODE_MIN = 180;
/** The list on top shows at most this many rows, then scrolls inside itself. */
export const TOP_ROWS = 5;
/** Fewer rows than this are not worth the code's room: the list folds instead. */
const TOP_ROWS_MIN = 2;

/**
 * How the list on top shares a panel `height` tall with the code: as many rows as leave it
 * CODE_MIN, and folded when that is too few to be a list. Folded by hand or not, an open list
 * has the minimum, so opening one always shows it. `foot` is what sits under the rows.
 */
export function topListFit(height: number, rowHeight: number, files: number, filter: boolean, foot = 0): { rows: number; fold: boolean } {
  const spare = height - BAR_H - TOTALS_H - FILE_HEADER_H - CODE_MIN - (filter ? FILTER_H : 0) - foot;
  const rows = Math.min(TOP_ROWS, Math.floor(spare / rowHeight));
  return { rows: Math.max(rows, TOP_ROWS_MIN), fold: rows < Math.min(files, TOP_ROWS_MIN) };
}

/** The row `by` steps from `from` in `rows`, stopping at the ends; null when there is nowhere to go. */
export function stepRow(rows: readonly FileRow[], from: FileRow | null, by: 1 | -1): FileRow | null {
  const i = from ? rows.findIndex((r) => r.key === from.key) : -1;
  const next = rows[i < 0 ? 0 : i + by];
  return next && next.key !== from?.key ? next : null;
}

/** A git status letter's colour. */
export const statusColor: Readonly<Record<string, string>> = {
  A: "text-cf-diff-addition",
  M: "text-cf-diff-modified",
  D: "text-cf-diff-deletion",
  R: "text-cf-info-text",
  C: "text-cf-info-text",
  T: "text-cf-info-text",
  U: "text-cf-error-text",
  "?": "text-cf-text-muted",
};

const FULL_SHA = /^[0-9a-f]{40}([0-9a-f]{24})?$/;

/**
 * A remote-tracking ref without its remote: "origin/main" → "main" when "origin" is one
 * of the project's remotes; a full sha cut to seven; anything else (a local base, "main") as
 * it is.
 */
export function shortRef(ref: string, remotes: readonly string[]): string {
  if (FULL_SHA.test(ref)) return ref.slice(0, 7);
  const slash = ref.indexOf("/");
  if (slash > 0 && remotes.includes(ref.slice(0, slash))) return ref.slice(slash + 1);
  return ref;
}

/** What the tab's strip calls it: "feat/sidebar vs main", and with another project's name first, so a thread's checkouts stay apart. */
export function diffTitle(view: Pick<CompareView, "base" | "head">, o: { branch: string; remotes: readonly string[]; project: string; own: boolean }): string {
  const head = view.head.source.kind === "working" && o.branch ? o.branch : shortRef(view.head.label, o.remotes);
  const short = shortRef(view.base.label, o.remotes);
  // On the default branch the two would read the same: "main vs origin/main".
  return inProject(`${head} vs ${short === head ? view.base.label : short}`, o);
}

/** A tab's name, with another project's name first: a thread's checkouts often share a branch, and a thread can give two the same title. */
export function inProject(title: string, o: { project: string; own: boolean }): string {
  return o.own ? title : `${o.project} · ${title}`;
}

/** What the band says about a narrowed list: one path by name, several by count. */
export function narrowedTo(paths: readonly string[]): string {
  return paths.length === 1 ? `Listing only ${plainPath(paths[0] ?? "")}` : `Listing only ${String(paths.length)} paths`;
}

/** A hunk's lines on each side, as @pierre/diffs counts them (from 1). */
interface HunkLines {
  additionStart: number;
  additionCount: number;
  deletionStart: number;
  deletionCount: number;
}

/**
 * Whether the diff shows `line` of `side`: it is in a hunk, and not in an unchanged part that the
 * diff folds away or that a pull request's patch leaves out. A mark at a line that is not shown is
 * not drawn, and the file stays at its start (diff.open's docs say so).
 */
export function lineShown(hunks: readonly HunkLines[], line: number, side: "base" | "head"): boolean {
  return hunks.some((h) => {
    const [start, count] = side === "base" ? [h.deletionStart, h.deletionCount] : [h.additionStart, h.additionCount];
    return line >= start && line < start + count;
  });
}
