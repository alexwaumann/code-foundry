import { useEffect, useMemo, useRef } from "react";
import { ArrowLeft, ChevronRight, FileDiff, Search } from "@cf/icons";
import { Diff, useDraft, usePreference, usePullRequestDiff, VirtualList, type DiffFile, type PullRequestRevision } from "@cf/view";
import { Empty } from "./common.js";
import { matchingFiles, type Location } from "./model.js";

type OpenDiff = (path?: string) => void;
const labels: Partial<Record<NonNullable<DiffFile["status"]>, string>> = {
  modified: "Modified", added: "Added", deleted: "Deleted", renamed: "Renamed", copied: "Copied", "type-changed": "Type",
};

function Stats({ file }: { file: DiffFile }) {
  return <span className="changes">
    {file.binary ? "Binary" : <><span className="success">+{file.added}</span><span className="error">−{file.deleted}</span></>}
  </span>;
}

function OneFile({ file, location, diff, back }: {
  file: DiffFile; location: Location | undefined; diff: OpenDiff; back: () => void;
}) {
  const [split, setSplit] = usePreference("split", false);
  const [context, showContext] = useDraft("context", false);
  const code = useRef<HTMLDivElement>(null);
  const files = useMemo(() => [file], [file]);
  useEffect(() => {
    if (!location) return;
    code.current?.focus({ preventScroll: true });
    code.current?.parentElement?.scrollIntoView({ block: "start" });
  }, [location]);
  return <div className="one-file">
    <div className="tools file-tools">
      <button className="control" onClick={back}><ArrowLeft />Files</button>
      <button className="control" aria-pressed={!split} onClick={() => setSplit(false)}>Unified</button>
      <button className="control" aria-pressed={split} onClick={() => setSplit(true)}>Split</button>
      {file.expand && <button className="control push" aria-expanded={context} onClick={() => showContext(!context)}>
        {context ? "Hide context" : "Show context"}
      </button>}
      <button className={"control" + (file.expand ? "" : " push")} onClick={() => diff(file.path)}><FileDiff />Open diff</button>
    </div>
    <div className="file-diff" ref={code} tabIndex={-1} role="group" aria-label={location ? "Review on line " + location.line : file.path}>
      <Diff name={file.path} files={files} split={split} wrap whole={context}
        marked={location ? { path: file.path, side: location.side, start: location.line, end: location.line } : null}
        {...(location && { reveal: location.at })} />
    </div>
  </div>;
}

export function Files({ target, baseSha, diff, location, clearLocation }: {
  target: PullRequestRevision; baseSha: string; diff: OpenDiff; location: Location | undefined; clearLocation: () => void;
}) {
  const [selected, select] = useDraft("file", "");
  const [query, search] = useDraft("filterFiles", "");
  const { data, error: failed, reload } = usePullRequestDiff(target);
  const region = useRef<HTMLDivElement>(null);
  const files = useMemo(() => matchingFiles(data?.files ?? [], query), [data, query]);
  const keys = useMemo(() => files.map(f => f.path), [files]);
  const rebased = !!data && !!baseSha && !!data.baseSha && data.baseSha !== baseSha;
  const error = failed ?? (rebased && "The base changed. Refresh the pull request.");
  const alert = error && <div className="alert warning" role="alert">
    {error} <button className="text-link" onClick={reload}>Retry</button>
  </div>;
  if (!data || rebased) return <div className="files">{alert || <Empty title="Loading changes…" />}</div>;
  const file = data.files.find(f => f.path === selected) ?? (location && data.files.find(f => f.oldPath === location.path));
  // The lines of a comment are those of its own commit, so it waits for that one's patch.
  const marked = location?.head === data.headSha ? location : undefined;

  function choose(path: string) {
    clearLocation();
    select(path);
    requestAnimationFrame(() => {
      const root = region.current;
      root?.querySelector<HTMLElement>(path ? "button" : "input")?.focus({ preventScroll: true });
      (root?.querySelector(".one-file") ?? root)?.scrollIntoView({ block: path ? "start" : "nearest" });
    });
  }
  return <div className="files" ref={region}>
    {alert}
    {data.truncated && <p className="alert warning">The patch was cut at 4 MiB. Some files or changes may be missing.</p>}
    {location && !file && <p className="alert warning">{location.path} is no longer in this patch.</p>}
    {file ? <OneFile file={file} location={marked} diff={diff} back={() => choose("")} /> : <>
      <div className="tools file-tools">
        <label className="search"><Search /><input type="search" aria-label="Filter changed files" value={query}
          onChange={e => search(e.target.value)} placeholder="Filter changed files" /></label>
        <span className="muted push">{query && files.length + " of "}{data.files.length} {data.files.length === 1 ? "file" : "files"}</span>
      </div>
      {!files.length ? <Empty title={query ? "No matching files" : "No files in this patch"} /> :
        <VirtualList label="Changed files" items={keys} estimateSize={48} renderItem={(_, i) => {
          const f = files[i]!;
          return <button className="file-row" onClick={() => choose(f.path)}>
            <span className={"file-status " + f.status}>{f.status && labels[f.status]}</span>
            <span className="file-path">{f.path}{f.oldPath && <span className="muted">from {f.oldPath}</span>}</span>
            <Stats file={f} /><ChevronRight className="muted" />
          </button>;
        }} />}
    </>}
  </div>;
}
