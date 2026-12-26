import { useCallback, useMemo, useRef, useState } from "react";
import { File, FileArchive, FileAudio, FileCode, FileDiff, FileImage, FileJson, FileQuestion, FileTerminal, FileText, FileVideo, FileX, Folder, TriangleAlert } from "@cf/icons";
import { Button } from "@cf/ui";
import { Code, useDraft, useFile, useFileUrl, useResource, useSharedPreference, type FileInfo, type LineRange, type ViewContext, type ViewLocation } from "@cf/view";
import { Comment } from "./comment.js";
import { ago, countLines, formatSize, hasLongLine } from "./format.js";
import { Header } from "./header.js";
import { kindIn, kindOf } from "./kinds/index.js";
import { fileIcon, fileName, shownFolder } from "./paths.js";
import { Notice, State } from "./states.js";
import { open, useAct } from "./useAct.js";
import { useNow } from "./useNow.js";

const icons = { video: FileVideo, audio: FileAudio, diff: FileDiff, image: FileImage, text: FileText, archive: FileArchive, json: FileJson, terminal: FileTerminal, code: FileCode, file: File };
/** The kinds whose source the reader chose, for every file. */
const none: Record<string, boolean> = {};

/** One file. It is drawn anew for another one. */
export function Viewer(props: { model: ViewContext; path: string; location: ViewLocation | null }) {
  // Another watch of the file, once the reader asks for it.
  const [tries, setTries] = useState(0);
  return <Watched key={tries} {...props} onRetry={() => setTries((n) => n + 1)} />;
}

function Watched({ model, path, location, onRetry }: { model: ViewContext; path: string; location: ViewLocation | null; onRetry: () => void }) {
  const { data: file, error } = useResource("file.stat", { path });
  if (!file) return error ? <CannotRead detail={error} onRetry={onRetry} /> : null;
  return <Shown model={model} path={path} location={location} file={file} error={error ?? ""} onRetry={onRetry} />;
}

function CannotRead({ detail, onRetry }: { detail: string; onRetry: () => void }) {
  return <State icon={TriangleAlert} title="Cannot read the file" detail={detail}><Button size="sm" variant="outline" onClick={onRetry}>Retry</Button></State>;
}

function Shown({ model, path, location, file, error, onRetry }: { model: ViewContext; path: string; location: ViewLocation | null; file: FileInfo; error: string; onRetry: () => void }) {
  const now = useNow();
  const named = useMemo(() => kindOf(file), [file]);
  const [wrap, setWrap] = useSharedPreference("wrap", false);
  const [sources, setSources] = useSharedPreference("source", none);
  // A line is in the source. The reader can still leave it for the kind's own look.
  const [left, setLeft] = useDraft<number | null>("leftLine", null);
  const toLine = !!location?.line && left !== location.seq && !named?.keepsLook;
  const there = file.exists && !file.dir;
  // A file of no kind is read as text. A kind may then take it by what is in it.
  const needs = !there ? null : !named || named.look && (toLine || sources[named.id]) ? "text" : named.read;
  const text = useFile(needs === "text" || needs === "end" ? { path } : null,
    { from: needs === "end" ? "end" : "start", line: location?.endLine ?? location?.line ?? 0 });
  const address = useFileUrl(needs === "address" ? { path } : null);
  const read = text.data;
  const sniffed = useMemo(() => !named && read && !read.binary ? kindIn(file, read.text) : null, [named, read, file]);
  const kind = named ?? sniffed;
  const source = !kind || !!kind.look && (toLine || !!sources[kind.id]);
  const showSource = useCallback((on: boolean) => {
    if (!kind) return;
    setLeft(location?.seq ?? null);
    setSources((all) => ({ ...all, [kind.id]: on }));
  }, [kind, location, setLeft, setSources]);

  const { act, problem, setProblem } = useAct();
  const [selected, setSelected] = useState<LineRange | null>(null);
  // Where an editor opens: at the selection, else where the reader is.
  const top = useRef(1);
  const onTop = useCallback((line: number) => { top.current = line; }, []);
  const line = () => source ? selected?.start ?? top.current : undefined;
  // A picture has no text to read again, so it is drawn anew.
  const [refreshes, setRefreshes] = useState(0);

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

  function body() {
    if (!file.exists) return <State icon={FileQuestion} title="File not found" detail={path} />;
    if (file.dir) return <State icon={Folder} title="This is a folder" detail={path} />;
    if (needs === "address" ? !address.data : !read) {
      const failed = text.error || address.error;
      return failed ? <CannotRead detail={failed} onRetry={needs === "address" ? onRetry : text.reload} /> : null;
    }
    if (read?.binary) return <State icon={FileX} title={`Binary file · ${formatSize(file.size)}`} detail={path} />;
    if (!source) return <kind.Body key={refreshes} file={file} content={content} wrap={wrap}
      onDetails={onDetails} onBroken={address.onError} onSource={onSource} onRetry={onRetry} onProblem={setProblem} onCopy={onCopy} />;
    return <Code className="code" onSelect={setSelected} onTop={onTop} name={path} text={read!.text} wrap={wrap} {...(kind?.language && { language: kind.language })}
      marked={location?.line ? { start: location.line, end: location.endLine ?? location.line } : null} {...(location?.line && { reveal: location.seq })} />;
  }

  return <main className={source || kind.fills || !there || read?.binary ? "fills" : "scrolls"}>
    <Header icon={icons[fileIcon(path, file.mime, kind?.id)]}
      name={fileName(path)} folder={shownFolder(path, model.pathInWorktree, file.outsideHome)} path={path}
      copy={whole ? () => !source && copies.current?.() || read!.text : null} look={there ? kind?.look : undefined} source={source} onSource={showSource}
      controls={!kind?.controlsBelow && controls} below={!!kind?.controlsBelow && controls}
      wrap={there && !read?.binary && (source || kind.wraps) ? wrap : null} longLine={longLine} onWrap={setWrap} onRefresh={needs === "address" ? () => setRefreshes((n) => n + 1) : text.reload}
      onEdit={file.editable ? () => void act(open.edit(path, line())) : null}
      onEditor={kind?.editor === false ? null : () => void act(open.editor(path, line()))} onFinder={() => void act(open.finder(path))} details={parts} drop={drop} />
    {problem && <Notice onDismiss={() => setProblem("")}>{problem}</Notice>}
    {there && (error || read && text.error) && <Notice>{error || text.error}</Notice>}
    {there && read && !read.binary && !whole && <Notice>
      {read.start > 0 ? `The last ${formatSize(read.end - read.start)} of ${formatSize(read.size)}` : `The first ${formatSize(read.end)} of ${formatSize(read.size)}`}
      {read.start === 0 && <Button size="xs" variant="ghost" onClick={text.more}>Show more</Button>}
    </Notice>}
    {body()}
    {source && selected && read && model.threadId && <Comment path={model.pathInWorktree ?? path} text={read.text} lines={selected} />}
  </main>;
}
