import { createContext, useContext, useMemo, useRef, useState, type ReactNode } from "react";
import { useShallow } from "zustand/react/shallow";
import { FileSearch, X } from "lucide-react";
import type { EmberTaskView } from "@/ember/api/ember";
import { frame } from "@/components/thread/cite/reveal";
import { useThreadCtx } from "@/components/thread/context";
import { Button } from "@/components/ui/button";
import { Dialog, DialogClose, DialogContent, DialogDescription, DialogTitle } from "@/components/ui/dialog";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Tip } from "@/components/ui/tooltip";
import { getTimeline } from "@/stores/cite";
import { useEmberStore } from "@/ember/stores/ember";
import { ReviewChanges } from "./ReviewChanges";
import { EmberReviewActions } from "./EmberReviewActions";

type Source = { taskId: string; rowKey: string };
const ReviewContext = createContext<{ open: (s: Source) => void; register: (id: string, button: HTMLButtonElement) => () => void } | null>(null);

export function ReviewButton({ task, rowKey }: { task: EmberTaskView; rowKey: string }) {
  const review = useContext(ReviewContext);
  return (
    <Button
      type="button" size="xs" variant="outline" className="ml-auto gap-1.5 text-cf-text"
      aria-label={`Review ${task.title}`} aria-haspopup="dialog"
      onClick={() => { review?.open({ taskId: task.id, rowKey }); }}
      ref={(button) => button ? review?.register(task.id, button) : undefined}
    >
      <FileSearch aria-hidden /> Review
    </Button>
  );
}

/** Keep the modal outside the virtual list. Resizing or new messages can unmount
 * the original button, in which case bring its row back before returning focus. */
export function EmberReviewHost({ children }: { children: ReactNode }) {
  const { threadId } = useThreadCtx();
  const [source, open] = useState<Source | null>(null);
  const buttons = useRef(new Map<string, HTMLButtonElement>());
  const context = useMemo(() => ({
    open,
    register(id: string, button: HTMLButtonElement) {
      buttons.current.set(id, button);
      return () => { buttons.current.delete(id); };
    },
  }), []);
  async function restore(source: Source) {
    // After a resize, remeasuring earlier messages can unmount even a visible
    // trigger. Let the virtual list settle before handing it keyboard focus.
    const timeline = getTimeline(threadId);
    if (timeline) {
      let lastTop = NaN;
      for (let i = 0; i < 10; ++i) {
        const height = timeline.scroller.scrollHeight;
        if (!timeline.showRow(source.rowKey)) return;
        await frame();
        await frame();
        const top = buttons.current.get(source.taskId)?.getBoundingClientRect().top ?? NaN;
        if (getTimeline(threadId) !== timeline || document.activeElement !== document.body) return;
        if (height === timeline.scroller.scrollHeight && lastTop === top) break;
        lastTop = top;
      }
    }
    buttons.current.get(source.taskId)?.focus({ preventScroll: true });
  }
  return (
    <ReviewContext.Provider value={context}>
      {children}
      {source && (
        <Dialog open onOpenChange={() => { open(null); }}>
          <DialogContent
            size="sheet"
            className="h-auto max-h-[calc(100dvh-2rem)] w-[min(1120px,calc(100vw-2rem))] overflow-y-auto bg-cf-surface-raised text-cf-text sm:max-h-[min(800px,calc(100dvh-6rem))] sm:w-[min(1120px,calc(100vw-6rem))]"
            onCloseAutoFocus={(e) => {
              e.preventDefault();
              if (!useEmberStore.getState().board?.tasks.some((t) => t.id === source.taskId && t.state === "done")) return;
              void restore(source);
            }}
          >
            <ReviewBody taskId={source.taskId} onSent={() => { open((current) => current === source ? null : current); }} />
          </DialogContent>
        </Dialog>
      )}
    </ReviewContext.Provider>
  );
}

/** Key the selection by task id, never by position, title or worker. A board update
 * can remove or reopen a piece while the user is reading its work. */
function ReviewBody({ taskId, onSent }: { taskId: string; onSent: () => void }) {
  const { threadId } = useThreadCtx();
  const [id, select] = useState(taskId);
  const tasks = useEmberStore(useShallow((s) => s.board?.tasks.filter((t) => (t.id === taskId || t.parentId === taskId) && t.state === "done") ?? []));
  const boardError = useEmberStore((s) => s.error);
  const selected = tasks.find((t) => t.id === id);
  return (
    <>
      <header className="flex shrink-0 flex-wrap items-center gap-x-3 gap-y-2 border-b border-cf-divider px-4 py-3">
        <DialogTitle className="flex items-center gap-2"><FileSearch className="size-4 text-cf-text-muted" aria-hidden />Review</DialogTitle>
        {tasks.length > 1 || (!selected && tasks.length > 0) ? (
          <Select value={selected?.id ?? ""} onValueChange={select}>
            <SelectTrigger aria-label="Completed task" className="order-last min-w-0 max-w-full basis-full sm:order-none sm:max-w-[calc(100%-9rem)] sm:basis-auto">
              <SelectValue placeholder="Choose a task" />
            </SelectTrigger>
            <SelectContent align="start" className="max-w-[calc(100vw-2rem)]">
              {tasks.map((t) => (
                <SelectItem key={t.id} value={t.id} textValue={t.title}>
                  <span className="min-w-0 truncate">{t.title}</span>
                  <span className="shrink-0 font-mono text-caption-sm">{t.id}</span>
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        ) : selected ? (
          <Tip label={selected.title} whenTruncated>
            <span className="min-w-0 flex-1 truncate text-subheading">{selected.title}</span>
          </Tip>
        ) : null}
        <DialogClose asChild>
          <Button type="button" variant="ghost" size="icon-sm" className="ml-auto" aria-label="Close review"><X aria-hidden /></Button>
        </DialogClose>
      </header>
      {boardError && <p role="alert" className="px-4 pt-3 text-caption wrap-anywhere text-cf-warning-text">Task details may be out of date. {boardError}</p>}
      {selected ? (
        <TaskReview key={selected.id} task={selected} hasPieces={!selected.parentId && tasks.length > 1} />
      ) : (
        <DialogDescription role="status" className="p-4">This task is no longer available for review. {tasks.length > 0 && "Choose another completed task."}</DialogDescription>
      )}
      {selected && <EmberReviewActions threadId={threadId} task={selected} onSent={onSent} />}
    </>
  );
}

function TaskReview({ task, hasPieces }: { task: EmberTaskView; hasPieces: boolean }) {
  const report = task.thread?.reportStatus === "done" && !task.thread.removed ? task.thread.reportSummary : "";
  return (
    <>
      <DialogDescription className="selectable max-h-[24dvh] shrink-0 overflow-y-auto px-4 py-3 text-body-sm wrap-anywhere whitespace-pre-wrap text-cf-text" tabIndex={0}>
        {task.outcome || report || "No outcome was recorded."}
      </DialogDescription>
      <ReviewChanges task={task} hasPieces={hasPieces} />
    </>
  );
}
