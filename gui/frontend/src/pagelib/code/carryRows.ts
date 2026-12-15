/**
 * The rows of a file that changed, before it is highlighted again: those of the lines that are
 * the same keep their colours, and the lines between are plain. A comment opened above other
 * lines changes their colours too, which comes with the highlighting.
 */
import type { WorkerPoolManager } from "@pierre/diffs/worker";

/** A row as the library draws it. */
export type Row = NonNullable<ReturnType<WorkerPoolManager["getPlainFileAST"]>>["code"][number];

const linesOf = (text: string) => text.split(text.includes("\r") ? /\r\n|\r|\n/ : "\n");

function plainRow(text: string, at: number): Row {
  return {
    type: "element", tagName: "div", properties: { "data-line": at + 1, "data-line-type": "context", "data-line-index": at },
    children: [{ type: "text", value: text || "\n" }],
  };
}

/** The same row on another line. Its contents are shared, so nothing may change them. */
function movedRow(row: Row, at: number): Row {
  return row.type === "element" && row.properties["data-line-index"] !== at ? { ...row, properties: { ...row.properties, "data-line": at + 1, "data-line-index": at } } : row;
}

export function carryRows(rows: readonly Row[], before: string, after: string): Row[] {
  const from = linesOf(before);
  const to = linesOf(after);
  const shorter = Math.min(from.length, to.length);
  let head = 0;
  while (head < shorter && from[head] === to[head]) head++;
  let tail = 0;
  while (tail < shorter - head && from[from.length - 1 - tail] === to[to.length - 1 - tail]) tail++;
  const moved = to.length - from.length;
  // Between the first change and the last, a line is known by its text.
  const between = new Map<string, Row>();
  for (let at = head; at < from.length - tail; at++) {
    const row = rows[at];
    if (row) between.set(from[at] ?? "", row);
  }
  return to.map((text, at) => {
    if (at < head) return rows[at] ?? plainRow(text, at);
    const kept = at >= to.length - tail ? rows[at - moved] : between.get(text);
    return kept ? movedRow(kept, at) : plainRow(text, at);
  });
}
