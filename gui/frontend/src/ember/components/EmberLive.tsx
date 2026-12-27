import { memo } from "react";
import { useShallow } from "zustand/react/shallow";
import { ArrowDown, CheckCircle2, Circle, CircleMinus, CirclePause, MessageCircleQuestion } from "lucide-react";
import { StatusCircle } from "@/components/status/StatusCircle";
import { useThreadCtx } from "@/components/thread/context";
import { Tip } from "@/components/ui/tooltip";
import { resultRowKey, type LiveRow } from "@/ember/lib/emberConversation";
import { liveStatus, type LiveTone } from "@/ember/lib/emberLive";
import { nextDecision } from "@/ember/lib/emberVisit";
import { cn } from "@/lib/utils";
import { getTimeline } from "@/stores/cite";
import { useEmberStore } from "@/ember/stores/ember";
import { openEmberBoard } from "@/ember/stores/emberPanel";
import { showEmberQuestion } from "@/ember/stores/emberAsk";

const icons: Record<Exclude<LiveTone, "working">, { Icon: typeof Circle; color: string }> = {
  needs: { Icon: MessageCircleQuestion, color: "text-cf-warning-text" },
  blocked: { Icon: CirclePause, color: "text-cf-warning-text" },
  queued: { Icon: Circle, color: "text-cf-text-muted" },
  done: { Icon: CheckCircle2, color: "text-cf-success-text" },
  cancelled: { Icon: CircleMinus, color: "text-cf-text-muted" },
};

/** A waiting worker's question comes to the front above the composer; the Board when no worker is named. */
const showQuestion = (worker: string, taskId: string) => {
  if (worker) showEmberQuestion(worker);
  else openEmberBoard(taskId);
};

/**
 * One task's line: its status, title and short status, live from the board. A click goes to
 * its card once a reply delivered it, to its question while a worker waits on the user, else
 * to the task on the Board.
 */
function Line({ id, card }: { id: string; card: boolean }) {
  const { threadId } = useThreadCtx();
  const family = useEmberStore(useShallow((s) => s.board?.tasks.filter((t) => t.id === id || t.parentId === id) ?? []));
  const task = family.find((t) => t.id === id);
  if (!task) return null;
  const { tone, label } = liveStatus(task, family);
  const go = () => {
    if (tone === "needs") showQuestion(nextDecision(family)?.worker ?? "", id);
    else if (card) getTimeline(threadId)?.showRow(resultRowKey(id), "start");
    else openEmberBoard(id);
  };
  const where = tone === "needs" ? "answer" : card ? "go to result" : "open on the Board";
  const { Icon, color } = tone === "working" ? { Icon: null, color: "" } : icons[tone];
  return (
    <button
      type="button"
      className="flex max-w-full min-w-0 cursor-pointer items-center gap-2 rounded-md px-2 py-1 text-left text-body-sm outline-none hover:bg-cf-control-hover focus-visible:ring-2 focus-visible:ring-cf-focus/50"
      data-testid="ember-live-line"
      data-task={id}
      data-tone={tone}
      aria-label={`${task.title}, ${label}, ${where}`}
      onClick={go}
    >
      {Icon ? <Icon aria-hidden className={cn("size-3.5 shrink-0", color)} /> : <StatusCircle tone="working" aria-hidden className="size-3.5 shrink-0" />}
      <Tip label={task.title} whenTruncated>
        <span className="max-w-[65%] shrink-0 truncate font-medium text-cf-text">{task.title}</span>
      </Tip>
      <Tip label={label} whenTruncated>
        <span className={cn("min-w-0 shrink-[3] truncate text-cf-text-muted", (tone === "needs" || tone === "blocked") && "text-cf-warning-text")}>{label}</span>
      </Tip>
      {card && tone !== "needs" && <ArrowDown aria-hidden className="size-3.5 shrink-0 text-cf-text-muted" />}
    </button>
  );
}

/** The slim lines under the reply that started work (ember/lib/emberConversation): one per task family. */
export const EmberLive = memo(function EmberLive({ row }: { row: LiveRow }) {
  return (
    <div className="flex flex-col items-start pt-1 pl-4 @max-[520px]/ember:pl-2.5" data-testid="ember-live" role="group" aria-label="Started work">
      {row.tasks.map((t) => <Line key={t.id} id={t.id} card={t.card} />)}
    </div>
  );
});
