import { useCallback, useEffect, useEffectEvent, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore, type RefObject } from "react";
import { DEFAULT_VIRTUAL_FILE_METRICS, DIFFS_TAG_NAME, type File as Drawing, type FileContents, type SelectedLineRange } from "@pierre/diffs";
import { EditProvider, File, Virtualizer, WorkerPoolContext, type FileEditChangeHandler, type FileOptions } from "@pierre/diffs/react";
import { hasLongLine } from "@/components/code/longLines";
import { useKeptSelection } from "@/components/code/useKeptSelection";
import { codeEditorLoaded, createCodeEditor, draftText, editMenuUndo, editorHandle, forgetDraft, loadCodeEditor, type FileEditor as Editing } from "@/lib/codeEditor";
import type { CodeEdit, CodeEditor, CodeProps } from "../Code";
import { injected } from "../bridge";
import { codeFile, coloursFrom, highlighted, pool, recolour, show, wanted } from "./pagePool";
import { movedLine, movedRange, sameLines, PLACES_KEY, savedPlace, withPlace, type LineRange } from "./place";
import { PlaceKeeper } from "./PlaceKeeper";
import { endOnPressBelow } from "./pressBelow";
import { SLOT_SHADOW_CSS, SLOT_THEME } from "./slotTheme";
import { linesOfSelection, onLineNumber } from "./textSelection";
import { useFind } from "../useFind";
import "@/components/code/code.css";
import "./code.css";

// The pool draws nothing until it is ready; the fallback shows until then.
await pool.initialize();

/** The height of a row (code.css). */
const METRICS = { ...DEFAULT_VIRTUAL_FILE_METRICS, lineHeight: 19 };
/** A file this short has all its rows drawn, so that a selection or a search can cover it. */
const WHOLE_LINES = 400;
const WHOLE = { ...METRICS, hunkLineCount: WHOLE_LINES };

function same(a: LineRange | null, b: LineRange | null): boolean {
  return a === b || (!!a && !!b && a.start === b.start && a.end === b.end);
}

const { view, sdk } = injected();

/** Another file, the same one in another language, or the file of another target is another
 * reader with its own place. Each keeps it with the target it was drawn for, also when that is
 * gone by the time it saves. */
export default function CodeBody(props: CodeProps) {
  const instance = useSyncExternalStore(sdk.observe, () => view.getSnapshot()?.instance);
  return <Reader key={[instance, props.language, props.name].join("\n")} instance={instance} {...props} />;
}

