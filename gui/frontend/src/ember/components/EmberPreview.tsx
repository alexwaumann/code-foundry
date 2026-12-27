import { useContext, useMemo } from "react";
import { useShallow } from "zustand/react/shallow";
import { ArrowRight, CheckCircle2, Columns2, GitBranch, PanelRight, X } from "lucide-react";
import type { EmberTaskView } from "@/ember/api/ember";
import { listEmberVersions, type EmberVersionView } from "@/ember/api/emberVersions";
import { useTabRead } from "@/components/viewer/useTabRead";
import { useThreadCtx } from "@/components/thread/context";
import { Button } from "@/components/ui/button";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { PaneHeader } from "@/components/window/PaneHeader";
import { versionKey } from "@/ember/lib/emberFeedback";
import { decisions, resultKey, reviewIndex } from "@/ember/lib/emberReviewDecision";
import { cn } from "@/lib/utils";
import { useEmberStore } from "@/ember/stores/ember";
import { useThreadStore } from "@/stores/thread";
import { EmberFocusContext } from "./useEmberFocus";
import { EmberReviewActions, EmberReviews } from "./EmberReviewActions";
import { useFeedback } from "./useFeedback";
import { FeedbackPanel } from "./FeedbackPanel";
import { Outcome } from "./FeedbackText";
import { SavedFiles } from "./SavedFiles";
import { ReviewChanges } from "./ReviewChanges";

export function EmberPreview({ taskId }: { taskId: string }) {
  const { threadId } = useThreadCtx();
  const pane = useContext(EmberFocusContext);
  const piece = pane?.choices.get(taskId)?.piece ?? taskId;
  const family = useEmberStore(useShallow(({ board }) => board?.status.threadId === threadId
    ? board.tasks.filter((t) => t.id === taskId || (t.parentId === taskId && (t.state === "done" || t.id === piece))) : []));
  const task = family.find((t) => t.id === piece);
  return (
    <aside aria-label="Preview" className="flex min-h-0 min-w-0 flex-col overflow-hidden border-y motion-safe:animate-in motion-safe:fade-in motion-safe:slide-in-from-right-3 motion-safe:duration-200 border-cf-divider bg-cf-surface-raised/50 @min-[760px]/ember:col-start-2 @min-[760px]/ember:row-start-1 @min-[760px]/ember:border-y-0 @min-[760px]/ember:border-l">
      <PaneHeader className="gap-2 px-3">
        <PanelRight aria-hidden className="size-4 text-cf-text-muted" />
        <h2 className="text-label text-cf-text">Preview</h2>
        {(family.length > 1 || piece !== taskId) && (
          <Select value={piece} onValueChange={(piece) => { pane?.remember(taskId, { piece }); }}>
            <SelectTrigger size="sm" aria-label="Preview task" className="min-w-0 max-w-48 flex-1 text-caption">
              <SelectValue>{piece === taskId ? "Main task" : "Subtask"}</SelectValue>
            </SelectTrigger>
            <SelectContent align="start" className="max-w-[calc(100vw-2rem)]">
              {family.map((t) => <SelectItem key={t.id} value={t.id} textValue={t.title}>
                <span className="min-w-0 truncate">{t.title}</span>
                <span className="shrink-0 font-mono text-caption-sm text-cf-text-muted">{t.id}</span>
              </SelectItem>)}
            </SelectContent>
          </Select>
        )}
        <Button type="button" size="xs" variant="ghost" className="ml-auto text-cf-text-muted" disabled={pane?.busy} onClick={pane?.close}>
          <X aria-hidden /> Close preview
        </Button>
      </PaneHeader>
      <div className="flex min-h-0 flex-1 flex-col overflow-y-auto overscroll-contain" tabIndex={0}>
        {task ? <PreviewBody key={task.id} task={task} threadId={threadId} /> :
          <p role="status" className="p-4 text-body-sm text-cf-text-muted">This task is unavailable.</p>}
      </div>
    </aside>
  );
}

