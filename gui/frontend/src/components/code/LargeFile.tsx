import { useEffect, useEffectEvent, useInsertionEffect, useLayoutEffect, useMemo, useRef, useState, type ComponentProps } from "react";
import type { FileContents } from "@pierre/diffs";
import { File, WorkerPoolContext, type FileOptions } from "@pierre/diffs/react";
import { draftText } from "@/lib/codeEditor";
import { SLOT_SHADOW_CSS, SLOT_THEME } from "@/pagelib/code/slotTheme";
import { useKeptSelection } from "./useKeptSelection";
import { useKeptSideways } from "./useKeptSideways";
import { colourRows, finishedRows, holdLargeFile, keepRows, largeFile, largeFileHighlighted, largeFilePool, largeFilesReady, ownRows, type Rows } from "./largeFiles";

type Props = ComponentProps<typeof File<undefined, undefined>>;
type Options = FileOptions<undefined, undefined>;
type View = Parameters<NonNullable<Options["onPostRender"]>>[1];

/**
 * The library's File for a text too long to highlight in one go (largeFiles.ts): plain at
 * first, then coloured, with the window free meanwhile.
 *
 * A text that changed shows at once, its unchanged lines in the colours they had. The editor
 * does not wait either: it opens on the rows there are. In both the final colours go into
 * those rows, so nothing but colour changes when they come.
 */
export function LargeFile({ file, options, edit = false, editStateKey, ...rest }: Props) {
  // An editor that comes back to its draft opens on the draft's rows.
  const wanted = (): FileContents => {
    const draft = edit && editStateKey !== undefined ? draftText(editStateKey) : null;
    return largeFile(draft === null ? file : { ...file, contents: draft });
  };
  const [shown, setShown] = useState(wanted);
  // What is being highlighted, until what is shown has its colours. One at a time and to its
  // end, so that a file written to faster than that still gets them.
  const [colouring, setColouring] = useState<FileContents | null>(shown);
  const [ready, setReady] = useState(() => largeFilePool().isInitialized());
  const [editing, setEditing] = useState(false);
  if (editing && !edit) setEditing(false);
  else if (!editing) {
    const next = wanted();
    if (next !== shown) {
      setShown(next);
      if (!colouring) setColouring(next);
    } else if (edit && ready) setEditing(true);
  }
  useLayoutEffect(() => holdLargeFile(shown), [shown]);
  useLayoutEffect(() => (colouring ? holdLargeFile(colouring) : undefined), [colouring]);
  useEffect(() => {
    if (ready) return;
    let live = true;
    void largeFilesReady().then(() => {
      if (live) setReady(true);
    });
    return () => {
      live = false;
    };
  }, [ready]);

  const view = useRef<View | null>(null);
  // The rows on screen, when they are not the pool's.
  const own = useRef<{ file: FileContents; rows: Rows } | null>(null);
  const last = useRef({ shown, editing });
  // The library's layout effect draws the rows and gives them to the editor: they are lent
  // before it, and the loan ends after it.
  useInsertionEffect(() => {
    const before = last.current;
    last.current = { shown, editing };
    if (finishedRows(shown) || own.current?.file === shown) return;
    const rows = own.current?.rows ?? finishedRows(before.shown);
    own.current = null;
    // Rows the editor leaves behind are the library's to keep until there are new ones.
    if (before.editing || (!rows && !editing)) return;
    own.current = { file: shown, rows: ownRows(shown, rows && { rows, contents: before.shown.contents }) };
    largeFilePool().lend(shown, own.current.rows);
  }, [editing, shown]);
  useLayoutEffect(() => {
    largeFilePool().endLoan(shown);
    if (editing) keepRows(shown);
  }, [editing, shown]);

  const composing = useRef(false);
  useEffect(() => {
    if (!editing) return;
    const note = (e: Event) => {
      composing.current = e.type === "compositionstart";
    };
    document.addEventListener("compositionstart", note);
    document.addEventListener("compositionend", note);
    return () => {
      composing.current = false;
      document.removeEventListener("compositionstart", note);
      document.removeEventListener("compositionend", note);
    };
  }, [editing]);
  const coloured = useEffectEvent((done: FileContents) => {
    const rows = finishedRows(done);
    if (rows && own.current) colourRows(own.current.rows, shown, done);
    else if (rows && done !== shown && !last.current.editing) {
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
    void largeFileHighlighted(colouring).then(() => {
      // An input method is in the middle of a word, in one of the rows.
      if (composing.current) document.addEventListener("compositionend", done, { once: true });
      else done();
    });
    return () => {
      live = false;
    };
  }, [colouring]);

  const keepSelection = useKeptSelection(editing);
  const keepSideways = useKeptSideways();
  const slotOptions = useMemo(
    (): Options => ({
      ...options,
      theme: SLOT_THEME,
      unsafeCSS: SLOT_SHADOW_CSS,
      // Another one for the editor: the library draws again only when an option changed, and
      // the editor takes the rows that were drawn last.
      onPostRender: (container, drawn) => {
        view.current = drawn;
        if (own.current) largeFilePool().endLoan(own.current.file);
        keepSideways(container);
        if (!editing) keepSelection(container);
      },
    }),
    [options, keepSelection, keepSideways, editing],
  );
  return (
    <WorkerPoolContext.Provider value={largeFilePool()}>
      <File {...rest} file={shown} options={slotOptions} edit={edit && editing} editStateKey={editStateKey} />
    </WorkerPoolContext.Provider>
  );
}
