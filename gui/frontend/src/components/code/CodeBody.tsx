import { useMemo, useRef } from "react";
import type { SupportedLanguages } from "@pierre/diffs";
import { CodeFile } from "./CodeFile";
import { CodeScroll } from "./CodeDiff";
import { isLargeFile } from "./largeFiles";
import { useKeepTopLine } from "./useKeepTopLine";
import { LINE_AT, useScrollToLine } from "./useScrollToLine";

/** Above this many lines the file lays out only its visible lines (the library's virtualizer). */
export const VIRTUALIZE_LINES = 400;
/**
 * A text file as code: line numbers, long lines scrolled, scrolling inside its box. `line`
 * is marked with the library's selection (controlled, so a click does not move it) and scrolled to;
 * a long file goes through CodeScroll. `lineAt`: how far down the box the line lands (a third; the
 * text search preview centres it).
 */
export function CodeBody({ name, text, lang, lines, line, lineAt = LINE_AT }: { name: string; text: string; lang?: SupportedLanguages | undefined; lines: number; line?: number | undefined; lineAt?: number }) {
  const box = useRef<HTMLDivElement>(null);
  const virtual = lines > VIRTUALIZE_LINES;
  const selected = useMemo(() => (line ? { start: line, end: line } : null), [line]);
  useScrollToLine(box, line, virtual, lineAt);
  // A file that grows large under the reader is drawn anew (CodeFile's LargeFile).
  const large = useMemo(() => isLargeFile(text), [text]);
  useKeepTopLine(box, virtual, "line", String(large));
  const code = <CodeFile name={name} contents={text} lang={lang} selectedLines={selected} />;
  return virtual ? (
    <div ref={box} className="flex min-h-0 flex-1 flex-col outline-none" data-testid="file-code" data-virtual="">
      <CodeScroll className="min-h-0 flex-1 overflow-auto">{code}</CodeScroll>
    </div>
  ) : (
    <div ref={box} className="min-h-0 flex-1 overflow-auto outline-none" data-testid="file-code">
      {code}
    </div>
  );
}
