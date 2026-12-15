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

/** The row a point in the code is on. */
export function rowAt(root: ShadowRoot, node: Node, offset: number): HTMLElement | null {
  const at = node instanceof Element ? (node.childNodes[offset] ?? node.lastChild ?? node) : node;
  const row = (at instanceof Element ? at : at.parentElement)?.closest<HTMLElement>("[data-line]") ?? null;
  return row && root.contains(row) ? row : null;
}

/** The lines the selected text is on, null when none of this code is selected. */
export function linesOfSelection(root: ShadowRoot): LineRange | null {
  const range = composedRange(root);
  return range && linesOfRange(root, range);
}

/** A range that ends before the first character of a line, as a triple click's does, leaves that line out. */
export function linesOfRange(root: ShadowRoot, { startContainer, startOffset, endContainer, endOffset }: Omit<AbstractRange, "collapsed">): LineRange | null {
  if (startContainer === endContainer && startOffset === endOffset) return null;
  const first = rowAt(root, startContainer, startOffset);
  const last = rowAt(root, endContainer, endOffset);
  if (!first || !last) return null;
  const start = Number(first.dataset.line);
  const end = Number(last.dataset.line);
  const inLast = document.createRange();
  inLast.setStart(last, 0);
  if (last.contains(endContainer)) inLast.setEnd(endContainer, endOffset);
  return { start, end: end > start && inLast.toString() === "" && last.contains(endContainer) ? end - 1 : end };
}
