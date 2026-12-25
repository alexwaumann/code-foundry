import { useEffect, type RefObject } from "react";
import { DEFAULT_VIRTUAL_FILE_METRICS, DIFFS_TAG_NAME } from "@pierre/diffs";

/** Where the virtualizer lays out a line it has not measured yet (its 20 px; a drawn row is code.css's 19). */
const LINE_H = DEFAULT_VIRTUAL_FILE_METRICS.lineHeight;
/** Where a File tab puts its line: a third down. */
export const LINE_AT = 1 / 3;
/** How long to wait for the library to render the line (theme and grammar load first). */
const SCROLL_WAIT_MS = 3000;

/**
 * Scrolls the line into view, `at` of the way down the box (a third by default), once the library has rendered it. A
 * virtualized file renders only what is near the viewport, so the box first jumps to where
 * the line would be with unwrapped lines, which makes the library render it, then lands on
 * the rendered row. The jump waits for the file's first rows. `row` finds the line's row, the
 * row of that number by default (a diff's is its marked one); `again` changes for each time
 * the same line is asked for once more.
 */
export function useScrollToLine(box: RefObject<HTMLDivElement | null>, line: number | undefined, virtual: boolean, at: number = LINE_AT, row?: string, again?: number) {
  const selector = row ?? `[data-line="${String(line)}"]`;
  useEffect(() => {
    const el = box.current;
    if (!el || !line) return;
    const root = virtual ? (el.firstElementChild as HTMLElement | null) : el;
    if (!root) return;
    const until = performance.now() + SCROLL_WAIT_MS;
    let jumped = false;
    let frame = 0;
    const step = () => {
      const shadow = root.querySelector(DIFFS_TAG_NAME)?.shadowRoot;
      const row = shadow?.querySelector<HTMLElement>(selector);
      if (row) {
        const top = row.getBoundingClientRect().top - root.getBoundingClientRect().top + root.scrollTop;
        // A File tab's line lands with its top a third down; another place puts the line's middle there.
        const middle = at === LINE_AT ? 0 : row.getBoundingClientRect().height / 2;
        root.scrollTop = Math.max(0, top + middle - root.clientHeight * at);
        return;
      }
      // Not before the file has rows: until its highlighter loads it is 0 px tall, and the jump would be clamped to 0.
      if (!jumped && virtual && shadow?.querySelector("[data-line]")) {
        jumped = true;
        root.scrollTop = Math.max(0, (line - 1) * LINE_H - root.clientHeight * at);
      }
      if (performance.now() < until) frame = requestAnimationFrame(step);
    };
    frame = requestAnimationFrame(step);
    return () => {
      cancelAnimationFrame(frame);
    };
  }, [box, line, virtual, at, selector, again]);
}
