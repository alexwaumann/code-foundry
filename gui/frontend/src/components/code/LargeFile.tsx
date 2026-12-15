import { useEffect, useLayoutEffect, useMemo, useState, type ComponentProps } from "react";
import type { FileContents } from "@pierre/diffs";
import { File, WorkerPoolContext, type FileOptions } from "@pierre/diffs/react";
import { draftText } from "@/lib/codeEditor";
import { SLOT_SHADOW_CSS, SLOT_THEME } from "@/pagelib/code/slotTheme";
import { useKeptSelection } from "./useKeptSelection";
import { holdLargeFile, keepRows, largeFile, largeFileHighlighted, largeFilePool } from "./largeFiles";

type Props = ComponentProps<typeof File<undefined, undefined>>;

/**
 * The library's File for a text too long to highlight in one go (largeFiles.ts): plain at
 * first, then coloured, with the window free meanwhile.
 *
 * A text that changed takes the place of the one shown once that one is highlighted, so a
 * file written to faster than that still moves on; the library keeps the old rows until the
 * new ones have their colours. The editor opens on highlighted rows only, or it would
 * highlight them itself, in one go.
 */
export function LargeFile({ file, options, edit = false, editStateKey, ...rest }: Props) {
  // An editor that comes back to its draft opens on the draft's rows.
  const wanted = (): FileContents => {
    const draft = edit && editStateKey !== undefined ? draftText(editStateKey) : null;
    return largeFile(draft === null ? file : { ...file, contents: draft });
  };
  const [shown, setShown] = useState(wanted);
  const [highlighted, setHighlighted] = useState<FileContents | null>(null);
  const [editing, setEditing] = useState(false);
  if (editing && !edit) setEditing(false);
  else if (!editing && highlighted === shown) {
    const next = wanted();
    if (next !== shown) setShown(next);
    else if (edit) setEditing(true);
  }
  useLayoutEffect(() => holdLargeFile(shown), [shown]);
  useEffect(() => {
    let live = true;
    void largeFileHighlighted(shown).then(() => {
      if (live) setHighlighted(shown);
    });
    return () => {
      live = false;
    };
  }, [shown]);
  // After the library's own layout effect, which gave the editor the rows.
  useLayoutEffect(() => {
    if (editing) keepRows(shown);
  }, [editing, shown]);
  const keepSelection = useKeptSelection(editing);
  const slotOptions = useMemo((): FileOptions<undefined, undefined> => ({ ...options, theme: SLOT_THEME, unsafeCSS: SLOT_SHADOW_CSS, onPostRender: (host) => { keepSelection(host); } }), [options, keepSelection]);
  return (
    <WorkerPoolContext.Provider value={largeFilePool()}>
      <File {...rest} file={shown} options={slotOptions} edit={edit && editing} editStateKey={editStateKey} />
    </WorkerPoolContext.Provider>
  );
}
