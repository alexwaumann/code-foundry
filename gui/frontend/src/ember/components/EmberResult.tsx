import { memo, useCallback, useContext, useId, useRef, useState } from "react";
import { useShallow } from "zustand/react/shallow";
import { ArrowUpRight, CheckCircle2, ChevronRight, Circle, CircleHelp, CircleMinus, CirclePause, GitBranch, SquareKanban, Workflow } from "lucide-react";
import { getEmberVersion, getEmberVersionFile, listEmberVersions } from "@/ember/api/emberVersions";
import { buildFileRows } from "@/lib/changes";
import { useBlobSrc } from "@/components/viewer/useBlobSrc";
import { createTabReadCache, useTabRead } from "@/components/viewer/useTabRead";
import { StatusCircle } from "@/components/status/StatusCircle";
import { FoldInPlaceContext, useThreadCtx } from "@/components/thread/context";
import { Tip } from "@/components/ui/tooltip";
import { cardProgress, unclosedWords, waitingThreads, workerRows, workingThreads, type WorkerRow } from "@/ember/lib/ember";
import { versionKey } from "@/ember/lib/emberFeedback";
import { imageType, savedImage } from "@/ember/lib/emberReview";
import { resultKey } from "@/ember/lib/emberReviewDecision";
import { useTallerThan } from "@/lib/fold";
import { statusToneText } from "@/lib/statusLine";
import { cn } from "@/lib/utils";
import { useEmberStore } from "@/ember/stores/ember";
import { openEmberBoard } from "@/ember/stores/emberPanel";
import { openThread } from "@/stores/openThread";
import { setRowExpanded, useRowExpanded } from "@/stores/thread";
import { PreviewButton } from "./EmberFocus";
import { EmberFocusContext } from "./useEmberFocus";
import { ReviewButton } from "./EmberReview";
import { ReplyToWork } from "./EmberReply";
import { ReviewStatus } from "./EmberReviewActions";

const states = {
  todo: { Icon: Circle, label: "Queued", color: "text-cf-text-muted" },
  doing: { Icon: Circle, label: "In progress", color: "text-cf-info-text" },
  blocked: { Icon: CirclePause, label: "Blocked", color: "text-cf-warning-text" },
  cancelled: { Icon: CircleMinus, label: "Canceled", color: "text-cf-text-muted" },
  done: { Icon: CheckCircle2, label: "Completed", color: "text-cf-success-text" },
  input: { Icon: CircleHelp, label: "Needs input", color: "text-cf-warning-text" },
};
const focus = "cursor-pointer rounded-md outline-none focus-visible:ring-2 focus-visible:ring-cf-focus/60";

function Piece({ row }: { row: WorkerRow }) {
  const description = useId();
  const detail = row.outcome || row.meta.text;
  const line = (
    <>
      <span className="min-w-0 flex-1 wrap-anywhere">{row.title}</span>
      {detail && (
        <Tip label={detail} whenTruncated>
          <span id={description} className={cn("max-w-[48%] truncate text-cf-text-muted", statusToneText[row.meta.tone])}>
            {detail}
          </span>
        </Tip>
      )}
      {row.threadId && <ArrowUpRight className="size-3.5 shrink-0 text-cf-text-muted" aria-hidden />}
    </>
  );
  const style = cn("flex w-full min-w-0 items-center gap-2 px-1 py-1 text-left text-body-sm", row.depth > 0 && "pl-4");
  if (!row.threadId) return <div className={style}>{line}</div>;
  return (
    <button
      type="button"
      className={cn(style, focus, "hover:bg-cf-control-hover/60")}
      aria-label={`Open thread ${row.title}`}
      aria-describedby={detail ? description : undefined}
      data-thread={row.threadId}
      onClick={() => {
        openThread(row.threadId);
      }}
    >
      {line}
    </button>
  );
}

/** A board outcome may be a long diagnostic. Measure the full text even while clipped. */
function Summary({ text, rowKey }: { text: string; rowKey: string }) {
  const { threadId } = useThreadCtx();
  const key = `${rowKey}:summary`;
  const box = useRef<HTMLDivElement>(null);
  const [measure, long] = useTallerThan(54);
  const open = useRowExpanded(threadId, key, false);
  const fold = useContext(FoldInPlaceContext);
  return (
    <div ref={box} className="text-body-sm text-cf-text/85">
      <div className={cn(!open && long && "max-h-[54px] overflow-clip")}>
        <p ref={measure} className="selectable wrap-anywhere whitespace-pre-line">
          {text}
        </p>
      </div>
      {long && (
        <button
          type="button"
          aria-expanded={open}
          className={cn(focus, "mt-1 text-caption-sm hover:text-cf-text")}
          onClick={(e) => {
            fold(box.current ?? e.currentTarget, () => {
              setRowExpanded(threadId, key, !open);
            });
          }}
        >
          {open ? "Show less" : "Show more"}
        </button>
      )}
    </div>
  );
}