function Reader({ instance, name, text, language, wrap = false, marked = null, reveal, onSelect, onTop, edit = null, className }: CodeProps & { instance: string | undefined }) {
  const revision = edit?.revision;
  // What is shown. A text that changed takes its place at once, with the lines marked in it, in
  // the colours the last one had. While editing it is what the document started from, which a
  // new text replaces only when the document starts over (`starts`, the editor's key).
  const [shown, setShown] = useState(() => ({ file: codeFile(name, text, language), marked, reveal, revision, starts: 0 }));
  // What is being highlighted, until what is shown has colours of its own. One at a time and to
  // its end, so that a file written to faster than that still gets them.
  const [colouring, setColouring] = useState<FileContents | null>(shown.file);
  const [ready, setReady] = useState(false);
  // What the reader selected; it takes the mark's place until something else is marked.
  const [picked, setPicked] = useState<{ lines: LineRange; text: boolean } | null>(null);
  // Editing that begins or ends goes on with the same document; another revision starts over.
  const over = shown.revision !== undefined && revision !== undefined && shown.revision !== revision;
  if (edit ? over || (shown.revision === undefined && shown.file.contents !== text) : shown.file.contents !== text) {
    const next = codeFile(name, text, language);
    setShown({ file: coloursFrom(shown.file, next), marked, reveal, revision, starts: shown.starts + (over ? 1 : 0) });
    // Selected text that changed is no selection any more, but its lines stay picked.
    setPicked(picked && { lines: movedRange(shown.file.contents, text, picked.lines), text: picked.text && sameLines(shown.file.contents, text, picked.lines) });
    if (!colouring) setColouring(next);
  } else if (shown.revision !== revision) {
    setShown({ ...shown, revision, starts: shown.starts + (over ? 1 : 0) });
  } else if (!same(shown.marked, marked) || shown.reveal !== reveal) {
    setShown({ ...shown, marked, reveal });
    setPicked(null);
  }

  const { file } = shown;
  useLayoutEffect(() => show(file), [file]);
  useLayoutEffect(() => {
    if (!colouring) return;
    const leave = show(colouring);
    wanted.add(colouring);
    return () => {
      wanted.delete(colouring);
      leave();
    };
  }, [colouring]);
  const drawing = useRef<Drawing | null>(null);
  const coloured = useEffectEvent((done: FileContents) => {
    setReady(true);
    if (done !== file) {
      recolour(file, done);
      drawing.current?.rerender();
    }
    setColouring(done.contents === file.contents ? null : codeFile(name, file.contents, language));
  });
  useEffect(() => {
    if (!colouring) return;
    let live = true;
    void highlighted(colouring).then(() => { if (live) coloured(colouring); });
    return () => { live = false; };
  }, [colouring]);

  const box = useRef<HTMLDivElement>(null);
  const [keeper] = useState(() => new PlaceKeeper((place) => {
    sdk.put("draft", PLACES_KEY, withPlace(sdk.valuesOf(instance)?.draft, name, place)[PLACES_KEY], instance);
  }));
  const tellTop = useEffectEvent((line: number) => { onTop?.(line); });
  useLayoutEffect(() => keeper.onTop((line) => { tellTop(line); }), [keeper]);
  useLayoutEffect(() => {
    const root = box.current?.firstElementChild;
    if (!(root instanceof HTMLElement)) return;
    // Reachable by keyboard, which scrolls it. The library takes no attributes for its box.
    root.tabIndex = 0;
    root.setAttribute("role", "region");
    root.setAttribute("aria-label", name);
    return keeper.attach(root);
  }, [keeper, name]);
  const restore = useEffectEvent(() => {
    const place = savedPlace(sdk.valuesOf(instance)?.draft, name);
    if (place) keeper.restore(place, file.contents);
  });
  useLayoutEffect(() => { restore(); }, []);
  const line = shown.marked?.start;
  const request = shown.reveal;
  useLayoutEffect(() => {
    if (line !== undefined && request !== undefined) keeper.reveal(line, request, file.contents);
  }, [keeper, line, request, file]);

  const wraps = useMemo(() => wrap && !hasLongLine(file.contents), [wrap, file]);
  const laidOut = useRef(wraps);
  useLayoutEffect(() => {
    if (laidOut.current === wraps) return;
    laidOut.current = wraps;
    keeper.keep();
  }, [keeper, wraps]);

  const selectable = onSelect !== undefined;
  // The library takes a selected line away when it is clicked again. A click on the marked lines,
  // which are the page's and not the reader's, selects them instead.
  const markNow = useRef(shown.marked);
  useLayoutEffect(() => { markNow.current = shown.marked; });
  const pick = useCallback((range: SelectedLineRange | null) => {
    if (range) setPicked({ lines: { start: Math.min(range.start, range.end), end: Math.max(range.start, range.end) }, text: false });
    else setPicked((now) => (!now && markNow.current ? { lines: markNow.current, text: false } : null));
  }, []);
  useEffect(() => {
    if (!selectable) return;
    let had = false;
    let inside = false;
    let byNumber = false;
    const read = () => {
      const shadow = box.current?.querySelector(DIFFS_TAG_NAME)?.shadowRoot;
      return shadow ? linesOfSelection(shadow) : null;
    };
    const take = (cleared: boolean) => {
      const lines = read();
      if (lines) setPicked({ lines, text: true });
      else if (cleared) setPicked((now) => (now?.text ? null : now));
    };
    const down = (e: PointerEvent) => {
      had = read() !== null;
      inside = !!box.current && e.composedPath().includes(box.current);
      byNumber = onLineNumber(e);
    };
    // Read on release, not as the selection changes: rows scrolled out of view leave the
    // document, and the part of a selection on them with them. WebKit drops a selection that
    // is pressed on only after the release.
    const up = () => { if (!byNumber) setTimeout(() => { take(inside || had); }); };
    const key = () => { take(false); };
    document.addEventListener("pointerdown", down, true);
    document.addEventListener("pointerup", up, true);
    document.addEventListener("keyup", key, true);
    return () => {
      document.removeEventListener("pointerdown", down, true);
      document.removeEventListener("pointerup", up, true);
      document.removeEventListener("keyup", key, true);
    };
  }, [selectable]);

  const told = useRef<LineRange | null>(null);
  const tell = useEffectEvent((lines: LineRange | null) => {
    if (same(told.current, lines)) return;
    told.current = lines;
    onSelect?.(lines);
  });
  const lines = picked?.lines ?? null;
  useEffect(() => { tell(lines); }, [lines]);
  // The next file starts with nothing selected.
  useEffect(() => () => { tell(null); }, []);

  const { active, stateKey, handlers } = useEditor(box, keeper, instance, name, edit, shown.revision);
  // While editing, what the document has now.
  const now = () => (stateKey !== undefined ? draftText(stateKey) : null) ?? file.contents;
  useFind(box, {
    texts: () => now().split("\n"),
    element: (index) => keeper.row(index + 1),
    reveal: (index) => { keeper.goTo(index + 1, keeper.text ?? file.contents); },
  });

  const keepSelection = useKeptSelection(false);
  const options = useMemo((): FileOptions<undefined, undefined> => ({
    theme: SLOT_THEME, disableFileHeader: true, overflow: wraps ? "wrap" : "scroll", unsafeCSS: SLOT_SHADOW_CSS,
    onPostRender: (host, drawn) => {
      drawing.current = drawn;
      const before = keeper.text;
      keeper.drawn(drawn);
      const now = keeper.text;
      keepSelection(host, before === undefined || now === undefined || before === now ? undefined : (line) => movedLine(before, now, line));
    },
    // In the editor a press on a line's number puts the caret there.
    ...(selectable && !active && { enableLineSelection: true, onLineSelectionEnd: pick }),
  }), [wraps, keeper, keepSelection, selectable, active, pick]);
  const [metrics] = useState(() => (text.split("\n", WHOLE_LINES + 1).length <= WHOLE_LINES ? WHOLE : METRICS));
  return (
    <div ref={box} className={["cf-code-view cf-page-code", className].filter(Boolean).join(" ")} data-cf-loading={ready ? undefined : ""} data-cf-editing={active ? "" : undefined}>
      <WorkerPoolContext.Provider value={pool}>
        <EditProvider createEditor={createCodeEditor}>
          <Virtualizer>
            <File key={shown.starts} file={file} options={options} metrics={metrics} selectedLines={picked && !picked.text && !active ? picked.lines : shown.marked} edit={active} editStateKey={stateKey} {...handlers} />
          </Virtualizer>
        </EditProvider>
      </WorkerPoolContext.Provider>
    </div>
  );
}

