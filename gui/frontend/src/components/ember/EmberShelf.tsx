import { useContext, useEffect, useMemo, useState } from "react";
import { ArrowLeft, ArrowUpRight, ChevronDown, ChevronUp, CircleCheck, CirclePause, Clock3, Focus, LoaderCircle, MessagesSquare, X } from "lucide-react";
import { ThreadContext } from "@/components/thread/context";
import { RequestPanel } from "@/components/thread/PendingPrompt";
import { useRequestSteps } from "@/components/thread/useRequestSteps";
import { Button } from "@/components/ui/button";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { Tip } from "@/components/ui/tooltip";
import { EMBER_INTERRUPTIONS, interruptions } from "@/lib/emberAttention";
import { shelfLabels, type ShelfEntry } from "@/lib/emberShelf";
import { cn } from "@/lib/utils";
import { useKeyboardReturn } from "@/shell/keyboardReturn";
import { useEmberStore } from "@/stores/ember";
import { openEmberBoard } from "@/stores/emberPanel";
import { useSettingValue } from "@/stores/settings";
import { openThread } from "@/stores/openThread";
import { startThreadWatch, useThreadPending, useThreadSynced, useThreadWatch } from "@/stores/thread";
import { useThreadsStore } from "@/stores/threads";
import { jumpToRequestItem } from "./requestJump";
import { useAgenda } from "./useAgenda";
import { EmberFocusContext } from "./useEmberFocus";
import type { useEmberShelf } from "./useEmberShelf";

type Shelf = ReturnType<typeof useEmberShelf>;

function Status({ status, label }: Pick<ShelfEntry, "status"> & { label?: string }) {
  const finished = status === "ready" || status === "reviewed";
  const running = status === "working" || status === "doing";
  const Icon = finished ? CircleCheck : running ? LoaderCircle : status === "queued" ? Clock3 : CirclePause;
  return (
    <span className={cn("flex min-w-0 items-center gap-1.5 text-caption text-cf-text-muted", status === "needs" && "text-cf-warning-text")}>
      {status === "needs" ? <span className="mx-0.5 size-1.5 shrink-0 rounded-full bg-cf-warning ring-3 ring-cf-warning/15" /> :
        <Icon aria-hidden className={cn("size-3.5 shrink-0", running && "text-cf-info-text", status === "working" && "motion-safe:animate-spin", finished && "text-cf-success-text")} />}
      <span className="truncate">{label ?? shelfLabels[status]}</span>
    </span>
  );
}

/** Watch only the worker being inspected. The board's question text is a
 * hint, never a request id. Only the worker's actual prompt can take input. */
function QuickAnswer({ worker, question, close }: { worker: string; question?: string; close: () => void }) {
  useEffect(() => startThreadWatch(worker), [worker]);
  const { error } = useThreadWatch(worker);
  const pending = useThreadPending(worker);
  const steps = useRequestSteps(pending, null);
  const synced = useThreadSynced(worker);
  const cwd = useThreadsStore((s) => s.byId[worker]?.worktreePath ?? "");
  const ctx = useMemo(() => ({ threadId: worker, cwd }), [worker, cwd]);
  const resolved = synced && steps.slots.length > 0 && !steps.current;
  useEffect(() => {
    if (resolved) close();
  }, [resolved, close]);
  if (!error && synced && steps.pending) {
    return (
      <ThreadContext.Provider value={ctx}>
        <div className="cf-thread" data-thread-id={worker}>
          <RequestPanel steps={steps} back={close} right={
            <Button variant="ghost" size="xs" onClick={() => { close(); openThread(worker); }}>Open thread<ArrowUpRight /></Button>
          } />
        </div>
      </ThreadContext.Provider>
    );
  }
  return (
    <div className="space-y-2">
      <p className="text-body">{question || "A worker needs your input."}</p>
      {error && <p role="alert" className="text-caption text-cf-warning-text">{error}</p>}
      <Button type="button" size="sm" variant="outline" onClick={() => { close(); openThread(worker); }}>
        Review in thread <ArrowUpRight aria-hidden />
      </Button>
    </div>
  );
}

const taskLabels = { done: "Done", cancelled: "Canceled", blocked: "Blocked", todo: "Queued", doing: "In progress" };