interface Poster {
  version: number;
  path: string;
  bytes: Uint8Array;
}

// The virtual list remounts past results on scroll. Cache only immutable
// captures and known text results, bounded by both entry count and size.
const captures = createTabReadCache<Poster | null>({ max: 24, maxBytes: 6 << 20, sizeOf: (p) => p?.bytes.byteLength ?? 0 });
useEmberStore.subscribe(({ reset }, before) => {
  if (reset && reset.resetId !== before.reset?.resetId) captures.clear((key) => key.startsWith(reset.threadId + ":"));
});

/** Only saved bytes for this exact completion. Never read the worker's live
 * checkout or put a previous version's screenshot on a revised result. */
function SavedPoster({ taskId, result }: { taskId: string; result: string }) {
  const pane = useContext(EmberFocusContext);
  const { threadId } = useThreadCtx();
  const [failed, setFailed] = useState(false);
  const { data } = useTabRead<Poster | null>(threadId + ":" + result, async (signal) => {
    const [latest] = await listEmberVersions(taskId, signal);
    if (!latest || versionKey(latest) !== result) return null;
    const { version } = latest;
    const comparison = await getEmberVersion(taskId, version, signal);
    const file = savedImage(buildFileRows(comparison.files));
    if (comparison.error || !file) return null;
    const sides = await getEmberVersionFile(taskId, version, file.path, signal);
    const { present, truncated, bytes } = sides.new;
    if (sides.error || !present || truncated || !bytes?.length) return null;
    return { version, path: file.path, bytes };
  }, { cache: captures, mode: "fresh" });
  const src = useBlobSrc(data?.bytes ?? null, data && imageType(data.path) || "");
  if (!data || !pane || failed) return null;
  return (
    <button type="button" disabled={pane.busy} className="group relative block w-full cursor-zoom-in overflow-hidden rounded-b-lg border-t border-cf-divider bg-cf-surface-sunken focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-cf-focus"
      onClick={() => {
        // Open the pictured revision even if the last preview showed an
        // older file, comparison or subtask. Open preview still resumes it.
        pane.remember(taskId, { piece: taskId, version: data.version, path: data.path, compare: undefined });
        pane.preview(taskId);
      }}>
      <img ref={src} className="mx-auto block max-h-64 w-full object-contain" alt={`Preview v${String(data.version)} · ${data.path}`}
        onError={() => { setFailed(true); }} />
      <span aria-hidden className="absolute right-2 bottom-2 rounded-md border border-cf-border bg-cf-surface-overlay/95 px-2 py-0.5 text-caption-sm font-medium text-cf-text shadow-sm">v{data.version}</span>
    </button>
  );
}

