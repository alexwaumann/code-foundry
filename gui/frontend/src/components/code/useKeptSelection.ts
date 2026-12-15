import { useCallback, useEffect, useRef } from "react";
import { composedRange, rowAt } from "@/pagelib/code/textSelection";

/** An end of a selection: a character of a line, both as they are however the line is coloured. */
interface End {
  line: number;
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
    return { line: Number(row.dataset.line), at: before.toString().length };
  };
  const start = end(range.startContainer, range.startOffset);
  const last = end(range.endContainer, range.endOffset);
  return start && last && { start, end: last, text: String(document.getSelection()) };
}

function same(a: KeptSelection | null, b: KeptSelection): boolean {
  return !!a && a.start.line === b.start.line && a.start.at === b.start.at && a.end.line === b.end.line && a.end.at === b.end.at;
}

/** Selects the same text again in rows drawn anew; nothing when they no longer hold it. */
export function selectAgain(root: ShadowRoot, { start, end, text }: KeptSelection): void {
  const point = ({ line, at }: End): [Node, number] | null => {
    const row = root.querySelector(`[data-content] [data-line="${String(line)}"]`);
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
 * after it drew, with where a line went when the text is another one. Off while `editing`: the editor has its own selection.
 */
export function useKeptSelection(editing: boolean): (container: HTMLElement, lineNow?: (line: number) => number) => void {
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
  return useCallback((container, lineNow) => {
    host.current = container;
    const root = container.shadowRoot;
    if (!root || !kept.current) return;
    const { start, end, text } = kept.current;
    if (lineNow) kept.current = { start: { ...start, line: lineNow(start.line) }, end: { ...end, line: lineNow(end.line) }, text };
    // Of rows that were replaced, what is left selected may be whole other ones.
    if (!same(selectionIn(root), kept.current)) selectAgain(root, kept.current);
  }, []);
}
