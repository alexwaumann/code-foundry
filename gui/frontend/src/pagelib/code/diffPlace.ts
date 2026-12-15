/** Where a reader is in a diff and which files are folded, as values that a page's draft keeps. No DOM. */
import type { LineSide } from "../Diff";
import { keptFor, keptReveal, record, withKept } from "./place";

/** What is at the top of the box: a line of a file, or with line 0 the file's own row. */
export interface DiffPlace {
  path: string;
  side: LineSide;
  line: number;
  /** How far it starts below the top of the box, in CSS pixels. */
  offset: number;
  /** How far the file's lines are scrolled sideways. */
  left: number;
}

export interface SavedDiff {
  place?: DiffPlace;
  /** The last one that was followed. */
  reveal?: string | number;
  /** Files that the reader folded or opened. */
  folded?: Readonly<Record<string, boolean>>;
}

/** The draft's key for the places in a page's diffs. */
export const DIFFS_KEY = "cf.diff";
/** Files of one diff whose fold is kept, the latest ones. */
const MAX_FOLDED = 200;

function placeIn(value: unknown): DiffPlace | undefined {
  const p = record(value);
  if (!p || typeof p.path !== "string" || typeof p.line !== "number" || typeof p.offset !== "number" || typeof p.left !== "number") return undefined;
  return { path: p.path, side: p.side === "base" ? "base" : "head", line: p.line, offset: p.offset, left: p.left };
}

/** What a page's draft keeps for a diff. */
export function savedDiff(draft: unknown, name: string): SavedDiff {
  const kept = keptFor(draft, DIFFS_KEY, name);
  if (!kept) return {};
  const place = placeIn(kept.place);
  const folded = Object.entries(record(kept.folded) ?? {}).filter((fold): fold is [string, boolean] => typeof fold[1] === "boolean");
  return { ...keptReveal(kept), ...(place && { place }), ...(folded.length > 0 && { folded: Object.fromEntries(folded) }) };
}

/** The draft with that put in it; null when the page keeps something there that is no record. */
export function withDiff(draft: unknown, name: string, { folded, ...saved }: SavedDiff): Record<string, unknown> | null {
  const folds = Object.entries(folded ?? {}).slice(-MAX_FOLDED);
  return withKept(draft, DIFFS_KEY, name, { ...saved, ...(folds.length > 0 && { folded: Object.fromEntries(folds) }) });
}
