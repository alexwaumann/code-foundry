import { useMemo, useRef } from "react";
import type { SupportedLanguages } from "@pierre/diffs";
import { CodeFile, type CodeFileEdit } from "@/components/code/CodeFile";
import { CodeScroll } from "@/components/code/CodeDiff";
import { isLargeFile } from "@/components/code/largeFiles";
import { useCodeFind } from "./useFileFind";
import { useKeepTopLine } from "./useKeepTopLine";
import { LINE_AT, useScrollToLine } from "./useScrollToLine";

/** Above this many lines the file lays out only its visible lines (the library's virtualizer). */
export const VIRTUALIZE_LINES = 400;
/**
 * A text file as code: line numbers, the codeView store's wrap, scrolling inside the tab.
 * `line` is marked with the library's selection (controlled, so a click does not move it)
 * and scrolled to; a long file goes through CodeScroll. `edit` is the File tab's editor.
 * `findKey`: the tab's find (FileFind.tsx); the box then takes the keyboard on a click, so
 * cmd+F knows the tab is meant (letters still reach the panel: the box is no text field).
 * `lineAt`: how far down the box the line lands (a third; the text search preview centres it).
 */
export function CodeBody({ name, text, lang, lines, line, edit, findKey, lineAt = LINE_AT }: { name: string; text: string; lang?: SupportedLanguages | undefined; lines: number; line?: number | undefined; edit?: CodeFileEdit | undefined; findKey?: string | undefined; lineAt?: number }) {
  const box = useRef<HTMLDivElement>(null);
  const virtual = lines > VIRTUALIZE_LINES;
  const selected = useMemo(() => (line ? { start: line, end: line } : null), [line]);
  useScrollToLine(box, line, virtual, lineAt);
  // A file that grows large under the reader is drawn anew (CodeFile's LargeFile).
  const large = useMemo(() => isLargeFile(text), [text]);
  useKeepTopLine(box, virtual, "line", [large, edit?.active, edit?.revision].join(":"));
  useCodeFind(findKey, box, virtual, text, edit?.active ? edit.stateKey : undefined);
  const focusable = findKey !== undefined ? -1 : undefined;
  const code = edit ? <CodeFile name={name} contents={text} lang={lang} selectedLines={selected} edit={edit} /> : <CodeFile name={name} contents={text} lang={lang} selectedLines={selected} />;
  return virtual ? (
    <div ref={box} tabIndex={focusable} className="flex min-h-0 flex-1 flex-col outline-none" data-testid="file-code" data-virtual="">
      <CodeScroll className="min-h-0 flex-1 overflow-auto">{code}</CodeScroll>
    </div>
  ) : (
    <div ref={box} tabIndex={focusable} className="min-h-0 flex-1 overflow-auto outline-none" data-testid="file-code">
      {code}
    </div>
  );
}
