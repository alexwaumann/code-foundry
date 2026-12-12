import { useMemo, useState } from "react";
import { getEmberVersion, getEmberVersionFile, type EmberVersionView } from "@/api/emberVersions";
import { buildFileRows, type FileRow } from "@/components/diff/files";
import { useTabRead } from "@/components/files/useTabRead";
import { Button } from "@/components/ui/button";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { isReviewImage } from "@/lib/emberReview";
import { Capture, TextChanges } from "./ReviewFile";

type VersionPair = { version: EmberVersionView; previous: EmberVersionView | undefined };

function versionId(v: EmberVersionView) {
  return v.taskId + "@" + String(v.version);
}

function ReadError({ message, retry }: { message: string; retry: () => void }) {
  return <div role="alert" className="space-y-2 px-4 py-2 text-caption wrap-anywhere text-cf-warning-text">
    <p>{message}</p><Button type="button" size="xs" variant="outline" onClick={retry}>Retry</Button>
  </div>;
}

/** One saved file on demand. In Compare we match exact paths, and use the
 * saved result on both sides. A missing capture cannot imply a deletion. */
export function SavedFiles({ version, previous }: VersionPair) {
  const [path, select] = useState("");
  const key = versionId(version) + (previous ? "/" + versionId(previous) : "");
  const read = useTabRead(key, async (signal) => {
    const load = (v: EmberVersionView) => getEmberVersion(v.taskId, v.version, signal);
    const [current, earlier] = await Promise.all([load(version), previous && load(previous)]);
    return { current, earlier };
  });
  const files = useMemo(() => {
    const rows = buildFileRows(read.data?.current.files ?? []);
    const old = buildFileRows(read.data?.earlier?.files ?? []);
    const seen = new Set(rows.map((r) => r.path));
    return { rows: [...rows, ...old.filter((r) => !seen.has(r.path))], seen, old: new Set(old.map((r) => r.path)) };
  }, [read.data?.current.files, read.data?.earlier?.files]);
  if (read.loading) return <p role="status" className="px-4 text-caption">Loading saved changes…</p>;
  if (read.error) return <ReadError message={read.error} retry={read.reload} />;
  const unavailable = read.data?.current.error || read.data?.earlier?.error;
  if (unavailable) {
    if (version.warning.includes(unavailable) || previous?.warning.includes(unavailable)) return null;
    return <p className="px-4 pb-4 text-caption text-cf-warning-text">{unavailable}</p>;
  }
  const file = files.rows.find((r) => r.path === path) ?? files.rows.find((r) => isReviewImage(r) && r.status !== "D" && !/before\.[^.]+$/.test(r.path)) ?? files.rows[0];
  if (!file) return <p className="px-4 pb-4 text-caption text-cf-text-muted">No file changes saved for this version.</p>;
  const missing = !files.seen.has(file.path) ? version : previous && !files.old.has(file.path) ? previous : undefined;
  return (
    <div className="flex min-h-64 min-w-0 flex-1 flex-col gap-3 px-4 pb-4">
      <Select value={file.path} onValueChange={select}>
        <SelectTrigger aria-label="Saved file" className="w-full min-w-0"><SelectValue /></SelectTrigger>
        <SelectContent align="start" className="max-w-[calc(100vw-2rem)]">
          {files.rows.map((f) => <SelectItem key={f.path} value={f.path}><span className="truncate">{f.path}</span></SelectItem>)}
        </SelectContent>
      </Select>
      {missing ? <p className="text-caption text-cf-text-muted">This path wasn’t captured in v{missing.version}.</p> :
        <SavedFile key={key + file.path} file={file} version={version} previous={previous} />}
    </div>
  );
}

function SavedFile({ file, version, previous }: VersionPair & { file: FileRow }) {
  const read = useTabRead(file.path, async (signal) => {
    const fetch = (v: EmberVersionView) => getEmberVersionFile(v.taskId, v.version, file.path, signal);
    const [now, then] = await Promise.all([fetch(version), previous && fetch(previous)]);
    if (now.error || then?.error) throw new Error(now.error || then?.error);
    return then ? { ...now, old: then.new } : now;
  });
  if (read.error) return <ReadError message={read.error} retry={read.reload} />;
  const sides = read.data;
  if (!sides) return <p role="status" className="text-caption">Loading saved file…</p>;
  if (isReviewImage(file)) return (
    <div className="@container overflow-y-auto">
      <div className="grid grid-cols-1 gap-3 @min-[440px]:grid-cols-2 [&>:only-child]:col-span-full">
        {previous && sides.old.present && <Capture side={sides.old} path={file.path} label={"v" + String(previous.version)} />}
        {sides.new.present ? <Capture side={sides.new} path={file.path} label={"v" + String(version.version)} /> :
          <p className="text-caption">Removed in v{version.version}</p>}
      </div>
    </div>
  );
  if (sides.old.binary || sides.new.binary || file.submodule) return <p className="text-caption">No preview available for this file.</p>;
  return (
    <div className="flex min-h-0 min-w-0 flex-1 flex-col gap-1">
      <p className="text-caption text-cf-text-muted">{previous ? "v" + String(previous.version) : "Saved base"} → v{version.version}</p>
      <TextChanges sides={sides} file={previous ? { ...file, oldPath: "" } : file} />
    </div>
  );
}
