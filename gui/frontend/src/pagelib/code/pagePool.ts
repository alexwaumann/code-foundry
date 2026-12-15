/**
 * The library's highlighter as a page uses it: one pool whose workers are slices of the page's
 * own thread (highlightSlices.ts), and one theme, whose colours are the custom properties the
 * host sets on the page's root (slotTheme.ts).
 */
import type { FileContents } from "@pierre/diffs";
import { WorkerPoolManager } from "@pierre/diffs/worker";
import { WRAP_MAX_LINE } from "@/components/code/longLines";
import { prime, SliceWorker, wanted } from "./highlightSlices";
import { SLOT_THEME } from "./slotTheme";

/** Characters in one piece of a line too long to draw whole. */
const PIECE = 1000;

type Row = NonNullable<ReturnType<WorkerPoolManager["getPlainFileAST"]>>["code"][number];

/**
 * Cuts the text of a line over WRAP_MAX_LINE into pieces. WebKit paints a run of text whole
 * however little of it shows: a line of a million characters took 70 ms for each frame of a
 * scroll sideways and 360 ms to lay out, and 16 and 10 ms in pieces it can leave out. Such a line has no colours (the
 * library gives up at 1,000 characters) and never wraps.
 */
export function cutLongLines(rows: readonly (Row | undefined)[]): void {
  for (const row of rows) {
    // The rows before the part that is drawn are left empty.
    if (row?.type !== "element") continue;
    const { children } = row;
    for (let i = 0; i < children.length; i++) {
      const child = children[i];
      if (child?.type === "element") cutLongLines([child]);
      if (child?.type !== "text" || child.value.length <= WRAP_MAX_LINE) continue;
      const pieces: typeof children = [];
      for (let from = 0; from < child.value.length; ) {
        let to = from + PIECE;
        // Not between the two halves of a character.
        if (/[\uDC00-\uDFFF]/.test(child.value.charAt(to))) to++;
        const value = child.value.slice(from, to);
        // What is out of view is not laid out either: it counts as that many characters wide.
        const style = `display:inline-block;vertical-align:top;content-visibility:auto;contain-intrinsic-size:${String(value.length)}ch 1lh`;
        pieces.push({ type: "element", tagName: "span", properties: { style }, children: [{ type: "text", value }] });
        from = to;
      }
      children.splice(i, 1, ...pieces);
      i += pieces.length - 1;
    }
  }
}

class PagePool extends WorkerPoolManager {
  override getPlainFileAST(...args: Parameters<WorkerPoolManager["getPlainFileAST"]>) {
    const drawn = super.getPlainFileAST(...args);
    if (drawn) cutLongLines(drawn.code);
    return drawn;
  }
}

// As many files highlight at once as there are workers; they share the thread's time.
export const pool = new PagePool({ workerFactory: () => new SliceWorker(cutLongLines) as unknown as Worker, poolSize: 4, totalASTLRUCacheSize: 8 }, { theme: SLOT_THEME });

let files = 0;

/** A text as the library takes it. A language it does not know draws as plain text. */
export function codeFile(name: string, contents: string, language: string | undefined): FileContents {
  return { name, contents, cacheKey: String(++files), ...(language !== undefined && { lang: language }) };
}

/** Resolves once a file is highlighted, or will not be. It must be in `wanted` until then. */
export function highlighted(file: FileContents): Promise<void> {
  return prime(pool, file);
}

export { wanted };
