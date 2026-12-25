import type { CompareFileSidesView, CompareSideView, CompareSource, CompareView } from "@/api/compare";
import type { FileRow } from "@/lib/changes";
import { splitPath } from "@/lib/path";
import { plainPath } from "@/lib/plainText";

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

