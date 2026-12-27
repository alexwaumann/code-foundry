import { useMemo, useState } from "react";
import { GitCompare, Images, RefreshCw, TriangleAlert } from "lucide-react";
import { readChanges } from "@/api/changes";
import type { CompareTarget, CompareView } from "@/api/compare";
import type { EmberTaskView } from "@/ember/api/ember";
import type { ThreadView } from "@/api/threads";
import { FileList } from "@/components/changes/FileList";
import { buildFileRows, privateNotShown } from "@/lib/changes";
import { HeaderAction } from "@/components/viewer/FileHeader";
import { FileEmptyState, FileLoading } from "@/components/viewer/states";
import { useTabRead } from "@/components/viewer/useTabRead";
import { Button } from "@/components/ui/button";
import { RadioGroup, RadioGroupChoice } from "@/components/ui/radio-group";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Tip } from "@/components/ui/tooltip";
import { isReviewImage, reviewBase, reviewCheckouts, screenshotPair } from "@/ember/lib/emberReview";
import { useHeight, useWidth } from "@/lib/useWidth";
import { findWorktree, useProjectsStore } from "@/stores/projects";
import { useThreadsStore } from "@/stores/threads";
import { DEFAULT_BASE, DEFAULT_HEAD } from "@/surfaces/diffTarget";
import { ReviewFile } from "./ReviewFile";

function Unavailable({ reason }: { reason: string }) {
  return <FileEmptyState icon={GitCompare} heading="No comparison available" detail={reason} testId="review-unavailable" />;
}

export function ReviewChanges({ task, hasPieces }: { task: EmberTaskView; hasPieces: boolean }) {
  const worker = useThreadsStore((s) => s.byId[task.threadId]);
  if (!task.threadId) return <Unavailable reason={hasPieces ? "Choose a completed subtask above to inspect its files." : "This task has no worker thread."} />;
  if (task.thread?.removed) return <Unavailable reason="The worker thread was removed." />;
  if (!worker || task.thread?.id !== worker.id) return <Unavailable reason="The worker thread is unavailable." />;
  return <WorkerChanges key={worker.id} worker={worker} branch={task.branch || worker.branch} />;
}

function WorkerChanges({ worker, branch }: { worker: ThreadView; branch: string }) {
  const checkouts = reviewCheckouts(worker);
  const [chosen, choose] = useState<string>();
  const projectId = chosen ?? checkouts[0]?.projectId ?? "";
  const path = checkouts.find((c) => c.projectId === projectId)?.path ?? "";
  const git = useProjectsStore((s) => s.byId[projectId]?.git);
  const tree = useProjectsStore((s) => findWorktree(s, projectId, path));
  if (!checkouts.length) return <Unavailable reason="The worker has no recorded project checkout." />;
  return (
    <>
      {(checkouts.length > 1 || chosen && !path) && (
        <Select value={path ? projectId : ""} onValueChange={choose}>
          <SelectTrigger aria-label="Worker checkout" size="sm" className="mx-4 mb-2 max-w-[calc(100%-2rem)]">
            <SelectValue placeholder="Choose a checkout" />
          </SelectTrigger>
          <SelectContent align="start" className="max-w-[calc(100vw-2rem)]">
            {checkouts.map((c) => <SelectItem key={c.projectId} value={c.projectId}><span className="truncate">{c.path}</span></SelectItem>)}
          </SelectContent>
        </Select>
      )}
      {git === false ? (
        <Unavailable reason="The worker’s project does not use Git." />
      ) : !tree ? (
        <Unavailable reason="The worker’s checkout is no longer available." />
      ) : branch && tree.branch !== branch ? (
        <Unavailable reason={`The worker’s checkout is now on ${tree.branch || "a detached HEAD"}. The task branch was ${branch}.`} />
      ) : (
        <Comparison key={JSON.stringify([projectId, path, tree.branch, tree.head])} target={{ projectId, worktree: path, base: DEFAULT_BASE, head: DEFAULT_HEAD }} branch={tree.branch || `Detached HEAD ${tree.head.slice(0, 8)}`} />
      )}
    </>
  );
}

