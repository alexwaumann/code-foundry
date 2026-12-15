import { memo, useInsertionEffect, useMemo, useRef, type ReactNode } from "react";
import { FileDiff, Virtualizer, WorkerPoolContext, type FileDiffContentsLoader, type FileDiffMetadata, type FileDiffOptions } from "@pierre/diffs/react";
import type { DiffHunksRenderer, SelectedLineRange } from "@pierre/diffs";
import { useCodeTheme } from "@/lib/codeTheme";
import { cn } from "@/lib/utils";
import { SLOT_SHADOW_CSS, SLOT_THEME } from "@/pagelib/code/slotTheme";
import { useCodeViewStore, type DiffStyle } from "@/stores/codeView";
import { diffPool } from "./diffs";
import { useCodeHost } from "./useCodeHost";
import { useKeptSelection } from "./useKeptSelection";
import { useKeptSideways } from "./useKeptSideways";
import "./code.css";

export interface DiffSelection {
  range: SelectedLineRange | null;
  select?: ((range: SelectedLineRange | null) => void) | undefined;
}

export interface CodeDiffInput {
  /** With a `cacheKey` of its own (diffKey). */
  fileDiff: FileDiffMetadata;
  /** Reads a patch's whole files when a hunk separator is expanded. */
  loadDiffFiles?: FileDiffContentsLoader | undefined;
  selection?: DiffSelection | undefined;
}

export interface CodeDiffProps extends CodeDiffInput {
  /** The codeView store's choice when unset. */
  diffStyle?: DiffStyle;
  /** Long lines wrap instead of scrolling; the codeView store's choice when unset. */
  wrap?: boolean;
  /** Line numbers in the gutter (on by default; off for snippets whose place in the file is unknown). */
  lineNumbers?: boolean;
  className?: string;
}

type Options = FileDiffOptions<undefined, undefined>;

/** The house options every diff shares; the rest are the library's defaults (word-alt inline diff, line-info separators). */
function useDiffOptions({ diffStyle, wrap, lineNumbers = true, loadDiffFiles, selection }: CodeDiffProps, onPostRender: NonNullable<Options["onPostRender"]>): Options {
  const { themeType } = useCodeTheme();
  const store = useCodeViewStore((s) => s.diffStyle);
  const storeWrap = useCodeViewStore((s) => s.wrap);
  const style = diffStyle ?? store;
  const overflow = (wrap ?? storeWrap) ? "wrap" : "scroll";
  const select = selection?.select;
  return useMemo(
    (): Options => ({
      theme: SLOT_THEME,
      themeType,
      diffStyle: style,
      overflow,
      disableFileHeader: true,
      disableLineNumbers: !lineNumbers,
      diffIndicators: "bars",
      lineDiffType: "word-alt",
      unsafeCSS: SLOT_SHADOW_CSS,
      onPostRender,
      ...(loadDiffFiles && { loadDiffFiles }),
      ...(select && { enableLineSelection: true, onLineSelected: select }),
    }),
    [themeType, style, overflow, lineNumbers, loadDiffFiles, select, onPostRender],
  );
}

/**
 * A diff on @pierre/diffs with the house options: the app theme (pagelib/code/slotTheme), no
 * file header (callers draw their own), bars, word-level inline changes, line numbers on,
 * unified/split and wrap from the codeView store unless a prop fixes them. One too large to
 * highlight in one go shows its text first and its colours when they are ready
 * (pagelib/code/diffPool.ts).
 */
export const CodeDiff = memo(function CodeDiff(props: CodeDiffProps) {
  const { fileDiff, selection, className } = props;
  const keepSelection = useKeptSelection(false);
  const keepSideways = useKeptSideways();
  const drawn = useRef<{ fileDiff: FileDiffMetadata; renderer: DiffHunksRenderer } | null>(null);
  const onPostRender = useMemo<NonNullable<Options["onPostRender"]>>(
    () => (container, view) => {
      // Not in its types.
      const { hunksRenderer: renderer, fileDiff } = view as unknown as { hunksRenderer: DiffHunksRenderer; fileDiff: FileDiffMetadata };
      drawn.current = { fileDiff, renderer };
      keepSideways(container);
      keepSelection(container);
    },
    [keepSideways, keepSelection],
  );
  // A diff that changed shows at once. The library would keep the one before it on screen
  // until this one is highlighted, unless it has nothing highlighted to keep. This runs before
  // the layout effect in which it draws.
  useInsertionEffect(() => {
    const before = drawn.current;
    if (!before || before.fileDiff === fileDiff) return;
    diffPool().carryColours(before.fileDiff, fileDiff);
    before.renderer.clearRenderCache();
  }, [fileDiff]);
  const options = useDiffOptions(props, onPostRender);
  const host = useCodeHost();
  return (
    <div ref={host} className={cn("cf-code-view", className)}>
      <WorkerPoolContext.Provider value={diffPool()}>
        <FileDiff fileDiff={fileDiff} options={options} selectedLines={selection?.range} />
      </WorkerPoolContext.Provider>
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
