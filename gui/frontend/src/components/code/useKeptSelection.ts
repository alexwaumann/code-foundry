import { useCallback, useEffect, useRef } from "react";
import { composedRange, partAt } from "@/pagelib/code/textSelection";

/**
 * An end of a selection: a character of a row, both as they are however the row is coloured.
 * A row is known by its column (a split diff has two) and its index there, since a diff's line
 * numbers repeat. A file has one column, and its rows are its lines, from 0. A drag can also end
 * over the line numbers beside the rows, or over the bar of lines that are left out.
 */
interface End {
  column: number;
  part: "line" | "number" | "bar";
  /** A bar's is its place among the bars. */
  row: string;
  at: number;
}

export interface KeptSelection {
  start: End;
  end: End;
  text: string;
  /** Made from its end to its start, which is where it goes on from. */
  backward: boolean;
}

const sameEnd = (a: End, b: End) => a.column === b.column && a.part === b.part && a.row === b.row && a.at === b.at;

const columnsOf = (root: ShadowRoot) => [...root.querySelectorAll("[data-content], [data-gutter]")];
const barsOf = (column: Element | undefined) => [...(column?.querySelectorAll("[data-separator]") ?? [])];

/**
 * The text selected in the code's rows, or the point where the mouse went down; null with
 * neither. `before` is what was selected until now: WebKit tells no direction for a selection
 * made with the mouse, but the end that stays where it was is the one it began at.
 */
export function selectionIn(root: ShadowRoot, before: KeptSelection | null): KeptSelection | null {
  const range = composedRange(root);
  if (!range) return null;
  const end = (node: Node, offset: number): End | null => {
    const row = partAt(root, node, offset);
    if (!row) return null;
    const upTo = document.createRange();
    upTo.setStart(row, 0);
    // A point on the rows' own element is where a row starts.
    if (row.contains(node)) upTo.setEnd(node, offset);
    const columns = columnsOf(root);
    const column = columns.findIndex((column) => column.contains(row));
    const part = row.dataset.line !== undefined ? "line" : row.dataset.separator === undefined ? "number" : "bar";
    return { column, part, row: part === "bar" ? String(barsOf(columns[column]).indexOf(row)) : row.dataset.lineIndex ?? "", at: upTo.toString().length };
  };
  const start = end(range.startContainer, range.startOffset);
  const last = end(range.endContainer, range.endOffset);
  if (!start || !last) return null;
  const direction = document.getSelection()?.direction;
  const began = before && (before.backward ? before.end : before.start);
  const backward = direction === "backward" || (direction !== "forward" && began !== null && sameEnd(last, began) && !sameEnd(start, began));
  return { start, end: last, text: String(document.getSelection()), backward };
}

/** Selects the same text again in rows drawn anew; nothing when they no longer hold it. */
export function selectAgain(root: ShadowRoot, { start, end, text, backward }: KeptSelection): void {
  const columns = columnsOf(root);
  const point = ({ column, part, row: index, at }: End): [Node, number] | null => {
    const row = part === "bar" ? barsOf(columns[column])[Number(index)] : columns[column]?.querySelector(`${part === "line" ? "[data-line]" : "[data-column-number]"}[data-line-index="${index}"]`);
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
  if (backward) selection.setBaseAndExtent(...to, ...from);
  else selection.setBaseAndExtent(...from, ...to);
  if (String(selection) !== text) selection.removeAllRanges();
}

/**
 * Keeps the text selected in a code view when the library draws its rows anew: a large file's or
 * diff's colours arrive while the reader may have selected some of it. Give the result to the library
 * after it drew, with where a line went when the text is another one. Several boxes can be given
 * to one result, each with what it shows (`of`), since the library uses a box again for another
 * file. Off while `editing`: the editor has its own selection.
 */
export function useKeptSelection(editing: boolean): (container: HTMLElement, lineNow?: (line: number) => number, of?: string) => void {
  const boxes = useRef(new Map<HTMLElement, string>());
  const kept = useRef<{ box: HTMLElement; selection: KeptSelection } | null>(null);
  useEffect(() => {
    if (editing) return;
    // Sent after the script that changed the selection, so rows replaced in one have not cleared it yet.
    const note = () => {
      const before = kept.current;
      kept.current = null;
      for (const box of boxes.current.keys()) {
        const selection = box.shadowRoot && selectionIn(box.shadowRoot, before?.box === box ? before.selection : null);
        if (!selection) continue;
        kept.current = { box, selection };
        return;
      }
    };
    document.addEventListener("selectionchange", note);
    return () => {
      document.removeEventListener("selectionchange", note);
      kept.current = null;
    };
  }, [editing]);
  return useCallback((container, lineNow, of = "") => {
    const same = boxes.current.get(container) === of;
    if (!same) {
      for (const box of boxes.current.keys()) if (!box.isConnected) boxes.current.delete(box);
      boxes.current.set(container, of);
    }
    const root = container.shadowRoot;
    const was = kept.current;
    if (!root || was?.box !== container) return;
    if (!same) {
      kept.current = null;
      return;
    }
    let { selection } = was;
    if (lineNow) {
      const moved = (end: End): End => (end.part === "bar" ? end : { ...end, row: String(lineNow(Number(end.row) + 1) - 1) });
      selection = { ...selection, start: moved(selection.start), end: moved(selection.end) };
      kept.current = { box: container, selection };
    }
    // Of rows that were replaced, what is left selected may be whole other ones.
    const left = selectionIn(root, selection);
    if (!left || !sameEnd(left.start, selection.start) || !sameEnd(left.end, selection.end)) selectAgain(root, selection);
  }, []);
}