/** The board owns progress, outcomes and worker identity. No additional worker streams. */
export const EmberResult = memo(function EmberResult({ taskId, rowKey, itemId = "" }: {
  taskId: string;
  rowKey: string;
  /** The reply the card sits under: a Reply quotes the task from it. */
  itemId?: string;
}) {
  const pane = useContext(EmberFocusContext);
  const selected = pane?.taskId === taskId;
  // The virtualizer mounts rows above the viewport as well. Loading a large
  // image there can move a later reference between pointer-down and click.
  // Start on first view and keep the height when the card leaves the viewport.
  const [seen, setSeen] = useState(() => typeof IntersectionObserver === "undefined");
  const observe = useCallback((el: HTMLElement | null) => {
    if (!el) return;
    const observer = new IntersectionObserver((entries) => {
      if (entries.some((e) => e.isIntersecting)) {
        observer.disconnect();
        setSeen(true);
      }
    });
    observer.observe(el);
    return () => { observer.disconnect(); };
  }, []);
  const { threadId } = useThreadCtx();
  const open = useRowExpanded(threadId, rowKey, false);
  const fold = useContext(FoldInPlaceContext);
  const details = useId();
  const tasks = useEmberStore(useShallow((s) => s.board?.tasks.filter((t) => t.id === taskId || t.parentId === taskId) ?? []));
  const task = tasks.find((t) => t.id === taskId);
  if (!task) return null;
  const card = { task, subtasks: tasks.filter((t) => t.parentId === taskId) };
  const progress = cardProgress(card);
  const asking = (task.state === "doing" || task.state === "blocked") && waitingThreads(tasks) > 0;
  const working = !asking && task.state === "doing" && workingThreads(tasks) > 0;
  const { Icon, label, color } = states[asking ? "input" : task.state];
  const pieces = workerRows(card);
  const threads = new Set(pieces.flatMap((r) => (r.threadId ? [r.threadId] : []))).size;
  const more = tasks.some((t) => t.thread && t.thread.descendantsTotal > t.thread.descendants.length);
  const disclosure = more ? "Threads" : !threads ? "Details" : threads === 1 ? "1 thread" : `${String(threads)} threads`;
  const branch = task.state === "done" ? task.branch : "";
  const report = pieces[0]?.meta;
  const progressReport = task.thread?.reportStatus === "progress" && task.thread.reportSummary && report?.tone === "muted" ? report.text : "";
  const summary = task.state === "doing" ? unclosedWords(task, tasks) || progressReport : task.outcome;
  return (
    <div className="cf-ember-result pt-1.5 pb-1 pl-6 @max-[520px]/ember:pl-[18px]">
      <section
        className={cn(
          "max-w-3xl min-w-0 rounded-lg border border-cf-border bg-cf-surface-raised/50",
          selected && "border-cf-warning/45 bg-linear-to-r from-cf-warning/5 to-transparent",
          asking && "border-cf-warning/35 bg-linear-to-r from-cf-warning/10 to-transparent",
        )}
        ref={!seen && task.state === "done" && pane && !pane.taskId ? observe : undefined}
        data-testid="ember-result"
        data-task={task.id}
        aria-label={task.title}
      >
        <div className="space-y-1.5 px-3.5 py-3">
          <div className="flex flex-wrap items-start justify-between gap-x-3 gap-y-1">
            <button
              type="button"
              className={cn(focus, "group flex min-w-0 items-start gap-1.5 text-left text-label font-semibold wrap-anywhere hover:text-cf-link")}
              aria-label={`Open ${task.title} on the board`}
              onClick={() => {
                openEmberBoard(task.id);
              }}
            >
              {task.title}
              <SquareKanban className="mt-1 size-3 shrink-0 text-cf-text-muted group-hover:text-cf-link" aria-hidden />
            </button>
            <span role="status" className={cn("flex shrink-0 items-center gap-1.5 py-0.5 text-caption-sm font-medium", color)}>
              {working ? <StatusCircle tone="working" className="size-3.5" aria-hidden /> : <Icon className="size-3.5" aria-hidden />}
              {label}
            </span>
          </div>
          {summary && <Summary text={summary} rowKey={rowKey} />}
          <div className="flex min-w-0 flex-wrap items-center gap-x-4 gap-y-1 text-caption-sm empty:hidden">
            {progress && progress.total > 0 && (
              <span className="inline-flex min-w-0 items-center gap-2 tabular-nums">
                <span className="h-1 w-20 overflow-hidden rounded-full bg-cf-text/10" aria-hidden>
                  <span className="block h-full rounded-full bg-cf-success" style={{ width: `${String((progress.done / progress.total) * 100)}%` }} />
                </span>
                {progress.done} of {progress.total} done
              </span>
            )}
            {branch && (
              <span className="flex min-w-0 items-center gap-1">
                <GitBranch className="size-3.5 shrink-0" aria-hidden />
                <Tip label={branch} whenTruncated>
                  <span className="truncate font-mono">{branch}</span>
                </Tip>
              </span>
            )}
            {pieces.length > 0 && (
              <button
                type="button"
                aria-expanded={open}
                aria-controls={open ? details : undefined}
                className={cn(focus, "-mx-1 inline-flex items-center gap-1.5 px-1 py-0.5 hover:bg-cf-control-hover/60 hover:text-cf-text")}
                onClick={(e) => {
                  fold(e.currentTarget, () => {
                    setRowExpanded(threadId, rowKey, !open);
                  });
                }}
              >
                <Workflow className="size-3.5" aria-hidden />
                {disclosure}
                <ChevronRight className={cn("size-3.5", open && "rotate-90")} aria-hidden />
              </button>
            )}
            <ReviewStatus threadId={threadId} task={task} />
            <div className="ml-auto flex flex-wrap items-center justify-end gap-1 empty:hidden">
              {!pane?.taskId && <ReplyToWork threadId={threadId} itemId={itemId} kind="task" id={task.id} name={task.title} />}
              <PreviewButton taskId={task.id} />
              {task.state === "done" && <ReviewButton task={task} rowKey={rowKey} />}
            </div>
          </div>
          {card.subtasks.map((piece) => <ReviewStatus key={piece.id} threadId={threadId} task={piece} />)}
          {open && pieces.length > 0 && (
            <div id={details} className="-mx-1 border-t border-cf-border pt-1.5">
              {pieces.map((r) => (
                <Piece key={r.key} row={r} />
              ))}
            </div>
          )}
        </div>
        {seen && pane && !pane.taskId && task.state === "done" && <SavedPoster key={resultKey(task)} taskId={taskId} result={resultKey(task)} />}
      </section>
    </div>
  );
});
