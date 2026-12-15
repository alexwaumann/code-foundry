import type { WorkerPoolManager } from "@pierre/diffs/worker";

type Row = NonNullable<ReturnType<WorkerPoolManager["getPlainFileAST"]>>["code"][number];

const isEmpty = (row: Row): boolean => (row.type === "element" ? row.children.every(isEmpty) : row.type !== "text" || row.value === "");

/**
 * Gives the empty lines among plain rows the line break that the library gives them in
 * coloured ones. Without it they are missing from a copy of the text, and a selection over
 * one is another text once the colours are there.
 */
export function breakEmptyLines(rows: readonly (Row | undefined)[]): void {
  // Those before the part that is drawn are left out of the array.
  rows.forEach((row) => {
    if (row?.type === "element" && isEmpty(row)) row.children = [{ type: "text", value: "\n" }];
  });
}
