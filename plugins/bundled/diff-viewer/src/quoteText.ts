import type { DiffLines, DiffSelection } from "@cf/view";

/** More than this is named and not quoted: the agent reads the file itself. */
const MOST = 8000;

const lines = (start: number, end: number) => (start === end ? `${start}` : `${start}-${end}`);

/** "src/a.ts:3-4", and which side the numbers count on where it is not the new one. */
export function placeOf({ path, side, start, end, endSide = side }: DiffLines): string {
  if (side !== endSide) return `${path}, from ${side === "base" ? "old" : "new"} line ${start} to ${endSide === "base" ? "old" : "new"} line ${end}`;
  return `${path}:${lines(start, end)}${side === "base" ? " (old lines)" : ""}`;
}

/** The place, what is compared, and the lines as a patch has them. */
export function quoteLines(selected: DiffSelection, compared: string): string {
  const quote = selected.text.replace(/\n$/, "").split("\n").map((line) => `> ${line}`.trimEnd()).join("\n");
  return [`${placeOf(selected)}, in the diff of ${compared}`, ...(quote.length <= MOST ? [quote] : [])].join("\n");
}

/** "Lines 3–5 of a.ts", for the reader. Lines that begin on one side and end on the other are only counted. */
export function linesOf({ path, start, end, side, endSide = side, text }: DiffSelection): string {
  const name = path.slice(path.lastIndexOf("/") + 1);
  if (side !== endSide) return `${text.replace(/\n$/, "").split("\n").length} lines of ${name}`;
  return start === end ? `Line ${start} of ${name}` : `Lines ${start}–${end} of ${name}`;
}
