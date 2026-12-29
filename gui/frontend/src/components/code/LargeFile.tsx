import { useEffect, useEffectEvent, useInsertionEffect, useLayoutEffect, useMemo, useRef, useState, type ComponentProps } from "react";
import type { FileContents } from "@pierre/diffs";
import { File, WorkerPoolContext, type FileOptions } from "@pierre/diffs/react";
import { SLOT_SHADOW_CSS, SLOT_THEME } from "@/pagelib/code/slotTheme";
import { useKeptSelection } from "./useKeptSelection";
import { useKeptSideways } from "./useKeptSideways";
import { colourRows, finishedRows, holdLargeFile, largeFile, largeFileHighlighted, largeFilePool, ownRows, type Rows } from "./largeFiles";

type Props = ComponentProps<typeof File<undefined, undefined>>;
type Options = FileOptions<undefined, undefined>;
type View = Parameters<NonNullable<Options["onPostRender"]>>[1];

/**
 * The library's File for a text too long to highlight in one go (largeFiles.ts): plain at
 * first, then coloured, with the window free meanwhile.
 *
 * A text that changed shows at once, its unchanged lines in the colours they had, and the final
 * colours go into those rows, so nothing but colour changes when they come.
 */
export function LargeFile({ file, options, ...rest }: Props) {
  const [shown, setShown] = useState(() => largeFile(file));
  // What is being highlighted, until what is shown has its colours. One at a time and to its
  // end, so that a file written to faster than that still gets them.
  const [colouring, setColouring] = useState<FileContents | null>(shown);
  const next = largeFile(file);
  if (next !== shown) {
    setShown(next);
    if (!colouring) setColouring(next);
  }
  useLayoutEffect(() => holdLargeFile(shown), [shown]);
  useLayoutEffect(() => (colouring ? holdLargeFile(colouring) : undefined), [colouring]);

  const view = useRef<View | null>(null);
  // The rows on screen, when they are not the pool's.
  const own = useRef<{ file: FileContents; rows: Rows } | null>(null);
  const last = useRef(shown);
  // The library's layout effect draws the rows: they are lent before it, and the loan ends after it.
  useInsertionEffect(() => {
    const before = last.current;
    last.current = shown;
    if (finishedRows(shown) || own.current?.file === shown) return;
    const rows = own.current?.rows ?? finishedRows(before);
    own.current = null;
    if (!rows) return;
    own.current = { file: shown, rows: ownRows(shown, { rows, contents: before.contents }) };
    largeFilePool().lend(shown, own.current.rows);
  }, [shown]);
  useLayoutEffect(() => {
    largeFilePool().endLoan(shown);
  }, [shown]);

  const coloured = useEffectEvent((done: FileContents) => {
    const rows = finishedRows(done);
    if (rows && own.current) colourRows(own.current.rows, shown, done);
    else if (rows && done !== shown) {
      // It changed before it had any.
      own.current = { file: shown, rows: ownRows(shown, { rows, contents: done.contents }) };
      largeFilePool().lend(shown, own.current.rows);
    }
    view.current?.rerender();
    setColouring(done === shown ? null : shown);
  });
  useEffect(() => {
    if (!colouring) return;
    let live = true;
    const done = () => {
      if (live) coloured(colouring);
    };
    void largeFileHighlighted(colouring).then(done);
    return () => {
      live = false;
    };
  }, [colouring]);

  const keepSelection = useKeptSelection(false);
  const keepSideways = useKeptSideways();
  const slotOptions = useMemo(
    (): Options => ({
      ...options,
      theme: SLOT_THEME,
      unsafeCSS: SLOT_SHADOW_CSS,
      onPostRender: (container, drawn) => {
        view.current = drawn;
        if (own.current) largeFilePool().endLoan(own.current.file);
        keepSideways(container);
        keepSelection(container);
      },
    }),
    [options, keepSelection, keepSideways],
  );
  return (
    <WorkerPoolContext.Provider value={largeFilePool()}>
      <File {...rest} file={shown} options={slotOptions} />
    </WorkerPoolContext.Provider>
  );
}
