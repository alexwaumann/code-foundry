import { useMemo, useRef } from "react";
import type { SelectedLineRange } from "@pierre/diffs";
import { CodeDiff, CodeScroll, type CodeDiffInput } from "@/components/code/CodeDiff";
import { VIRTUALIZE_LINES } from "@/components/files/CodeBody";
import { useKeepTopLine } from "@/components/files/useKeepTopLine";
import { LINE_AT, useScrollToLine } from "@/components/files/useScrollToLine";
import { lineShown } from "@/lib/changes";
import type { DiffMark } from "@/surfaces/diffTarget";

/** A mark as the library's selection: the base's lines are its deletions, the head's its additions. */
function markRange(m: DiffMark): SelectedLineRange {
  const side = m.side === "base" ? "deletions" : "additions";
  return { start: m.line, end: m.endLine ?? m.line, side, endSide: side };
}

/**
 * One file's diff, in its scroller.
 * Past VIRTUALIZE_LINES rows (`lines`) only what shows is laid out. Its top row stays across a
 * change of its width (a zoom, a resize of the pane), as the File tab's top line does
 * (components/files/useKeepTopLine.ts).
 */
export function DiffCode({ input, lines, mark, seq }: { input: CodeDiffInput; lines: number; mark?: DiffMark | undefined; seq?: number | undefined }) {
  const box = useRef<HTMLDivElement>(null);
  const virtual = lines > VIRTUALIZE_LINES;
  useKeepTopLine(box, virtual, "index");
  const { endLine = 0, side = "head" } = mark ?? {};
  // A line that the diff does not show is not marked, and nothing scrolls to it.
  const line = mark && lineShown(input.fileDiff.hunks, mark.line, side) ? mark.line : 0;
  const marked = useMemo(() => (line ? { range: markRange({ line, endLine, side }) } : undefined), [line, endLine, side]);
  // The marked line lands a third down, as a File tab's.
  useScrollToLine(box, line || undefined, virtual, LINE_AT, "[data-selected-line]", seq);
  const selection = input.selection ?? marked;
  const diff = <CodeDiff selection={selection} fileDiff={input.fileDiff} loadDiffFiles={input.loadDiffFiles} />;
  return virtual ? (
    <div ref={box} className="flex min-h-0 flex-1 flex-col" data-testid="diff-code" data-virtual="">
      <CodeScroll className="min-h-0 flex-1 overflow-auto">{diff}</CodeScroll>
    </div>
  ) : (
    <div ref={box} className="min-h-0 flex-1 overflow-auto" data-testid="diff-code">
      {diff}
    </div>
  );
}
