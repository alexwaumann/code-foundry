import { useEffect, useMemo, useState, useSyncExternalStore } from "react";
import { ArrowDown, ArrowUpRight, ChevronDown, CircleCheck, CirclePause, Clock3, MessageCircleQuestion, ShieldAlert, SlidersHorizontal, X } from "lucide-react";
import { isPageAttended, onPageStateChange } from "@/api/stream";
import { Button } from "@/components/ui/button";
import { Tip } from "@/components/ui/tooltip";
import type { TimelineBridge } from "@/components/thread/timelineBridge";
import { EMBER_INTERRUPTIONS, interruptions } from "@/lib/emberAttention";
import { nextDecision, replyCount, sinceVisit, visit, type EmberVisit } from "@/lib/emberVisit";
import { cn } from "@/lib/utils";
import { useEmberStore, useEmberTasks } from "@/stores/ember";
import { openEmberBoard, openEmberSettings } from "@/stores/emberPanel";
import { openNeedsPopup } from "@/stores/needs";
import { openThread } from "@/stores/openThread";
import { isRecord } from "@/stores/persisted";
import { useSettingValue } from "@/stores/settings";
import { structOf, useOpenRequests, useThreadStore, useThreadSynced } from "@/stores/thread";

function checkpointKey(id: string): string {
  return "code-foundry.ember-visit.v1." + id;
}

function readVisit(id: string): EmberVisit | null {
  try {
    const value: unknown = JSON.parse(localStorage.getItem(checkpointKey(id)) ?? "null");
    if (isRecord(value) && typeof value.end === "string" && isRecord(value.tasks)) {
      const tasks: Record<string, string> = {};
      for (const [key, mark] of Object.entries(value.tasks)) {
        if (typeof mark !== "string") return null;
        tasks[key] = mark;
      }
      return { end: value.end, tasks };
    }
  } catch {
    // Storage is optional.
  }
  return null;
}

function rememberVisit(id: string): void {
  const board = useEmberStore.getState().board;
  const log = useThreadStore.getState().logs[id];
  if (!log || board?.status.threadId !== id) return;
  let end = "";
  for (let i = log.order.length - 1; i >= 0; i--) {
    const key = log.order[i];
    if (key && log.byId[key]?.kind === "turnEnd") {
      end = key;
      break;
    }
  }
  try {
    localStorage.setItem(checkpointKey(id), JSON.stringify(visit(board.tasks, end)));
  } catch {
    // No checkpoint if the window has no storage.
  }
}

function recap(id: string) {
  const before = readVisit(id);
  const board = useEmberStore.getState().board;
  const log = useThreadStore.getState().logs[id];
  if (!before || !log || board?.status.threadId !== id) return null;
  const index = before.end ? log.order.lastIndexOf(before.end) : -1;
  // A replaced log has no anchor. Never pass old history off as new.
  const items = before.end && index < 0 ? [] : log.order.slice(index + 1).flatMap((key) => {
    const item = log.byId[key];
    return item ? [structOf(item)] : [];
  });
  return { before, tasks: board.tasks, replies: replyCount(items) };
}

type VisitProps = { threadId: string; bridge: TimelineBridge };