function QuickLook({ entry, threadId, close }: { entry: ShelfEntry; threadId: string; close: () => void }) {
  const pane = useContext(EmberFocusContext);
  const { request, tasks, lead, decision } = entry;
  const agenda = useAgenda();
  const active = pane?.target?.id === request.itemId;
  const error = useEmberStore((s) => s.error);
  const [missing, setMissing] = useState(false);
  // WatchBoard and the worker watch can resolve in either order.
  const [asked] = useState(decision?.worker);
  useEffect(() => {
    if (asked && asked !== decision?.worker) close();
  }, [asked, decision?.worker, close]);
  const roots = tasks.filter((task) => !task.parentId);
  const [selected, select] = useState(active && request.taskIds.includes(pane.taskId) ? pane.taskId : lead?.id ?? "");
  const destination = roots.find((task) => task.id === selected);
  const same = active && selected === pane.taskId;
  return (
    <div className="space-y-3 p-4 wrap-anywhere">
      <div className="flex items-start justify-between gap-2">
        <div>
          <h3 className="mb-1 text-body font-semibold">{request.title}</h3>
          <Status status={entry.status} />
        </div>
        <Button type="button" variant="ghost" size="icon-xs" aria-label="Close quick look" onClick={close}><X /></Button>
      </div>
      {entry.followUps.map((f) => (
        <Button key={f.id} type="button" variant="outline" size="sm" className="flex w-full justify-start"
          onClick={() => { close(); agenda?.show(f.id); }}>
          <span className="truncate">{f.question || f.title}</span><ArrowUpRight aria-hidden className="ml-auto" />
        </Button>
      ))}
      {error ? <p role="alert" className="text-caption text-cf-warning-text">Couldn’t refresh requests. {error}</p> :
        decision?.worker ? <QuickAnswer key={decision.worker} worker={decision.worker} question={decision.question} close={close} /> :
        decision ? <Button size="sm" variant="outline" onClick={() => { close(); openEmberBoard(decision.task.id); }}>Review on Board</Button> :
        <div className="space-y-2">{roots.map((task) => {
          const detail = task.outcome || task.thread?.reportSummary || task.detail;
          const pieces = tasks.filter((t) => t.parentId === task.id);
          const done = pieces.filter((t) => t.state === "done").length;
          return (
            <div key={task.id} className="space-y-1 text-body-sm">
              {roots.length > 1 ? (
                <label className="flex cursor-pointer items-center gap-2 font-medium">
                  <input type="radio" name="ember-result" checked={selected === task.id}
                    onChange={() => { select(task.id); }} />
                  {task.title}<span className="ml-auto shrink-0 text-caption text-cf-text-muted">{taskLabels[task.state]}</span>
                </label>
              ) : task.title !== request.title && <div className="font-medium">{task.title}</div>}
              {detail && <p className="selectable line-clamp-5 whitespace-pre-wrap text-cf-text-muted">{detail}</p>}
              {pieces.length > 0 && <p className="text-caption text-cf-text-muted">{done} of {pieces.length} subtasks complete</p>}
            </div>
          );
        })}</div>}
      {missing && <p role="status" className="text-caption text-cf-text-muted">The original message isn’t in the loaded conversation.</p>}
      <div className="flex flex-wrap items-center justify-between gap-2 border-t border-cf-divider pt-3">
        <Button type="button" variant="ghost" size="sm" onClick={() => {
          void jumpToRequestItem(threadId, request.itemId).then((ok) => { if (ok) close(); else setMissing(true); });
        }}><MessagesSquare aria-hidden />Show in chat</Button>
        {same ? <Button type="button" variant="outline" size="sm" disabled={pane.busy} onClick={() => { close(); pane.back(); }}>
          <ArrowLeft aria-hidden />Back to main chat
        </Button> : <Button type="button" variant="outline" size="sm" disabled={!pane || pane.busy || pane.stale || !!error || !destination}
          onClick={() => { close(); pane?.switchTo(selected, request.itemId); }}>
          <Focus aria-hidden />{active ? "View result" : pane?.target ? "Switch focus" : "Focus on request"}
        </Button>}
      </div>
    </div>
  );
}

function RequestSlot({ entry, shelf, threadId }: { entry: ShelfEntry; shelf: Shelf; threadId: string }) {
  const { request, status } = entry;
  const agenda = useAgenda();
  const { remember, onCloseAutoFocus } = useKeyboardReturn();
  const active = shelf.focused === request.itemId;
  const close = () => { shelf.open(""); };
  const label = request.title + ", " + shelfLabels[status] + (active ? ", in focus" : "");
  const only = !entry.lead && entry.followUps.length === 1 ? entry.followUps[0] : undefined;
  const badge = only?.state === "delivered" ? "Delivered" : only?.state === "missed" ? "Missed" : shelfLabels[status];
  if (only) return (
    <button type="button" className="cf-ember-request" aria-label={only.title + ", " + badge}
      data-status={status} aria-current={agenda?.selection === only.id || undefined} onClick={() => { agenda?.show(only.id); }}>
      <Tip label={only.title} whenTruncated><span className="truncate text-label font-medium">{only.title}</span></Tip>
      <Status status={status} label={badge} />
    </button>
  );
  return (
    <Popover open={shelf.peek === request.itemId} onOpenChange={(show) => { shelf.open(show ? request.itemId : ""); }}>
      <PopoverTrigger asChild>
        <button type="button" className="cf-ember-request" aria-label={label}
          aria-current={active || undefined} data-status={status} onMouseDown={(event) => { event.preventDefault(); }}>
          <span className="flex items-center gap-1.5 text-label font-medium">
            {active && <Focus className="size-3.5 shrink-0 text-cf-warning-text" aria-hidden />}
            <Tip label={request.title} whenTruncated><span className="truncate">{request.title}</span></Tip>
          </span>
          <Status status={status} />
        </button>
      </PopoverTrigger>
      <PopoverContent align="center" collisionPadding={12} aria-label={request.title} onOpenAutoFocus={remember} onCloseAutoFocus={onCloseAutoFocus}
        className={cn("max-h-[var(--radix-popover-content-available-height)] w-[min(24rem,100vw-24px)] overflow-y-auto overscroll-contain rounded-pane shadow-xl",
          entry.decision && "border-cf-warning/35 bg-linear-to-br from-cf-warning-surface to-transparent")}>
        <QuickLook entry={entry} threadId={threadId} close={close} />
      </PopoverContent>
    </Popover>
  );
}

