import { useCallback, useEffect, useRef } from "react";
import { composedRange, rowAt } from "@/pagelib/code/textSelection";

/** An end of a selection: a character of a line, both as they are however the line is coloured. */
interface End {
  line: string;
  at: number;
}

export interface KeptSelection {
  start: End;
  end: End;
  text: string;
}

/** The text selected in the code's rows; null with none. */
export function selectionIn(root: ShadowRoot): KeptSelection | null {
  const range = composedRange(root);
  if (!range || (range.startContainer === range.endContainer && range.startOffset === range.endOffset)) return null;
  const end = (node: Node, offset: number): End | null => {
    const row = rowAt(root, node, offset);
    if (!row) return null;
    const before = document.createRange();
    before.setStart(row, 0);
    // A point on the rows' own element is where a row starts.
    if (row.contains(node)) before.setEnd(node, offset);
    return { line: row.dataset.line ?? "", at: before.toString().length };
  };
  const start = end(range.startContainer, range.startOffset);
  const last = end(range.endContainer, range.endOffset);
  return start && last && { start, end: last, text: String(document.getSelection()) };
}

/** Selects the same text again in rows drawn anew; nothing when they no longer hold it. */
export function selectAgain(root: ShadowRoot, { start, end, text }: KeptSelection): void {
  const point = ({ line, at }: End): [Node, number] | null => {
    const row = root.querySelector(`[data-content] [data-line="${line}"]`);
    if (!row) return null;
    const texts = document.createTreeWalker(row, NodeFilter.SHOW_TEXT);
    let left = at;
    for (let text = texts.nextNode(); text instanceof Text; text = texts.nextNode()) {
      if (left <= text.length) return [text, left];
      left -= text.length;
    }
    return [row, 0];
  };
  const from = point(start);
  const to = point(end);
  const selection = document.getSelection();
  if (!from || !to || !selection) return;
  selection.setBaseAndExtent(...from, ...to);
  if (String(selection) !== text) selection.removeAllRanges();
}

/**
 * Keeps the text selected in a code view when the library draws its rows anew: a large file's
 * colours arrive while the reader may have selected some of it. Give the result to the library
 * as `onPostRender`. Off while `editing`: the editor has its own selection.
 */
export function useKeptSelection(editing: boolean): (container: HTMLElement) => void {
  const host = useRef<HTMLElement | null>(null);
  const kept = useRef<KeptSelection | null>(null);
  useEffect(() => {
    if (editing) return;
    // Sent after the script that changed the selection, so rows replaced in one have not cleared it yet.
    const note = () => {
      const root = host.current?.shadowRoot;
      kept.current = root ? selectionIn(root) : null;
    };
    document.addEventListener("selectionchange", note);
    return () => {
      document.removeEventListener("selectionchange", note);
      kept.current = null;
    };
  }, [editing]);
  return useCallback((container) => {
    host.current = container;
    const root = container.shadowRoot;
    if (root && kept.current && !selectionIn(root)) selectAgain(root, kept.current);
  }, []);
}
