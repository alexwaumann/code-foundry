import { useEffect, useMemo, useRef, useState } from "react";
import { ArrowLeft, ChevronRight, FileDiff, Search } from "@cf/icons";
import { parsePatch, readPullRequestDiff, readPullRequestFile, useDraft, usePreference, useView, VirtualList,
  type PullRequestRevision, type PatchFile } from "@cf/view";
import { Empty } from "./common.js";
import { contextLines, matchingFiles, patchRows, type PatchRow, type Location } from "./patch.js";

type Diff = (path?: string) => void;
const labels = { modified: "Modified", added: "Added", deleted: "Deleted", renamed: "Renamed" };
const message = (error: unknown) => error instanceof Error ? error.message : String(error);
const pageSize = 2000;

function Stats({ file }: { file: PatchFile }) {
  return <span className="changes">
    {file.binary ? "Binary" : <><span className="success">+{file.added}</span><span className="error">−{file.deleted}</span></>}
  </span>;
}

function Line({ row, split }: { row: PatchRow; split: boolean }) {
  if (row.heading) return <div className="hunk">{row.heading}</div>;
  const old = row.before !== undefined;
  const next = row.after !== undefined;
  const before = old && !row.context ? "deletion" : "";
  const after = next && !row.context ? "addition" : "";
  const mark = (text: string | undefined, prefix: string) => text === undefined ? null :
    <code>{prefix}{text.replace(/\r?\n$/, "")}{!text.endsWith("\n") && <span className="muted"> (no final newline)</span>}</code>;
  if (split) return <div className="split-line">
    <div className={"code-line " + before}><span>{row.old}</span>{mark(row.before, before ? "− " : "  ")}</div>
    <div className={"code-line " + after}><span>{row.next}</span>{mark(row.after, after ? "+ " : "  ")}</div>
  </div>;
  return <div className={"code-line " + (before || after)}>
    <span>{row.old}</span><span>{row.next}</span>{mark(row.before ?? row.after, before ? "− " : after ? "+ " : "  ")}
  </div>;
}

function Patch({ file, target, truncated, diff, back, location }: {
  location: Location | undefined;
  file: PatchFile; target: PullRequestRevision; truncated: boolean; diff: Diff; back: () => void;
}) {
  const [split, setSplit] = usePreference("split", false);
  const [head, setHead] = useState<string[]>();
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const marker = useRef<HTMLDivElement>(null);
  const top = useRef<HTMLDivElement>(null);
  function jump(offset: number) {
    setPage(offset);
    top.current?.scrollIntoView({ block: "start" });
  }
  const controller = useRef<AbortController | null>(null);
  useEffect(() => () => controller.current?.abort(), []);
  const granted = useView()?.reads.includes("pr.file");
  const rows = useMemo(() => patchRows(file, split, head), [file, split, head]);
  const index = location ? rows.locate(location) : -1;
  const [page, setPage] = useState(() => index < 0 ? 0 : Math.floor(index / pageSize) * pageSize);
  useEffect(() => {
    if (!location) return;
    const el = marker.current ?? top.current;
    el?.focus({ preventScroll: true });
    el?.scrollIntoView({ block: "center" });
  }, [location]);
  const keys = useMemo(() => Array.from({ length: Math.min(pageSize, rows.count - page) }, (_, i) => String(page+i)), [rows, page]);

  async function expand() {
    if (busy) return;
    setError("");
    if (head) { setHead(undefined); setPage(0); return; }
    const request = new AbortController();
    controller.current = request;
    setBusy(true);
    try {
      const result = await readPullRequestFile({ ...target, path: file.path }, request.signal);
      if (!request.signal.aborted) { setHead(contextLines(file, result)); setPage(0); }
    } catch (e) {
      if (!request.signal.aborted) setError(message(e));
    } finally {
      if (!request.signal.aborted) setBusy(false);
    }
  }

  return <>
    <div className="tools">
      <button className="control" onClick={back}><ArrowLeft />Files</button>
      <button className="control push" onClick={() => diff(file.path)}><FileDiff />Open diff</button>
    </div>
    <div className="file-name">
      <strong>{file.path}</strong><Stats file={file} />
      {file.previousPath && <span className="muted">Renamed from {file.previousPath}</span>}
    </div>
    {file.binary ? <p className="muted">Binary file. No text changes to display.</p> : <>
      {location && index < 0 && <p className="alert warning">Line {location.line} is outside the current patch.</p>}
      <div className="tools patch-tools" tabIndex={-1} ref={top}>
        <button className="control" aria-pressed={!split} onClick={() => { setPage(0); setSplit(false); }}>Unified</button>
        <button className="control" aria-pressed={split} onClick={() => { setPage(0); setSplit(true); }}>Split</button>
        {granted && !truncated && file.status !== "added" && file.status !== "deleted" &&
          <button className="control push" disabled={busy} aria-expanded={!!head} onClick={() => void expand()}>
            {busy ? "Loading…" : head ? "Hide context" : "Show context"}
          </button>}
      </div>
      {error && <p role="alert" className="alert warning">{error}</p>}
      {rows.count > pageSize && <div className="tools patch-pages">
        <button className="control" disabled={!page} onClick={() => jump(page-pageSize)}>Previous</button>
        <select aria-label="Visible diff rows" value={page} onChange={e => jump(Number(e.target.value))}>
          {Array.from({ length: Math.ceil(rows.count / pageSize) }, (_, i) => <option key={i} value={i*pageSize}>
            Rows {i*pageSize + 1}–{Math.min((i+1)*pageSize, rows.count)}
          </option>)}
        </select>
        <button className="control" disabled={page + keys.length >= rows.count} onClick={() => jump(page+pageSize)}>Next</button>
        <span className="muted">{rows.count} rows</span>
      </div>}
      {!keys.length ? <p className="muted">No text changes in this file.</p> :
        <VirtualList key={String(split) + String(!!head) + page} className="patch" label={"Changes to " + file.path}
          items={keys} {...(index >= page && index < page + keys.length && { activeItem: String(index) })} estimateSize={21}
          renderItem={(_, i) => {
            const line = <Line row={rows.at(page+i)!} split={split} />;
            return page+i === index ? <div className="review-line" tabIndex={-1} ref={marker} aria-label={"Review on line " + location!.line}>{line}</div> : line;
          }} />}
    </>}
  </>;
}