function CatchUp({ shelf }: { shelf: Shelf }) {
  const mode = interruptions(useSettingValue(EMBER_INTERRUPTIONS));
  if (mode === "decisions" || !shelf.updates.length) return null;
  return (
    <div className="flex shrink-0 items-center gap-2 border-b border-cf-divider bg-cf-success-surface/40 px-3 py-1 text-caption">
      <CircleCheck aria-hidden className="size-3.5 shrink-0 text-cf-success-text" />
      <span className="shrink-0 font-medium">While you were focused</span>
      <div className="flex min-w-0 flex-1 gap-1 overflow-x-auto">
        {shelf.updates.map(({ request }) => (
          <Button type="button" size="xs" variant="ghost" className="max-w-full" key={request.itemId}
            onClick={() => { shelf.collapse(false); shelf.open(request.itemId); }}>
            <span className="truncate">{request.title} finished</span>
          </Button>
        ))}
      </div>
      <Button type="button" variant="ghost" size="icon-xs" onClick={shelf.dismiss} aria-label="Dismiss finished requests"><X /></Button>
    </div>
  );
}

export function EmberShelf({ shelf, threadId }: { shelf: Shelf; threadId: string }) {
  const { entries, visible, more, collapsed, collapse } = shelf;
  const agenda = useAgenda();
  const [overflow, showOverflow] = useState(false);
  if (overflow && (collapsed || !more.length)) showOverflow(false);
  if (entries.length < 2 && !entries[0]?.followUps.length) return null;
  const waiting = entries.filter((entry) => entry.status === "needs").length;
  const ready = entries.filter((entry) => entry.status === "ready").length;
  const running = entries.filter((entry) => entry.status === "working" || entry.status === "doing").length;
  const Toggle = collapsed ? ChevronDown : ChevronUp;
  return (
    <>
      <nav aria-label="Current requests" className="flex shrink-0 items-stretch border-b border-cf-divider px-2" data-testid="ember-shelf">
        {collapsed ? (
          <button type="button" className="flex min-w-0 flex-1 items-center gap-3 px-2 py-2 text-caption text-cf-text-muted hover:bg-cf-control-hover"
            onClick={() => { collapse(false); }}>
            <span className="font-medium text-cf-text">{entries.length} request{entries.length !== 1 && "s"}</span>
            {waiting > 0 && <span className="text-cf-warning-text">{waiting} need{waiting === 1 && "s"} you</span>}
            {ready > 0 && <span>{ready} ready</span>}
            {running > 0 && <span className="hidden @min-[480px]/ember:inline">{running} in progress</span>}
            {shelf.focused && <span className="ml-auto hidden truncate text-cf-warning-text @min-[600px]/ember:inline">
              In focus · {entries.find((entry) => entry.request.itemId === shelf.focused)?.request.title}
            </span>}
          </button>
        ) : (
          <>
            <div className="cf-ember-requests" data-count={visible.length}>
              {visible.map((entry) => <RequestSlot key={entry.request.itemId} entry={entry} shelf={shelf} threadId={threadId} />)}
            </div>
            {more.length > 0 && (
              <Popover open={overflow} onOpenChange={showOverflow}>
                <PopoverTrigger asChild><Button className="self-center" variant="ghost" size="xs" aria-label={String(more.length) + " more requests"}>+{more.length}</Button></PopoverTrigger>
                <PopoverContent className="max-h-[var(--radix-popover-content-available-height)] overflow-y-auto p-1.5" align="end" aria-label="More requests">
                  {more.map((entry) => (
                    <button type="button" key={entry.request.id} className="block w-full rounded-md px-3 py-2 text-left hover:bg-cf-control-hover"
                      onClick={() => {
                        showOverflow(false);
                        if (!entry.lead && entry.followUps.length === 1) agenda?.show(entry.followUps[0]?.id);
                        else shelf.open(entry.request.itemId);
                      }}>
                      <span className="block truncate text-label font-medium">{entry.request.title}</span><Status status={entry.status} />
                    </button>
                  ))}
                </PopoverContent>
              </Popover>
            )}
          </>
        )}
        <Button type="button" variant="ghost" size="icon-xs" className="self-center text-cf-text-muted" aria-expanded={!collapsed}
          aria-label={collapsed ? "Expand requests" : "Collapse requests"} onClick={() => { collapse(!collapsed); }}><Toggle /></Button>
      </nav>
      <CatchUp shelf={shelf} />
    </>
  );
}
