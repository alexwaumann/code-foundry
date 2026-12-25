import type { DiffFile, DiffLines, DiffLocation } from "@cf/view";

/** The file's name, and the folder it is in with its "/". A repository inside the checkout ends in "/", which stays with its name. */
export function splitPath(path: string): { folder: string; name: string } {
  const at = path.lastIndexOf("/", path.length - 2) + 1;
  return { folder: path.slice(0, at), name: path.slice(at) };
}

/** Git's letter for a change, and the class of its colour. */
export const letters: Record<NonNullable<DiffFile["status"]>, { letter: string; tone: string }> = {
  added: { letter: "A", tone: "added" },
  modified: { letter: "M", tone: "modified" },
  deleted: { letter: "D", tone: "deleted" },
  renamed: { letter: "R", tone: "moved" },
  copied: { letter: "C", tone: "moved" },
  "type-changed": { letter: "T", tone: "moved" },
  conflicted: { letter: "U", tone: "conflict" },
  untracked: { letter: "?", tone: "" },
};

/** The files whose path, also the one before a rename, has `query` in it. */
export function filterFiles<F extends DiffFile>(files: readonly F[], query: string): readonly F[] {
  const wanted = query.trim().toLowerCase();
  return wanted ? files.filter(({ path, oldPath = "" }) => path.toLowerCase().includes(wanted) || oldPath.toLowerCase().includes(wanted)) : files;
}

/** The file before or after the one at `path`, or the first when that is not among them. Undefined at an end. */
export function step<F extends DiffFile>(files: readonly F[], path: string | undefined, by: 1 | -1): F | undefined {
  const at = files.findIndex((file) => file.path === path);
  return files[at < 0 ? 0 : at + by];
}

/** What became of the file's mode, which says whether it can be executed. */
export const modeChange = ({ baseMode, headMode }: DiffFile): string | undefined => baseMode && headMode && `Its mode changed from ${baseMode} to ${headMode}.`;

/** Why a file whose contents did not change is listed, where that is known: Git lists a modified file for nothing else. */
export function besideContents(file: DiffFile): string | undefined {
  const { status, patch, added, deleted, truncated } = file;
  return modeChange(file) ?? (patch === undefined && status === "modified" && !added && !deleted && !truncated ? "Something else about the file changed." : undefined);
}

export const ROW = 30;
/** How many rows the list has above the diff, and how few are no list. */
const TOP_ROWS = 5;
const LEAST_ROWS = 2;
/** What else is above the code: the bar, the list's own row, the filter, the file's header. And the code itself, about nine lines. */
const BAR = 44, TOTALS = 36, FILTER = 32, FILE = 48, CODE = 180;

/** A list longer than what shows of it without scrolling has a filter. */
export const filters = (files: number, beside: boolean) => files > (beside ? 20 : TOP_ROWS);

/** How a list above the diff shares a page of this height with the code: the rows it has, and whether it starts folded. `foot` is what is under the rows. */
export function fitTop(height: number, files: number, filter: boolean, foot: number): { rows: number; folded: boolean } {
  const rows = Math.min(TOP_ROWS, Math.floor((height - BAR - TOTALS - FILE - CODE - (filter ? FILTER : 0) - foot) / ROW));
  return { rows: Math.max(rows, LEAST_ROWS), folded: rows < Math.min(files, LEAST_ROWS) };
}

/** The rows that an open list of commits has: at most a third of the page, so that files and code stay. */
export function commitRows(commits: number, height: number, beside: boolean): number {
  return Math.min(commits, Math.max(LEAST_ROWS, Math.min(beside ? 8 : 3, Math.floor(height / 3 / ROW))));
}

const units = [[365, "y", 1], [30, "mo", 2], [7, "w", 2], [1, "d", 1], [1 / 24, "h", 1], [1 / 24 / 60, "m", 1]] as const;

/** "4m", "3h", "13d", "2w". */
export function age(time: string, now: number): string {
  const days = (now - Date.parse(time)) / 86_400_000;
  for (const [size, unit, least] of units) {
    const count = Math.floor(days / size + 1e-9);
    if (count >= least) return count + unit;
  }
  return "now";
}

/** The first line of `head` that is not as in `base`, counted from 1. */
export function firstChange(base: string | null | undefined, head: string | null | undefined): number | undefined {
  if (!base || !head) return undefined;
  let line = 1;
  for (let at = 0; at < head.length && head[at] === base[at]; at++) if (head[at] === "\n") line++;
  return line;
}

export const count = (n: number, one: string, more = `${one}s`) => `${n} ${n === 1 ? one : more}`;

/** The lines of `path` that the tab was opened at, for `Diff`'s `marked`. The app drops the line with another file or other sides, and one of another file is not this one's. */
export function markOf(at: Pick<DiffLocation, "path" | "line" | "endLine" | "side"> | undefined, path: string): DiffLines | null {
  if (!at?.line || at.path !== path) return null;
  return { path, side: at.side ?? "head", start: at.line, end: Math.max(at.line, at.endLine ?? at.line) };
}
