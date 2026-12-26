import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { File, FileArchive, FileAudio, FileCode, FileDiff, FileImage, FileJson, FileQuestion, FileTerminal, FileText, FileVideo, FileX, Folder, TriangleAlert } from "@cf/icons";
import { Button } from "@cf/ui";
import { Code, useDraft, useFile, useFileUrl, useResource, useSharedPreference, useUnsavedText, view, type CodeEdit, type CodeEditor, type FileInfo, type FileState, type FileText as TextRead, type LineRange, type UnsavedTextState, type ViewContext, type ViewLocation } from "@cf/view";
import { canTell, factsOf, untoldNote } from "./ask.js";
import { Comment } from "./comment.js";
import { BehindBand, ConflictBand, EditButtons, EditStatus, FailedBand, RequestBand } from "./edit.js";
import { ago, countLines, formatSize, hasLongLine } from "./format.js";
import { Header } from "./header.js";
import { kindIn, kindOf, readsStart, readsStartByName } from "./kinds/index.js";
import { endsIn } from "./kinds/kind.js";
import { fileIcon, fileName, shownFolder } from "./paths.js";
import { Notice, State } from "./states.js";
import { open, useAct } from "./useAct.js";
import { useNow } from "./useNow.js";

const icons = { video: FileVideo, audio: FileAudio, diff: FileDiff, image: FileImage, text: FileText, archive: FileArchive, json: FileJson, terminal: FileTerminal, code: FileCode, file: File };
/** The kinds whose source the reader chose, for every file. */
const none: Record<string, boolean> = {};
/** An HTML page, whose Rendered is the app's own: the app shows the page in the tab in place of the view. */
const appPage = endsIn("html", "htm");
/** A save makes a file that is not there only when the text began on none, so this holds for every file. */
const CREATE = { create: true } as const;

/** One file. It is drawn anew for another one. */
export function Viewer(props: { model: ViewContext; path: string; location: ViewLocation | null }) {
  // Another watch of the file, once the reader asks for it.
  const [tries, setTries] = useState(0);
  const home = useHome(props.model.home);
  return <Watched key={tries} {...props} home={home} onRetry={() => setTries((n) => n + 1)} />;
}

/**
 * The user's home folder, which paths show as ~: the tab's, else asked once, beside the file, so
 * that it is there when the file is. Undefined until then, "" when it cannot be known.
 */
function useHome(given: string | undefined): string | undefined {
  const [asked, setAsked] = useState<string>();
  useEffect(() => {
    if (given !== undefined) return;
    let live = true;
    void view.read("file.stat", { path: "~" }).then((r) => { if (live) setAsked(r.ok ? r.data.path : ""); });
    return () => { live = false; };
  }, [given]);
  return given ?? asked;
}

interface ShownProps {
  model: ViewContext; path: string; location: ViewLocation | null; file: FileInfo; error: string; home: string; onRetry: () => void;
  /** The text from the file's start, read beside its stat; null when the file is not read so. */
  start: FileState<TextRead> | null;
}

/** The app's editor takes it: a text the user can write, or one that a thread's request lets them make. Not in a tab that waits for its thread's checkout. */
const mayEdit = (file: FileInfo, location: ViewLocation | null) => !location?.readOnlyReason && (file.editable || (!!location?.create && !file.exists && !file.dir));

function Watched({ model, path, location, home, onRetry }: { model: ViewContext; path: string; location: ViewLocation | null; home: string | undefined; onRetry: () => void }) {
  const { data: file, error } = useResource("file.stat", { path });
  // Once the editor may take the file, it keeps it: what was typed into a file that went, or
  // grew too large, can still be saved. With nothing typed, the pencil goes with `editable`.
  const [edits, setEdits] = useState(false);
  if (!edits && file && mayEdit(file, location)) setEdits(true);
  // The text from its start, which the editor and most kinds show, is asked for at once by the
  // file's name, beside the stat rather than a round trip after it. The stat decides: a file that
  // is no such text drops the read, and its watch reads again when the stat's version is another.
  const starts = edits || (file ? mayEdit(file, location) || readsStart(file) : readsStartByName(path));
  const start = useFile(starts ? { path } : null, { line: location?.endLine ?? location?.line ?? 0 });
  if (!file && error) return <CannotRead detail={error} onRetry={onRetry} />;
  // The editor's question for text Code Foundry holds goes out with the read too, by the same
  // guess: a file the stat then says is not for the editor drops it, and nothing was drawn.
  const early = !file && starts && !location?.readOnlyReason;
  const props = { model, path, location, file, error: error ?? "", home, onRetry, start: starts ? start : null };
  if (edits || early) return <Editable {...props} />;
  if (!file || home === undefined) return null;
  return <Shown {...props} file={file} home={home} edits={null} />;
}

