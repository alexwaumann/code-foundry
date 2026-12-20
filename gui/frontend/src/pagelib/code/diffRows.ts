/** A diff's rows as values, in the order of one column: what is selected reads the same however it is drawn. */
import type { FileDiffMetadata, SelectedLineRange } from "@pierre/diffs";
import type { DiffLines, DiffSelection, LineSide } from "../Diff";

export interface Row {
  base?: number;
  head?: number;
  sign: "+" | "-" | " ";
  text: string;
}

const firstLine = (start: number, count: number) => (count === 0 ? start + 1 : start);

/** Every line that the diff has, also those that it leaves out between hunks, unless it is a patch. */
export function* rowsOf(diff: FileDiffMetadata): Generator<Row> {
  const { additionLines, deletionLines, isPartial } = diff;
  let base = 1;
  let head = 1;
  const same = (text: string | undefined): Row => ({ base: base++, head: head++, sign: " ", text: text ?? "" });
  for (const hunk of diff.hunks) {
    const start = firstLine(hunk.additionStart, hunk.additionCount);
    if (!isPartial) while (head < start) yield same(additionLines[head - 1]);
    base = firstLine(hunk.deletionStart, hunk.deletionCount);
    head = start;
    for (const part of hunk.hunkContent) {
      if (part.type === "context") {
        for (let i = 0; i < part.lines; i++) yield same(additionLines[part.additionLineIndex + i]);
        continue;
      }
      for (let i = 0; i < part.deletions; i++) yield { base: base++, sign: "-", text: deletionLines[part.deletionLineIndex + i] ?? "" };
      for (let i = 0; i < part.additions; i++) yield { head: head++, sign: "+", text: additionLines[part.additionLineIndex + i] ?? "" };
    }
  }
  if (!isPartial) while (head <= additionLines.length) yield same(additionLines[head - 1]);
}

export const sideOf = (side: SelectedLineRange["side"]): LineSide => (side === "deletions" ? "base" : "head");
const theirs = (side: LineSide) => (side === "base" ? "deletions" : "additions") satisfies SelectedLineRange["side"];

/** Lines as the library has them. */
export function rangeOf({ side, start, end, endSide = side }: DiffLines): SelectedLineRange {
  return { start, side: theirs(side), end, endSide: theirs(endSide) };
}

/**
 * What a range of the library's is, its first line first, with its text. Side by side, a range
 * on one side has that side's lines only. Null when the diff does not have its lines.
 */
export function selectionOf(path: string, diff: FileDiffMetadata, range: SelectedLineRange, split: boolean): DiffSelection | null {
  const from = { side: sideOf(range.side), line: range.start };
  const to = { side: sideOf(range.endSide ?? range.side), line: range.end };
  const only = split && from.side === to.side ? from.side : null;
  const text: string[] = [];
  let first: typeof from | null = null;
  for (const row of rowsOf(diff)) {
    const isFrom = row[from.side] === from.line;
    const isTo = row[to.side] === to.line;
    const starts = !first && (isFrom || isTo);
    if (starts) first = isFrom ? from : to;
    if (!first) continue;
    if (!only || row[only] !== undefined) text.push(row.sign + row.text.replace(/\r?\n$/, ""));
    if (starts && !(isFrom && isTo)) continue;
    if (!isFrom && !isTo) continue;
    const last = first === from ? to : from;
    return { path, side: first.side, start: first.line, end: last.line, ...(last.side !== first.side && { endSide: last.side }), text: text.join("\n") };
  }
  return null;
}

/** The number on the head side of a line on the base side that did not change; null for one that did. */
export function headLineOf(diff: FileDiffMetadata, line: number): number | null {
  let shift = 0;
  for (const hunk of diff.hunks) {
    let base = firstLine(hunk.deletionStart, hunk.deletionCount);
    let head = firstLine(hunk.additionStart, hunk.additionCount);
    if (line < base) return line + head - base;
    for (const part of hunk.hunkContent) {
      const [gone, came] = part.type === "context" ? [part.lines, part.lines] : [part.deletions, part.additions];
      if (line < base + gone) return part.type === "context" ? line + head - base : null;
      base += gone;
      head += came;
    }
    shift = head - base;
  }
  return line + shift;
}

/**
 * The lines left out of a diff that `line` is among: the hunk they are before (the number of
 * hunks for those at the end), and how far the line is from their start and their end. Null
 * when it is in a hunk.
 */
export function hiddenAt(diff: FileDiffMetadata, side: LineSide, line: number): { hunk: number; fromStart: number; fromEnd: number } | null {
  let next = 1;
  for (const [i, hunk] of diff.hunks.entries()) {
    const start = side === "base" ? firstLine(hunk.deletionStart, hunk.deletionCount) : firstLine(hunk.additionStart, hunk.additionCount);
    if (line < start) return { hunk: i, fromStart: line - next + 1, fromEnd: start - line };
    next = start + (side === "base" ? hunk.deletionCount : hunk.additionCount);
    if (line < next) return null;
  }
  return { hunk: diff.hunks.length, fromStart: line - next + 1, fromEnd: Infinity };
}
