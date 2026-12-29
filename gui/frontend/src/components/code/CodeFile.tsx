import { memo, useEffect, useEffectEvent, useMemo, useState, type RefObject } from "react";
import type { FileContents, SupportedLanguages } from "@pierre/diffs";
import { File, type FileOptions, type SelectedLineRange } from "@pierre/diffs/react";
import { useCodeTheme } from "@/lib/codeTheme";
import { cn } from "@/lib/utils";
import { CODE_SHADOW_CSS } from "./codeCss";
import { LargeFile } from "./LargeFile";
import { holdLargeFile, isLargeFile, largeFile, largeFileHighlighted, largeFilesReady } from "./largeFiles";
import { hasLongLine } from "./longLines";
import { useCodeHost } from "./useCodeHost";
import "./code.css";

export interface CodeFileProps {
  /** The file name (or path): the language comes from its extension. */
  name: string;
  contents: string;
  /** The language when the extension does not tell it (an SVG is XML). */
  lang?: SupportedLanguages | undefined;
  /** Long lines wrap instead of scrolling; off unless set. */
  wrap?: boolean;
  /** Line numbers in the gutter (on by default). */
  lineNumbers?: boolean;
  /** Lines to mark as selected (a File tab's line). Given, even as null, the selection is controlled: clicks do not change it. */
  selectedLines?: SelectedLineRange | null;
  className?: string;
}

/**
 * A highlighted file on @pierre/diffs with the house options: the app theme (lib/codeTheme),
 * no file header (callers draw their own outside it), line numbers on, long lines scrolled
 * unless `wrap` (never on a file with a line over WRAP_MAX_LINE). Read-only.
 * A large file shows its text first and its colours when they are ready (LargeFile.tsx).
 */
export const CodeFile = memo(function CodeFile({ name, contents, lang, wrap, lineNumbers = true, selectedLines, className }: CodeFileProps) {
  const { theme, themeType } = useCodeTheme();
  // A line too long for WebKit to wrap in time scrolls whatever the choice (longLines.ts).
  const tooLong = useMemo(() => hasLongLine(contents), [contents]);
  const overflow = wrap && !tooLong ? "wrap" : "scroll";
  const file = useMemo(() => (lang ? { name, contents, lang } : { name, contents }), [name, contents, lang]);
  const options = useMemo(
    (): FileOptions<undefined, undefined> => ({ theme, themeType, disableFileHeader: true, disableLineNumbers: !lineNumbers, overflow, unsafeCSS: CODE_SHADOW_CSS }),
    [theme, themeType, lineNumbers, overflow],
  );
  const host = useCodeHost();
  const [large, shown] = useLarge(file, host);
  const View = large ? LargeFile : File;
  return (
    <div ref={host} className={cn("cf-code-view", className)}>
      {selectedLines === undefined ? (
        <View file={shown} options={options} />
      ) : (
        <View file={shown} options={options} selectedLines={selectedLines} />
      )}
    </div>
  );
});

/**
 * Whether a file is drawn as a large one, and what to draw. Once large it stays so: the two
 * draw their rows apart, and a change starts the view over. One that grows past the limit
 * while it shows keeps its rows until the large view has the colours of the new text. It then
 * starts with them, in a box that stays as tall as it was, or the reader's place would be lost
 * between the two.
 */
function useLarge(file: FileContents, box: RefObject<HTMLDivElement | null>): [large: boolean, shown: FileContents] {
  const isLarge = useMemo(() => isLargeFile(file.contents), [file.contents]);
  const [large, setLarge] = useState(isLarge);
  const [last, setLast] = useState(file);
  // The text the large view starts with; there may be a newer one by then.
  const [start, setStart] = useState<FileContents | null>(null);
  const grown = isLarge && !large;
  if (!grown && last !== file) setLast(file);
  const now = useEffectEvent(() => largeFile(file));
  useEffect(() => {
    if (!grown) return;
    let live = true;
    const next = now();
    const release = holdLargeFile(next);
    void largeFilesReady()
      .then(() => largeFileHighlighted(next))
      .then(() => {
        if (!live) return;
        const el = box.current;
        if (el) el.style.minHeight = `${String(el.offsetHeight)}px`;
        setStart(next);
        setLarge(true);
      });
    return () => {
      live = false;
      release();
    };
  }, [grown, box]);
  useEffect(() => {
    if (!start) return;
    const done = () => {
      if (box.current) box.current.style.minHeight = "";
    };
    // The frame after the one that shows the new rows.
    let frame = requestAnimationFrame(() => {
      frame = requestAnimationFrame(() => {
        done();
        setStart(null);
      });
    });
    return () => {
      cancelAnimationFrame(frame);
      done();
    };
  }, [start, box]);
  return [large, start ?? (grown ? last : file)];
}