/** What the editor has of a file: all of its text, and what the user typed in it. */
interface Edits { whole: FileState<TextRead>; typed: UnsavedTextState }

/**
 * A file the editor takes, or may: it is up before the stat says, so that it asks beside the read.
 * Code Foundry may hold text typed in it, which it opens on.
 */
function Editable({ file, home, ...props }: Omit<ShownProps, "file" | "home"> & { file: FileInfo | undefined; home: string | undefined }) {
  const target = useMemo(() => ({ path: props.path }), [props.path]);
  const own = useFile(props.start ? null : target);
  const whole = props.start ?? own;
  const typed = useUnsavedText(target, whole, CREATE);
  if (!file || home === undefined) return null;
  return <Shown {...props} file={file} home={home} edits={{ whole, typed }} />;
}

function CannotRead({ detail, onRetry }: { detail: string; onRetry: () => void }) {
  return <State icon={TriangleAlert} title="Cannot read the file" detail={detail}><Button size="sm" variant="outline" onClick={onRetry}>Retry</Button></State>;
}

function Shown({ model, path, location, file, error, home, onRetry, start, edits }: ShownProps & { edits: Edits | null }) {
  const now = useNow();
  const named = useMemo(() => kindOf(file), [file]);
  const [wrap, setWrap] = useSharedPreference("wrap", false);
  const [sources, setSources] = useSharedPreference("source", none);
  // A line is in the source. The reader can still leave it for the kind's own look.
  const [left, setLeft] = useDraft<number | null>("leftLine", null);
  const typed = edits?.typed ?? null;
  const ask = location?.ask;
  const readOnly = !!location?.readOnlyReason;
  // The hook gives no editor of what is no text to edit as a whole: a part, binary, not UTF-8.
  const typable = !!typed && !readOnly && (typed.loading || typed.edit !== null);
  // The editor is on from the pencil, a request, or text that Code Foundry holds of the file.
  // Each new reason turns it on again, and the pencil turns it off, as does a file that is no
  // text to edit any more.
  const reason = !typed || readOnly ? "" : typed.unsaved ? "unsaved" : location?.edit ? `asked ${ask?.id ?? ""}` : "";
  const [pencil, setPencil] = useState({ on: reason !== "", for: reason });
  const on = (pencil.for === reason ? pencil.on : pencil.on || reason !== "") && typable;
  if (pencil.for !== reason || pencil.on !== on) setPencil({ on, for: reason });
  const editing = on && !typed?.loading;
  // The pencil goes with the file's being editable, unless text typed in it is unsaved, it is to
  // be made, or the editor is on: it is what turns that off.
  const pencilShown = typable && (file.editable || typed.unsaved || on || !file.exists && !file.dir);
  // A file to make: nothing is there, and the text did not begin on one that went.
  const creating = editing && !file.exists && typed.conflict === null;
  const toLine = !!location?.line && left !== location.seq && !named?.keepsLook;
  const there = file.exists && !file.dir;
  // A file of no kind is read as text. A kind may then take it by what is in it.
  const needs = !there ? null : !named || named.look && (editing || toLine || sources[named.id]) ? "text" : named.read;
  // The editor's read of all of the file is the viewer's too.
  const shared = !!edits && needs === "text";
  const started = !shared && needs === "text" && start !== null;
  const own = useFile(!shared && !started && (needs === "text" || needs === "end") ? { path } : null,
    { from: needs === "end" ? "end" : "start", line: location?.endLine ?? location?.line ?? 0 });
  const text = shared ? edits.whole : started ? start : own;
  const address = useFileUrl(needs === "address" ? { path } : null);
  const read = text.data;
  const sniffed = useMemo(() => !named && read && !read.binary ? kindIn(file, read.text) : null, [named, read, file]);
  const kind = named ?? sniffed;
  // An HTML page is the app's to draw: here it is its source, and the switch's Rendered asks the
  // app for the page in this tab (file.open's look), which comes back here for Source.
  const page = appPage(file);
  const source = page || editing || !kind || !!kind.look && (toLine || !!sources[kind.id]);
  const { act, problem, setProblem } = useAct();
  const showSource = useCallback((on: boolean) => {
    if (page) {
      // The page leaves the editor too, once the app shows it.
      if (!on) void act(view.invoke("file.open", { path, look: "rendered" })).then((r) => { if (r.ok) setPencil((p) => ({ ...p, on: false })); });
      return;
    }
    if (!kind) return;
    // The look leaves the editor: one with text typed in it offers no look.
    if (editing && !on) setPencil((p) => ({ ...p, on: false }));
    setLeft(location?.seq ?? null);
    setSources((all) => ({ ...all, [kind.id]: on }));
  }, [page, act, path, kind, editing, location, setLeft, setSources]);

  const [selected, setSelected] = useState<LineRange | null>(null);
  // Where an editor opens: at the selection, else where the reader is.
  const top = useRef(1);
  const onTop = useCallback((line: number) => { top.current = line; }, []);
  const line = () => source ? selected?.start ?? top.current : undefined;
  // A picture has no text to read again, so it is drawn anew.
  const [refreshes, setRefreshes] = useState(0);

  // The editor, once it is up, and where it takes the keyboard then: the line a request points
  // at, or where the reader was.
  const editor = useRef<CodeEditor | null>(null);
  const focusAt = useRef<number | true | null>(null);
  const onEditor = useCallback((e: CodeEditor | null) => {
    editor.current = e;
    if (!e || focusAt.current === null) return;
    e.focus(focusAt.current === true ? undefined : focusAt.current);
    focusAt.current = null;
  }, []);
  // A request takes the user to its line.
  const asked = editing && location?.edit ? `${ask?.id ?? ""} ${String(location.seq)}` : "";
  const [arrived, setArrived] = useState("");
  if (asked !== arrived) {
    setArrived(asked);
    if (asked) focusAt.current = location?.line ?? true;
  }
  // What the document has now, for Copy contents.
  const doc = useRef<{ revision: number; text: string } | null>(null);
  // Save and tell wrote the file, and the thread did not hear of it: said until the user goes on.
  const [untold, setUntold] = useState("");
  const typedEdit = typed?.edit;
  const code = useMemo<CodeEdit | null>(() => typedEdit ? {
    revision: typedEdit.revision,
    onChange: (t: string) => { doc.current = { revision: typedEdit.revision, text: t }; typedEdit.onChange(t); setUntold(""); },
    ref: onEditor,
  } : null, [typedEdit, onEditor]);
  const docText = () => typed?.edit && doc.current?.revision === typed.edit.revision ? doc.current.text : typed?.text ?? "";
  // Buttons that go disabled or away under the pointer would leave the keyboard nowhere.
  const back = () => { editor.current?.focus(); };
  const onPencil = () => {
    if (!typed || typed.unsaved) return;
    if (!editing) focusAt.current = true;
    setPencil({ on: !editing, for: reason });
  };
  const tellable = editing && !!ask && canTell({ ...typed, creating }, ask, file.etag);
  const save = () => { if (typed) { setUntold(""); void typed.save().then(back); } };
  const tell = () => {
    if (!typed || !ask || !tellable) return;
    // With nothing typed, the user's save since the request is told of: it stands, told or not.
    const saved = !typed.unsaved;
    setUntold("");
    void typed.save({ tell: ask.id, ...(saved && { saved: true }) }).then((r) => {
      const why = r.ok ? r.data?.untold : saved ? r.error : undefined;
      if (why) setUntold(untoldNote(ask.threadName, why));
      back();
    });
  };
  // cmd+S, and the app's Save File while the tab is in front: Save and tell while a request stands.
  const saveKey = useRef(() => {});
  useLayoutEffect(() => { saveKey.current = ask ? tell : save; });
  useEffect(() => editing ? view.onSave?.(() => { saveKey.current(); }) : undefined, [editing]);

  const [details, setDetails] = useState({ of: "", text: "" });
  const shown = `${kind?.id ?? ""} ${file.etag ?? ""}`;
  const onDetails = useCallback((text: string) => setDetails({ of: shown, text }), [shown]);
  const whole = !!read?.whole;
  const lines = useMemo(() => read?.whole ? countLines(read.text) : "", [read]);
  const onSource = useCallback(() => showSource(true), [showSource]);
  // What the kind's own look says of the file ("3 pages", "12 rows · 3 columns"), in place of its lines.
  const content = useMemo(() => ({ text: read?.text ?? "", whole, url: address.data?.url ?? "" }), [read, whole, address.data]);
  const meta = useMemo(() => !source && kind?.meta && read ? kind.meta(content, file) : "", [source, kind, read, content, file]);
  const told = source ? "" : details.of === shown && details.text || meta;
  // The look's words, the size, then when it was saved, which says the most: the size gives way first where there is no room, then the look's words from their end.
  const said = (there && (told || (needs === "address" ? "" : String(lines)))) || "";
  const parts = useMemo(() => [...(said ? said.split(" \u00b7 ") : []), ...(there ? [formatSize(file.size), ago(file.modifiedAt, now)].filter(Boolean) : [])], [said, there, file.size, file.modifiedAt, now]);
  const drop = useMemo(() => {
    const words = said ? said.split(" \u00b7 ").length : 0;
    return [words, ...Array.from({ length: words }, (_, i) => words - 1 - i)].filter((i) => i < parts.length - 1);
  }, [said, parts.length]);
  // What Copy contents copies in a look that says, such as a table in the order shown.
  const copies = useRef<(() => string) | null>(null);
  const onCopy = useCallback((copy: (() => string) | null) => { copies.current = copy; }, []);
  const longLine = useMemo(() => !!read && hasLongLine(read.text), [read]);

  const controls = there && kind?.Controls && !source && read ? <kind.Controls file={file} content={content} /> : null;
  // The line a thread pointed at stays marked in the editor until the user changes something.
  const marks = !!location?.line && (!editing || !!ask && !typed.unsaved);

  function body() {
    if (!editing) {
      // The file's text waits for the answer on text Code Foundry holds, which went out with its
      // read: drawn first, it would be swapped for that text a moment later.
      if (edits?.typed.loading && !edits.whole.error && !text.error) return null;
      if (!file.exists) return <State icon={FileQuestion} title="File not found" detail={path} />;
      if (file.dir) return <State icon={Folder} title="This is a folder" detail={path} />;
      if (needs === "address" ? !address.data : !read) {
        const failed = text.error || address.error;
        return failed ? <CannotRead detail={failed} onRetry={needs === "address" ? onRetry : text.reload} /> : null;
      }
      if (read?.binary) return <State icon={FileX} title={`Binary file · ${formatSize(file.size)}`} detail={path} />;
      if (!source) return <kind.Body key={refreshes} file={file} content={content} wrap={wrap}
        onDetails={onDetails} onBroken={address.onError} onSource={onSource} onRetry={onRetry} onProblem={setProblem} onCopy={onCopy} />;
    }
    return <Code className="code" onSelect={editing ? undefined : setSelected} onTop={onTop} name={path} text={editing ? typed.text : read!.text} wrap={wrap}
      {...(kind?.language && { language: kind.language })} edit={editing ? code : null}
      marked={marks ? { start: location.line!, end: location.endLine ?? location.line! } : null} {...(location?.line && { reveal: location.seq })} />;
  }

  return <main className={editing || source || kind.fills || !there || read?.binary ? "fills" : "scrolls"}>
    <Header icon={icons[fileIcon(path, file.mime, kind?.id)]}
      name={fileName(path)} folder={shownFolder(path, model.pathInWorktree, file.outsideHome, home)} path={path}
      copy={editing && !creating ? docText : whole && !creating ? () => !source && copies.current?.() || read!.text : null}
      look={there && !typed?.unsaved && !creating ? page ? "Rendered" : kind?.look : undefined} source={source} onSource={showSource}
      controls={!kind?.controlsBelow && controls} below={!!kind?.controlsBelow && controls}
      wrap={editing || there && !read?.binary && (source || kind.wraps) ? wrap : null} longLine={longLine} onWrap={setWrap} onRefresh={needs === "address" ? () => setRefreshes((n) => n + 1) : text.reload}
      edit={pencilShown && !creating ? { on: editing, unsaved: typed.unsaved, onClick: onPencil } : null}
      status={editing && <EditStatus unsaved={typed.unsaved} creating={creating} />}
      actions={editing && <EditButtons unsaved={typed.unsaved} gone={typed.conflict === "deleted"} busy={typed.busy} chord={!ask} onSave={save}
        onDiscard={() => { setUntold(""); void typed.discard().then(back); }} />}
      onEditor={kind?.editor === false ? null : () => void act(open.editor(path, line()))} onFinder={() => void act(open.finder(path))} details={parts} drop={drop} />
    {readOnly && <Notice>{location.readOnlyReason}</Notice>}
    {editing && ask && <RequestBand ask={ask} facts={factsOf(file, home)} canTell={tellable} onTell={tell}
      onDismiss={() => { view.setLocation?.({ ask: null }); back(); }} />}
    {editing && typed.behind && <BehindBand busy={typed.busy} onTake={() => { void typed.takeNewer().then(back); }} onKeep={() => { void typed.keepMine().then(back); }} />}
    {editing && typed.conflict && <ConflictBand conflict={typed.conflict} busy={typed.busy}
      onReload={() => { void typed.discard().then(back); }} onOverwrite={() => { void typed.overwrite().then(back); }} />}
    {editing && (typed.failure || untold) && <FailedBand message={typed.failure || untold} />}
    {problem && <Notice onDismiss={() => setProblem("")}>{problem}</Notice>}
    {there && (error || read && text.error) && <Notice>{error || text.error}</Notice>}
    {!editing && there && read && !read.binary && !whole && <Notice>
      {read.start > 0 ? `The last ${formatSize(read.end - read.start)} of ${formatSize(read.size)}` : `The first ${formatSize(read.end)} of ${formatSize(read.size)}`}
      {read.start === 0 && <Button size="xs" variant="ghost" onClick={text.more}>Show more</Button>}
    </Notice>}
    {body()}
    {!editing && source && selected && read && model.threadId && <Comment path={model.pathInWorktree ?? path} text={read.text} lines={selected} />}
  </main>;
}