/**
 * The editor of a Reader: on once `edit` is given and its code has loaded. The library keeps
 * each document and its undo history by `stateKey`, for as long as the page runs: a Code drawn
 * again for the same file and revision goes on with it, and another revision drops it.
 */
function useEditor(box: RefObject<HTMLDivElement | null>, keeper: PlaceKeeper, instance: string | undefined, name: string, edit: CodeEdit | null, revision: number | undefined) {
  const [loaded, setLoaded] = useState(codeEditorLoaded);
  const wanted = edit !== null;
  useEffect(() => {
    if (!wanted || loaded) return;
    let live = true;
    void loadCodeEditor().then(() => { if (live) setLoaded(true); });
    return () => { live = false; };
  }, [wanted, loaded]);
  const active = wanted && loaded && revision !== undefined;
  const stateKey = active ? [instance ?? "", name, String(revision)].join("\n") : undefined;
  const dropped = useRef<string | undefined>(undefined);
  useEffect(() => {
    if (stateKey === undefined) return;
    // The document before this one started over; it is let go once its editor has.
    const was = dropped.current;
    dropped.current = stateKey;
    if (was !== undefined && was !== stateKey) forgetDraft(was);
  }, [stateKey]);

  const editing = useRef<Editing | null>(null);
  // The library's callbacks stay the same while a page gives a new `edit` with each render.
  const latest = useRef(edit);
  useLayoutEffect(() => { latest.current = edit; });
  const handlers = useMemo(() => ({
    onEditChange: ((event) => { latest.current?.onChange(event.editor.getText()); }) satisfies FileEditChangeHandler<undefined, undefined>,
    editorOptions: {
      onAttach: (editor: Editing) => {
        editing.current = editor;
        latest.current?.ref?.(handleOf(editor, keeper));
      },
    },
  }), [keeper]);
  useEffect(() => {
    const el = box.current;
    if (!active || !el) return;
    const stop = editMenuUndo(el, () => editing.current);
    const stopBelow = endOnPressBelow(el, () => editing.current, (line) => keeper.row(line));
    // Told of the editor, it is told when it goes, also when `edit` went first.
    const told = latest.current;
    return () => {
      stop();
      stopBelow();
      editing.current = null;
      told?.ref?.(null);
    };
  }, [active, box, keeper]);
  return { active, stateKey, handlers };
}

/** What a page may do with the editor. */
function handleOf(editor: Editing, keeper: PlaceKeeper): CodeEditor {
  const handle = editorHandle(editor);
  return {
    focus: (line) => {
      if (line !== undefined) {
        const at = Math.max(0, Math.floor(line) - 1);
        handle.focus({ line: at, character: editor.getText().split("\n", at + 1)[at]?.length ?? 0 });
      } else handle.focusInPlace(handle.caret() ? null : { line: keeper.top - 1, character: 0 });
    },
  };
}
