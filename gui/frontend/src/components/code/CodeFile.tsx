import { memo, useCallback, useEffect, useEffectEvent, useMemo, useState, type RefObject } from "react";
import type { FileContents, SupportedLanguages } from "@pierre/diffs";
import { EditProvider, File, type EditorFactory, type FileEditChangeHandler, type FileOptions, type SelectedLineRange } from "@pierre/diffs/react";
import { createCodeEditor, editorHandle, type CodeEditor, type EditorHandle } from "@/lib/codeEditor";
import { useCodeTheme } from "@/lib/codeTheme";
import { cn } from "@/lib/utils";
import { useCodeViewStore } from "@/stores/codeView";
import { CODE_SHADOW_CSS } from "./codeCss";
import { LargeFile } from "./LargeFile";
import { holdLargeFile, isLargeFile, largeFile, largeFileHighlighted, largeFilesReady } from "./largeFiles";
import { hasLongLine } from "./longLines";
import { useCodeHost } from "./useCodeHost";
import "./code.css";

/**
 * Makes a CodeFile editable. Only the File tab passes it, always (with `active` off while
 * it views), so the tree does not change shape and the view turns into the editor in
 * place. Without it a CodeFile is read-only and the editor's code never loads.
 */
export interface CodeFileEdit {
  /** The editor is on; lib/codeEditor.ts's loadCodeEditor must have finished. */
  active: boolean;
  /** Names the draft while active: an editor coming back on this key resumes its document and undo history. */
  stateKey?: string | undefined;
  /** Goes up to start a new document: the old editor goes, the new one takes `contents`. */
  revision: number;
  /** The document changed. */
  onChange: (text: string) => void;
  /** An editor is about to open on `stateKey`. */
  onOpening: (stateKey: string) => void;
  /** The editor let go of `stateKey`: its tab left, it was turned off, or its document started over. */
  onDetached: (stateKey: string) => void;
  /** The editor is ready, after attaching to a file. */
  onReady: (editor: EditorHandle) => void;
  /** While editing, a marked line stays marked (a thread pointed at it); otherwise the only selection is the caret's. */
  mark: boolean;
}

// How many mounted views hold each draft key. Mounts come and go in one commit (StrictMode's
// second run; a tab moved to the other group, whose new editor resumes the key), so an
// editor has let go of a key only when, once the commit is over, no view holds it.
const holders = new Map<string, number>();

function hold(stateKey: string, change: 1 | -1): number {
  const n = (holders.get(stateKey) ?? 0) + change;
  if (n > 0) holders.set(stateKey, n);
  else holders.delete(stateKey);
  return n;
}

export interface CodeFileProps {
  /** The file name (or path): the language comes from its extension. */
  name: string;
  contents: string;
  /** The language when the extension does not tell it (an SVG is XML). */
  lang?: SupportedLanguages | undefined;
  /** Long lines wrap instead of scrolling; the codeView store's choice when unset. */
  wrap?: boolean;
  /** Line numbers in the gutter (on by default). */
  lineNumbers?: boolean;
  /** Lines to mark as selected (a File tab's line). Given, even as null, the selection is controlled: clicks do not change it. */
  selectedLines?: SelectedLineRange | null;
  /** The File tab's edit mode; read-only without it. */
  edit?: CodeFileEdit;
  className?: string;
}

/**
 * A highlighted file on @pierre/diffs with the house options: the app theme (lib/codeTheme),
 * no file header (callers draw their own outside it), line numbers on, wrap from the
 * codeView store (never on a file with a line over WRAP_MAX_LINE). Read-only unless given `edit`.
 * A large file shows its text first and its colours when they are ready (LargeFile.tsx).
 */
export const CodeFile = memo(function CodeFile({ name, contents, lang, wrap, lineNumbers = true, selectedLines, edit, className }: CodeFileProps) {
  const { theme, themeType } = useCodeTheme();
  const storeWrap = useCodeViewStore((s) => s.wrap);
  // A line too long for WebKit to wrap in time scrolls whatever the choice (longLines.ts).
  const tooLong = useMemo(() => hasLongLine(contents), [contents]);
  const overflow = (wrap ?? storeWrap) && !tooLong ? "wrap" : "scroll";
  const file = useMemo(() => (lang ? { name, contents, lang } : { name, contents }), [name, contents, lang]);
  const options = useMemo(
    (): FileOptions<undefined, undefined> => ({ theme, themeType, disableFileHeader: true, disableLineNumbers: !lineNumbers, overflow, unsafeCSS: CODE_SHADOW_CSS }),
    [theme, themeType, lineNumbers, overflow],
  );
  const host = useCodeHost();
  const [large, shown] = useLarge(file, edit?.active ?? false, host);
  const View = large ? LargeFile : File;
  return (
    <div ref={host} className={cn("cf-code-view", className)} data-code-editor={edit?.active ? edit.stateKey : undefined}>
      {edit ? (
        <EditableFile View={View} file={shown} options={options} selectedLines={selectedLines} edit={edit} />
      ) : selectedLines === undefined ? (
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
 * between the two. One that is being edited stays with its editor.
 */
function useLarge(file: FileContents, editing: boolean, box: RefObject<HTMLDivElement | null>): [large: boolean, shown: FileContents] {
  const isLarge = useMemo(() => isLargeFile(file.contents), [file.contents]);
  const [large, setLarge] = useState(isLarge);
  const [last, setLast] = useState(file);
  // The text the large view starts with; there may be a newer one by then.
  const [start, setStart] = useState<FileContents | null>(null);
  const grown = isLarge && !large && !editing;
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

/** The File tab's view of a file: the library's File under its editor context. */
function EditableFile({ View, file, options, selectedLines, edit }: { View: typeof LargeFile; file: { name: string; contents: string; lang?: SupportedLanguages }; options: FileOptions<undefined, undefined>; selectedLines: SelectedLineRange | null | undefined; edit: CodeFileEdit }) {
  const { active, stateKey, revision, onChange, onOpening, onDetached, onReady, mark } = edit;
  const onEditChange = useMemo<FileEditChangeHandler<undefined, undefined>>(
    () => (event) => {
      onChange(event.editor.getText());
    },
    [onChange],
  );
  const editorOptions = useMemo(
    () => ({
      onAttach: (editor: CodeEditor) => {
        onReady(editorHandle(editor));
      },
    }),
    [onReady],
  );
  const createEditor = useCallback<EditorFactory<undefined, undefined>>(
    (type, options, key) => {
      if (key !== undefined) onOpening(key);
      return createCodeEditor(type, options, key);
    },
    [onOpening],
  );
  // A passive effect: the library lets go in the commit, so its draft can be dropped by now.
  useEffect(() => {
    if (!active || stateKey === undefined) return;
    hold(stateKey, 1);
    return () => {
      hold(stateKey, -1);
      queueMicrotask(() => {
        if (!holders.has(stateKey)) onDetached(stateKey);
      });
    };
  }, [active, stateKey, onDetached]);
  return (
    <EditProvider createEditor={createEditor}>
      <View key={revision} file={file} options={options} selectedLines={active && !mark ? null : selectedLines} edit={active} editStateKey={stateKey} editorOptions={editorOptions} onEditChange={onEditChange} />
    </EditProvider>
  );
}