/** Reads only while open. A refresh drops both the list and its file, including
 * any stale data retained by useTabRead following a failed request. */
function Comparison({ target, branch }: { target: CompareTarget; branch: string }) {
  const read = useTabRead(target.worktree, (signal) => readChanges(target, signal));
  const view = read.data;
  const error = read.error || view?.error;
  if (read.loading) return <FileLoading />;
  if (error || !view?.base.sha) {
    return (
      <FileEmptyState icon={TriangleAlert} heading="Cannot compare the worker’s files" detail={error || "The base revision is unavailable."} testId="review-error">
        <Button variant="outline" size="sm" onClick={read.reload}>Retry</Button>
      </FileEmptyState>
    );
  }
  return <Changes view={view} branch={branch} target={{ ...target, base: { kind: "ref", ref: view.base.sha } }} refresh={read.reload} />;
}

function Changes({ view, target, branch, refresh }: { view: CompareView; target: CompareTarget; branch: string; refresh: () => void }) {
  const [ref, width] = useWidth();
  const height = useHeight(ref);
  const rail = width >= 700;
  const rows = useMemo(() => buildFileRows(view.files), [view]);
  const images = useMemo(() => rows.filter(isReviewImage), [rows]);
  const [scope, setScope] = useState("all");
  const [query, setQuery] = useState("");
  const [fold, setFold] = useState<boolean>();
  const [path, setPath] = useState("");
  const filtered = scope === "images";
  const files = filtered ? images : rows;
  const current = files.find((r) => r.path === path) ?? files[0];
  const revision = `${reviewBase(view)} → Current working tree · ${branch}`;
  // What differs and is not listed: a comparison of only these has changes all the same.
  const left = [
    ...(view.refusedFiles ? [`${privateNotShown(view.refusedFiles)}.`] : []),
    ...(view.skippedNames ? [`${String(view.skippedNames)} file names could not be decoded.`] : []),
  ];
  return (
    <>
      <div className="flex shrink-0 flex-wrap items-center gap-x-3 gap-y-1 border-y border-cf-divider bg-cf-surface-sunken/40 px-4 py-2">
        <div className="min-w-0 basis-full sm:flex-1">
          <Tip label={`${revision} (${view.base.sha})`}>
            <p className="line-clamp-2 text-body-sm font-medium wrap-anywhere">{revision}</p>
          </Tip>
          <Tip label={target.worktree} whenTruncated>
            <p className="selectable truncate text-caption-sm">{target.worktree}</p>
          </Tip>
        </div>
        {images.length > 0 && (
          <RadioGroup variant="segmented" size="sm" aria-label="Show files" value={scope} onValueChange={(value) => { setScope(value); setQuery(""); setFold(undefined); }}>
            <RadioGroupChoice value="all">All files</RadioGroupChoice>
            <RadioGroupChoice value="images"><Images aria-hidden />Images ({images.length})</RadioGroupChoice>
          </RadioGroup>
        )}
        <HeaderAction icon={RefreshCw} label="Refresh comparison" testId="review-refresh" onClick={refresh} />
      </div>
      <div ref={ref} className="flex min-h-0 flex-col bg-cf-surface">
        {current ? (
          <div className={rail ? "flex h-[min(650px,75dvh)] min-h-56" : "flex h-[min(650px,75dvh)] min-h-56 flex-col"}>
            <FileList
              view={view} rows={files} current={current} onPick={(r) => { setPath(r.path); }}
              totals={!filtered} rail={rail} height={height} query={query} onQuery={setQuery} fold={fold} onFold={setFold}
            />
            <ReviewFile key={current.key} target={target} file={current} pair={screenshotPair(current, images)} />
          </div>
        ) : (
          <FileEmptyState icon={GitCompare} heading={left.length ? "No files to display" : "No changes in this working tree"} detail={left.length ? left.join(" ") : "The checkout may have changed since the task finished."} testId="review-empty" />
        )}
      </div>
    </>
  );
}