export function Files({ target, baseSha, diff, location, clearLocation }: {
  target: PullRequestRevision; baseSha: string; diff: Diff; location: Location | undefined; clearLocation: () => void;
}) {
  const { repo, number, headSha } = target;
  const [selected, select] = useDraft("file", "");
  const [query, search] = useDraft("filterFiles", "");
  const [result, setResult] = useState<{ files: PatchFile[]; truncated: boolean }>();
  const [error, setError] = useState("");
  const [retry, reload] = useState(0);
  const region = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const controller = new AbortController();
    const { signal } = controller;
    void readPullRequestDiff({ repo, number, headSha }, signal).then(async data => {
      if (signal.aborted) return;
      if (baseSha && data.baseSha && baseSha !== data.baseSha) throw new Error("The base changed. Refresh the pull request.");
      const files = await parsePatch(data.text);
      if (!signal.aborted) setResult({ files, truncated: data.truncated });
    }).catch(e => { if (!signal.aborted) setError(message(e)); });
    return () => controller.abort();
  }, [repo, number, headSha, baseSha, retry]);
  const files = useMemo(() => matchingFiles(result?.files ?? [], query), [result, query]);
  const keys = useMemo(() => files.map(f => f.path), [files]);
  const file = result?.files.find(f => f.path === selected) ??
    (location && result?.files.find(f => f.previousPath === location.path));

  function choose(path: string) {
    clearLocation();
    select(path);
    requestAnimationFrame(() => {
      const root = region.current;
      root?.querySelector<HTMLElement>(path ? "button" : "input")?.focus({ preventScroll: true });
      root?.scrollIntoView({ block: "nearest" });
    });
  }
  if (error) return <div className="alert warning" role="alert">
    {error} <button className="text-link" onClick={() => { setError(""); reload(retry+1); }}>Retry</button>
  </div>;
  if (!result) return <Empty title="Loading changes…" />;
  return <div className="files" ref={region}>
    {result.truncated && <p className="alert warning">The patch was cut at 4 MiB. Some files or changes may be missing.</p>}
    {location && !file && <p className="alert warning">{location.path} is no longer in this patch.</p>}
    {file ? <Patch location={location} file={file} target={target} diff={diff} truncated={result.truncated} back={() => choose("")} /> : <>
      <div className="tools file-tools">
        <label className="search"><Search /><input type="search" aria-label="Filter changed files" value={query}
          onChange={e => search(e.target.value)} placeholder="Filter changed files" /></label>
        <span className="muted push">{query && files.length + " of "}{result.files.length} {result.files.length === 1 ? "file" : "files"}</span>
      </div>
      {!files.length ? <Empty title={query ? "No matching files" : "No files in this patch"} /> :
        <VirtualList label="Changed files" items={keys} estimateSize={48} renderItem={(_, i) => {
          const f = files[i]!;
          return <button className="file-row" onClick={() => choose(f.path)}>
            <span className={"file-status " + f.status}>{labels[f.status]}</span>
            <span className="file-path">{f.path}{f.previousPath && <span className="muted">from {f.previousPath}</span>}</span>
            <Stats file={f} /><ChevronRight className="muted" />
          </button>;
        }} />}
    </>}
  </div>;
}
