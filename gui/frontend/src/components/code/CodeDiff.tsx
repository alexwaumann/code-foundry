import { memo, useMemo, type ReactNode } from "react";
import { FileDiff, MultiFileDiff, PatchDiff, Virtualizer, type FileDiffContentsLoader, type FileDiffMetadata, type FileDiffOptions } from "@pierre/diffs/react";
import type { SelectedLineRange } from "@pierre/diffs";
import { useCodeTheme } from "@/lib/codeTheme";
import { cn } from "@/lib/utils";
import { useCodeViewStore, type DiffStyle } from "@/stores/codeView";
import { CODE_SHADOW_CSS } from "./codeCss";
import { useCodeHost } from "./useCodeHost";
import "./code.css";

/** One side of a diff: a file name (its extension picks the language) and its text. */
export interface CodeSide {
  name: string;
  contents: string;
}

export interface DiffSelection {
  range: SelectedLineRange | null;
  select?: ((range: SelectedLineRange | null) => void) | undefined;
}

/**
 * A unified patch for one file, or both sides' contents (a side null for an added or deleted
 * file), or a patch already parsed (a pull request's file) with what reads its sides when a
 * hunk separator is expanded.
 */
export type CodeDiffInput = { patch: string } | { oldFile: CodeSide | null; newFile: CodeSide } | { fileDiff: FileDiffMetadata; loadDiffFiles?: FileDiffContentsLoader; selection?: DiffSelection | undefined };

export type CodeDiffProps = CodeDiffInput & {
  /** The codeView store's choice when unset. */
  diffStyle?: DiffStyle;
  /** Long lines wrap instead of scrolling; the codeView store's choice when unset. */
  wrap?: boolean;
  /** Line numbers in the gutter (on by default; off for snippets whose place in the file is unknown). */
  lineNumbers?: boolean;
  className?: string;
};

type Options = FileDiffOptions<undefined, undefined>;

/** The house options every diff shares; the rest are the library's defaults (word-alt inline diff, line-info separators). */
function useDiffOptions({ diffStyle, wrap, lineNumbers = true }: Pick<CodeDiffProps, "diffStyle" | "wrap" | "lineNumbers">): Options {
  const { theme, themeType } = useCodeTheme();
  const store = useCodeViewStore((s) => s.diffStyle);
  const storeWrap = useCodeViewStore((s) => s.wrap);
  const style = diffStyle ?? store;
  const overflow = (wrap ?? storeWrap) ? "wrap" : "scroll";
  return useMemo(
    (): Options => ({
      theme,
      themeType,
      diffStyle: style,
      overflow,
      disableFileHeader: true,
      disableLineNumbers: !lineNumbers,
      diffIndicators: "bars",
      lineDiffType: "word-alt",
      unsafeCSS: CODE_SHADOW_CSS,
    }),
    [theme, themeType, style, overflow, lineNumbers],
  );
}

function PatchView({ patch, options }: { patch: string; options: Options }) {
  return <PatchDiff patch={patch} options={options} />;
}

function ParsedView({ fileDiff, loadDiffFiles, options, selection }: { fileDiff: FileDiffMetadata; loadDiffFiles?: FileDiffContentsLoader; options: Options; selection?: DiffSelection | undefined }) {
  const withLoader = useMemo((): Options => (loadDiffFiles ? { ...options, loadDiffFiles } : options), [options, loadDiffFiles]);
  const select = selection?.select;
  const interactive = useMemo((): Options => select ? { ...withLoader, enableLineSelection: true, onLineSelected: select } : withLoader, [withLoader, select]);
  return <FileDiff fileDiff={fileDiff} options={interactive} selectedLines={selection?.range} />;
}

function FilesView({ oldFile, newFile, options }: { oldFile: CodeSide | null; newFile: CodeSide; options: Options }) {
  const oldName = oldFile?.name;
  const oldContents = oldFile?.contents;
  const old = useMemo(() => (oldName === undefined || oldContents === undefined ? null : { name: oldName, contents: oldContents }), [oldName, oldContents]);
  const neu = useMemo(() => ({ name: newFile.name, contents: newFile.contents }), [newFile.name, newFile.contents]);
  return old ? <MultiFileDiff oldFile={old} newFile={neu} options={options} /> : <MultiFileDiff oldFile={null} newFile={neu} options={options} />;
}

/**
 * A diff on @pierre/diffs with the house options: the app theme (lib/codeTheme), no file
 * header (callers draw their own), bars, word-level inline changes, line numbers on,
 * unified/split and wrap from the codeView store unless a prop fixes them.
 */
export const CodeDiff = memo(function CodeDiff(props: CodeDiffProps) {
  const options = useDiffOptions(props);
  const host = useCodeHost();
  return (
    <div ref={host} className={cn("cf-code-view", props.className)}>
      {"patch" in props ? (
        <PatchView patch={props.patch} options={options} />
      ) : "fileDiff" in props ? (
        <ParsedView selection={props.selection} fileDiff={props.fileDiff} loadDiffFiles={props.loadDiffFiles} options={options} />
      ) : (
        <FilesView oldFile={props.oldFile} newFile={props.newFile} options={options} />
      )}
    </div>
  );
});

/**
 * A scroll box that renders only the visible lines of the CodeFile / CodeDiff inside it (the
 * library's own virtualizer), for code too long to lay out whole: give it a bounded height.
 */
export function CodeScroll({ children, className }: { children: ReactNode; className?: string }) {
  return <Virtualizer className={className}>{children}</Virtualizer>;
}