/** One snapshot per visit. Ordinary live updates keep using the cards in the conversation. */
function VisitSummary({ threadId, bridge }: VisitProps) {
  const [snapshot, setSnapshot] = useState(() => recap(threadId));
  const mode = interruptions(useSettingValue(EMBER_INTERRUPTIONS));
  const changes = useMemo(() => snapshot && sinceVisit(snapshot.before, snapshot.tasks, snapshot.replies, mode), [snapshot, mode]);
  const [expanded, setExpanded] = useState(false);
  useEffect(() => {
    const leave = () => { rememberVisit(threadId); };
    window.addEventListener("pagehide", leave);
    return () => {
      window.removeEventListener("pagehide", leave);
      leave();
    };
  }, [threadId]);
  if (!changes) return null;
  const dismiss = () => { setSnapshot(null); };
  return (
    <div className="shrink-0 border-b border-cf-divider bg-cf-surface-raised/50 px-3 py-1" data-testid="ember-recap">
      <div className="flex items-center gap-1">
        <button
          type="button"
          aria-expanded={expanded}
          className="flex min-w-0 flex-1 items-center gap-2 rounded-md px-1 py-1 text-left text-caption text-cf-text-muted hover:bg-cf-control-hover"
          onClick={() => { setExpanded(!expanded); }}
        >
          <Clock3 aria-hidden className="size-3.5 shrink-0" />
          <span className="shrink-0 font-medium text-cf-text">Since you left</span>
          <span className="truncate">{changes.summary}</span>
          <ChevronDown aria-hidden className={cn("ml-auto size-3.5 shrink-0", expanded && "rotate-180")} />
        </button>
        <Tip label="Adjust Ember’s updates">
          <Button type="button" variant="ghost" size="icon-xs" aria-label="Adjust Ember’s updates" onClick={openEmberSettings}><SlidersHorizontal /></Button>
        </Tip>
        <Tip label="Dismiss update">
          <Button type="button" variant="ghost" size="icon-xs" aria-label="Dismiss update" onClick={dismiss}><X /></Button>
        </Tip>
      </div>
      {expanded && (
        <div className="max-h-32 overflow-y-auto pb-1 text-caption">
          {changes.replies > 0 && (
            <Button variant="ghost" size="xs" onClick={() => { bridge.jump(); dismiss(); }}>
              <ArrowDown aria-hidden />Go to latest reply
            </Button>
          )}
          {changes.changed.map(({ task, subtasks }) => (
            <button
              key={task.id}
              type="button"
              className="flex w-full items-center gap-2 rounded-md px-1 py-1.5 text-left hover:bg-cf-control-hover"
              onClick={() => { if (openEmberBoard(task.id)) dismiss(); }}
            >
              {task.state === "done" ? <CircleCheck aria-hidden className="size-3.5 shrink-0 text-cf-success-text" /> :
                task.state === "blocked" ? <CirclePause aria-hidden className="size-3.5 shrink-0 text-cf-warning-text" /> : <span className="w-3.5 shrink-0" />}
              <span className="min-w-0">
                <span className="flex items-baseline gap-2">
                  <span className="truncate font-medium text-cf-text">{task.title}</span>
                  {subtasks > 0 && <span className="shrink-0 text-cf-text-muted">{subtasks} {subtasks === 1 ? "subtask" : "subtasks"} finished</span>}
                </span>
                {task.outcome && <span className="line-clamp-2 text-cf-text-muted">{task.outcome}</span>}
              </span>
              <span className="ml-auto shrink-0 text-cf-text-muted">{{ done: "Finished", cancelled: "Cancelled", doing: "In progress", todo: "Queued", blocked: "Blocked" }[task.state]}</span>
            </button>
          ))}
        </div>
      )}
    </div>
  );
}

/** Wait for the resident snapshot, including on a return to a cached conversation. */
export function EmberRecap(props: VisitProps) {
  const attended = useSyncExternalStore(onPageStateChange, isPageAttended);
  const synced = useThreadSynced(props.threadId);
  const ready = useEmberStore((s) => s.board?.status.threadId === props.threadId);
  return attended && synced && ready ? <VisitSummary key={props.threadId} {...props} /> : null;
}

/** A real question or permission belongs to its worker. Only its request UI can answer it. */
export function EmberDecision({ shown }: { shown?: ReadonlySet<string> }) {
  const tasks = useEmberTasks();
  const decision = nextDecision(shown?.size ? tasks.filter((task) => !shown.has(task.id)) : tasks);
  const [request] = useOpenRequests(decision?.worker ?? "");
  if (!decision) return null;
  const { worker, task, title, question, count } = decision;
  const detail = request?.summary || question;
  const Icon = request && !request.question ? ShieldAlert : MessageCircleQuestion;
  return (
    <div className="pb-2" data-testid="ember-decision">
      <button
        type="button"
        className="flex w-full items-center gap-3 rounded-lg border border-cf-warning/25 bg-cf-surface bg-linear-to-r from-cf-warning-surface to-transparent px-3 py-2 text-left hover:border-cf-warning/60"
        onClick={() => {
          if (request) openNeedsPopup(worker, null, request.requestId);
          else if (worker) openThread(worker);
          else openEmberBoard(task.id);
        }}
      >
        <Icon aria-hidden className="size-4 shrink-0 text-cf-warning-text" />
        <span className="min-w-0 flex-1">
          <span className="block truncate text-caption font-medium text-cf-warning-text">
            {count === 1 ? "Needs your input" : `${String(count)} threads need you`}{detail && ` · ${title}`}
          </span>
          <span className="block truncate text-body">{detail || title}</span>
        </span>
        <span className="flex items-center gap-1 text-label">Review <ArrowUpRight aria-hidden className="size-3.5" /></span>
      </button>
    </div>
  );
}