const states = { todo: "Queued", doing: "In progress", blocked: "Blocked", done: "Completed", cancelled: "Canceled" };

function PreviewBody({ task, threadId }: { task: EmberTaskView; threadId: string }) {
  const messages = useThreadStore(useShallow((s) => {
    const log = s.logs[threadId];
    return log?.order.flatMap((id) => {
      const item = log.byId[id];
      return item?.kind === "user" && item.text.startsWith("Review ") && item.text.includes("[" + task.id + "@") ? [item] : [];
    }) ?? [];
  }));
  const reviews = useMemo(() => reviewIndex(messages), [messages]);
  const read = useTabRead(task.state === "done" ? resultKey(task) : task.id + task.state, (signal) => listEmberVersions(task.id, signal));
  const versions = useMemo(() => [...(read.data ?? [])].sort((a, b) => a.version - b.version), [read.data]);
  const latest = versions.at(-1);
  const saved = task.state === "done" && latest && versionKey(latest) === resultKey(task) ? latest : undefined;
  const pane = useContext(EmberFocusContext);
  const { version, compare, path } = pane?.choices.get(task.id) ?? {};
  const selected = versions.find((v) => v.version === version) ?? saved;
  const previous = selected && versions.filter((v) => v.version < selected.version).at(-1);
  const other = selected && versions.find((v) => v.version === compare && v.version < selected.version);
  const verdict = reviews.get(selected ? versionKey(selected) : resultKey(task));
  const feedback = useFeedback(threadId, task, messages, saved, selected, !!verdict?.queued, path ?? "",
    (path) => { pane?.remember(task.id, { path }); });
  const current = selected === saved;
  const canReview = current && task.state === "done";
  const approved = verdict?.action === "approve" && !verdict.queued;
  const status = verdict ? (verdict.queued ? "Review queued" : decisions[verdict.action]) :
    canReview ? "Needs review" : current ? states[task.state] : "Earlier version";
  const report = task.thread?.removed ? "" : task.thread?.reportSummary;
  const branch = selected?.branch ?? task.branch;
  const pieces = useEmberStore(useShallow(({ board }) => board?.tasks.filter((t) => t.parentId === task.id) ?? []));
  function choose(v?: EmberVersionView, against?: EmberVersionView) {
    pane?.remember(task.id, { version: v?.version, compare: against?.version });
    feedback.highlight(undefined);
  }
  if (read.loading) return <p role="status" className="p-4 text-caption">Loading preview…</p>;
  if (read.error) return (
    <div role="alert" className="space-y-2 p-4 text-body-sm">
      <p className="wrap-anywhere">Couldn’t load saved versions. {read.error}</p>
      <Button type="button" size="xs" variant="outline" onClick={read.reload}>Retry</Button>
    </div>
  );
  return (
    <EmberReviews reviews={reviews}>
      <div className="@container shrink-0 space-y-3 p-4">
        <div className="flex flex-wrap items-start gap-2">
          <h3 className="min-w-32 flex-1 text-subheading wrap-anywhere text-cf-text">{selected?.title || task.title}</h3>
          <span role="status" className={cn("flex items-center gap-1 text-caption text-cf-text-muted", canReview && "text-cf-warning-text", approved && "text-cf-success-text")}>
            {approved && <CheckCircle2 className="size-3.5" aria-hidden />}
            {selected && "v" + String(selected.version) + " · "}{status}
          </span>
        </div>
        {latest && (
          <div className="flex min-w-0 items-center gap-2">
            {versions.length > 3 ? (
              <Select value={selected ? String(selected.version) : "current"}
                onValueChange={(value) => { choose(versions.find((v) => String(v.version) === value)); }}>
                <SelectTrigger aria-label="Saved version" className="min-w-0"><SelectValue /></SelectTrigger>
                <SelectContent align="start">
                  {!saved && <SelectItem value="current">Current</SelectItem>}
                  {[...versions].reverse().map((v) => (
                    <SelectItem key={v.version} value={String(v.version)}>
                      v{v.version}{v === saved ? " · Latest" : ""}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            ) : <div className="flex min-w-0 items-center gap-1 overflow-x-auto rounded-md border border-cf-border bg-cf-surface-sunken/60 p-0.5" role="group" aria-label="Saved versions">
              {versions.map((v) => (
                <Button key={v.version} type="button" size="xs" variant={selected === v ? "outline" : "ghost"}
                  aria-label={"v" + String(v.version) + (v === saved ? " · Latest" : v.version === 1 ? " · Original" : "")}
                  aria-pressed={selected === v} onClick={() => { choose(v); }}>
                  v{v.version}<span className="@max-[400px]:hidden">{v === saved ? " · Latest" : v.version === 1 ? " · Original" : ""}</span>
                </Button>
              ))}
              {!saved && <Button type="button" size="xs" variant={!selected ? "outline" : "ghost"} aria-pressed={!selected} onClick={() => { choose(); }}>Current</Button>}
            </div>}
            {previous && <Button type="button" size="xs" variant={other ? "secondary" : "ghost"} className="ml-auto" aria-pressed={!!other}
              onClick={() => { choose(selected, other ? undefined : previous); }}><Columns2 aria-hidden />Compare with v{(other ?? previous).version}</Button>}
          </div>
        )}
        {other && <Outcome key={versionKey(other)} version={other} label current={false} feedback={feedback} />}
        {selected ? <Outcome key={versionKey(selected)} version={selected} label={!!other} current={current} feedback={feedback} /> : (
          <p className="selectable text-body-sm wrap-anywhere whitespace-pre-wrap">{task.outcome || report || "No update yet."}</p>
        )}
        {branch && <p className="flex items-center gap-1.5 text-caption text-cf-text-muted"><GitBranch aria-hidden className="size-3.5 shrink-0" /><span className="selectable truncate font-mono">{branch}</span></p>}
      </div>
      {!selected && task.state !== "done" && <div className="space-y-4 px-4 pb-4">
        {task.detail && task.detail !== report && <p className="selectable text-body-sm wrap-anywhere whitespace-pre-wrap text-cf-text-muted">{task.detail}</p>}
        {pieces.length > 0 && <ul className="divide-y divide-cf-divider rounded-lg border border-cf-border px-3">
          {pieces.map((piece) => (
            <li className="space-y-1 py-3 text-body-sm wrap-anywhere" key={piece.id}>
              <div className="flex flex-wrap justify-between gap-2">
                <span className="min-w-28 flex-1 font-medium">{piece.title}</span>
                <span className={cn("text-caption text-cf-text-muted", piece.state === "done" && "text-cf-success-text")}>{states[piece.state]}</span>
              </div>
              {piece.outcome && <p className="selectable text-cf-text-muted">{piece.outcome}</p>}
            </li>
          ))}
        </ul>}
      </div>}
      {selected ? <SavedFiles version={selected} previous={other} feedback={feedback} current={current} /> :
        task.state === "done" ? <div className="flex min-h-72 flex-1 flex-col">
          <p className="px-4 pb-2 text-caption text-cf-text-muted">No snapshot for this result. Showing the live checkout.</p>
          <ReviewChanges task={task} hasPieces={pieces.length > 0} />
        </div> : null}
      <FeedbackPanel feedback={feedback} versions={versions} saved={saved} selected={selected} other={other} view={choose} />
      {!current && <div className="mt-auto flex items-center justify-end border-t border-cf-divider px-4 py-3">
        <Button type="button" variant="outline" size="sm" onClick={() => { choose(); }}>
          {saved ? "View v" + String(saved.version) : "View current result"} <ArrowRight aria-hidden />
        </Button>
      </div>}
      {canReview && !feedback.draft && <EmberReviewActions key={resultKey(task)} threadId={threadId} task={task} preview={saved ? "v" + String(saved.version) : "result"} />}
    </EmberReviews>
  );
}
