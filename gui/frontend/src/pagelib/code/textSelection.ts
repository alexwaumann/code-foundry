import type { SelectedLineRange } from "@pierre/diffs";
import type { LineRange } from "./place";

/** The selection's ends inside a shadow root; `getRangeAt` stops at its host. */
export function composedRange(root: ShadowRoot): StaticRange | null {
  const selection = document.getSelection();
  if (!selection || typeof selection.getComposedRanges !== "function") return null;
  try {
    return selection.getComposedRanges({ shadowRoots: [root] })[0] ?? null;
  } catch {
    // WebKit before Safari 18.4 takes the roots as arguments.
    return (selection.getComposedRanges as unknown as (...roots: ShadowRoot[]) => StaticRange[]).call(selection, root)[0] ?? null;
  }
}

/** What a point in the code is in: a row, or beside the rows a line number or the bar over lines that are left out. */
export function partAt(root: ShadowRoot, node: Node, offset: number): HTMLElement | null {
  const at = node instanceof Element ? (node.childNodes[offset] ?? node.lastChild ?? node) : node;
  const part = (at instanceof Element ? at : at.parentElement)?.closest<HTMLElement>("[data-line], [data-column-number], [data-separator]") ?? null;
  return part && root.contains(part) ? part : null;
}

/** A press on a line's number selects lines, whatever text the browser then takes for selected. */
export const onLineNumber = (e: Event): boolean => e.composedPath().some((at) => at instanceof Element && at.matches("[data-column-number]"));

/** The row a point in the code is on. A drag that ends over the numbers is on the row beside, and one over a bar on the next row. */
function rowAt(root: ShadowRoot, node: Node, offset: number): HTMLElement | null {
  let part: Element | null = partAt(root, node, offset);
  while (part && !part.matches("[data-line], [data-column-number]")) part = part.nextElementSibling;
  if (!(part instanceof HTMLElement) || part.dataset.line !== undefined) return part as HTMLElement | null;
  return part.closest("[data-code]")?.querySelector<HTMLElement>(`[data-line][data-line-index="${part.dataset.lineIndex ?? ""}"]`) ?? null;
}

/** The lines the selected text is on, null when none of this code is selected. */
export function linesOfSelection(root: ShadowRoot): LineRange | null {
  const range = composedRange(root);
  return range && linesOfRange(root, range);
}

/** The first and the last row of a range. One that ends before the first character of a row, as a triple click's does, or over its number, leaves that row out. */
function rowsOfRange(root: ShadowRoot, { startContainer, startOffset, endContainer, endOffset }: Omit<AbstractRange, "collapsed">): { first: HTMLElement; last: HTMLElement; without: boolean } | null {
  if (startContainer === endContainer && startOffset === endOffset) return null;
  // Between two numbers no text was meant.
  if (![partAt(root, startContainer, startOffset), partAt(root, endContainer, endOffset)].some((part) => part?.dataset.line !== undefined)) return null;
  const first = rowAt(root, startContainer, startOffset);
  const last = rowAt(root, endContainer, endOffset);
  if (!first || !last) return null;
  const inLast = document.createRange();
  inLast.setStart(last, 0);
  if (last.contains(endContainer)) inLast.setEnd(endContainer, endOffset);
  const past = endContainer instanceof Element && endOffset > 0 && endOffset >= endContainer.childNodes.length;
  return { first, last, without: first !== last && inLast.toString() === "" && !(past && !last.contains(endContainer)) };
}

export function linesOfRange(root: ShadowRoot, range: Omit<AbstractRange, "collapsed">): LineRange | null {
  const rows = rowsOfRange(root, range);
  if (!rows) return null;
  const start = Number(rows.first.dataset.line);
  const end = Number(rows.last.dataset.line);
  return { start, end: end > start && rows.without ? end - 1 : end };
}

export const sideOfRow = (row: HTMLElement) => (row.dataset.lineType === "change-deletion" || row.closest("[data-deletions]") ? "deletions" : "additions");

/** The lines of a diff that the selected text is on, each with the side it is of. */
export function diffLinesOfSelection(root: ShadowRoot): SelectedLineRange | null {
  const range = composedRange(root);
  const rows = range && rowsOfRange(root, range);
  if (!rows) return null;
  const { first } = rows;
  let { last } = rows;
  if (rows.without) {
    let before = last.previousElementSibling;
    while (before && !before.matches("[data-line]")) before = before.previousElementSibling;
    if (before instanceof HTMLElement) last = before;
  }
  return { start: Number(first.dataset.line), side: sideOfRow(first), end: Number(last.dataset.line), endSide: sideOfRow(last) };
}
