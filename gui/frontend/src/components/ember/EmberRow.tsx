import { useEffect, useRef, type Ref } from "react";
import { Workflow } from "lucide-react";
import { useShallow } from "zustand/react/shallow";
import { ContextMenu, ContextMenuContent, ContextMenuItem, ContextMenuTrigger } from "@/components/ui/context-menu";
import { emberStatusWords, needsInput } from "@/lib/ember";
import { statusToneText } from "@/lib/statusLine";
import { cn } from "@/lib/utils";
import {
  holdEmberBoard,
  useBlockedCount,
  useDoingCount,
  useFlameState,
  usePendingTimers,
  useRowTitle,
  useShownEmberThreadId,
  useToCheckCount,
  useWaitingThreads,
  useWaitingWords,
  useWorkingThreads,
} from "@/stores/ember";
import { EMBER_ROW_KEY, openEmber, openEmberBoard, openEmberSettings } from "@/stores/emberPanel";
import { useThreadsStore } from "@/stores/threads";
import { useUiStore } from "@/stores/ui";
import { EmberPlace } from "./place/EmberPlace";
import { useEmberSelected } from "./useEmberSelected";

/**
 * The pinned row puts the thread count next to Ember's name. The rail tooltip keeps
 * it inline after the task. The status uses the thread rows' colours: Needs input (or a budget stop's words) while a worker waits on the user, naming
 * that worker's task; Working only while a worker thread works; To check while a task
 * waits on Ember alone (its worker reported and is idle); Worker idle while a task is
 * doing with no one on it; Blocked while a task is blocked and nothing else goes on.
 */
export function EmberLine({ threadId, pinned = false, countRef }: { threadId: string; pinned?: boolean; countRef?: Ref<HTMLSpanElement> }) {
  const doing = useDoingCount();
  const toCheck = useToCheckCount();
  const t = useThreadsStore(
    useShallow((s) => {
      const x = s.byId[threadId];
      return x ? { state: x.state, status: x.status, statusReason: x.statusReason, statusChangedAtMs: x.statusChangedAtMs } : undefined;
    }),
  );
  const waiting = useWaitingThreads();
  const waitingWords = useWaitingWords();
  const blocked = useBlockedCount();
  const timers = usePendingTimers();
  const working = useWorkingThreads();
  const words = emberStatusWords(t, { working, toCheck, doing, waiting, waitingWords, blocked });
  const title = useRowTitle();
  const count = working > 0 && (
    <span className="inline-flex items-center gap-1 text-caption-sm text-cf-text-muted tabular-nums" data-testid="ember-row-threads" ref={countRef}>
      {pinned && <Workflow className="size-3" aria-hidden />}
      {working} {working === 1 ? "thread" : "threads"}
    </span>
  );
  return (
    <>
      {pinned && (
        <span className="flex items-center justify-between gap-1">
          <span className="truncate text-body font-semibold text-inherit" data-testid="ember-row-name">
            Ember
          </span>
          {count}
        </span>
      )}
      <span className="min-w-0 truncate text-caption-sm" data-testid="ember-row-line" data-needs-input={needsInput(words) || undefined}>
        <span className={statusToneText[words.tone]} data-testid="ember-row-status">
          {words.text}
        </span>
        {title && (
          <>
            <span aria-hidden> · </span>
            <span data-testid="ember-row-task">{title}</span>
          </>
        )}
        {!pinned && count && (
          <>
            <span aria-hidden> · </span>
            {count}
          </>
        )}
        {(words.text === "Blocked" ? blocked > 1 : blocked > 0) && (
          <>
            <span aria-hidden> · </span>
            <span className="tabular-nums" data-testid="ember-row-blocked">
              {blocked} blocked
            </span>
          </>
        )}
        {timers > 0 && (
          <>
            <span aria-hidden> · </span>
            <span className="tabular-nums" data-testid="ember-row-scheduled">
              {timers} scheduled
            </span>
          </>
        )}
      </span>
    </>
  );
}

/**
 * Ember's pinned row (docs/notes/ember-3-gui.md): under the menu pane, above the threads, while
 * Ember is on and its thread exists. The flame in its state, "Ember", and a line like a thread row's
 * status line. A click (or Enter from the thread list, whose arrows reach it) opens its
 * chat; its menu opens the board or Ember's settings. Never archived, snoozed or renamed.
 * Holds the board stream while shown.
 */
export function EmberRow() {
  const threadId = useShownEmberThreadId();
  if (!threadId) return null;
  return <EmberRowShown threadId={threadId} />;
}

function EmberRowShown({ threadId }: { threadId: string }) {
  useEffect(() => holdEmberBoard(), []);
  const flame = useFlameState(threadId);
  const selected = useEmberSelected(threadId);
  const count = useRef<HTMLSpanElement>(null);
  const cursor = useUiStore((s) => s.cursorKey === EMBER_ROW_KEY);
  return (
    <ContextMenu modal={false}>
      <ContextMenuTrigger asChild>
        <div
          id={`row-${EMBER_ROW_KEY}`}
          role="option"
          aria-selected={selected}
          data-testid="sidebar-ember"
          data-cursor={cursor || undefined}
          data-flame={flame}
          className={cn(
            "cf-ember-row flex h-12.5 shrink-0 cursor-default items-center gap-2.5 rounded-md px-2 select-none [--wails-draggable:no-drag]",
            selected ? "bg-cf-sidebar-row-selected text-cf-sidebar-foreground" : "text-cf-sidebar-foreground/90 hover:bg-cf-sidebar-row-hover",
            // The keyboard cursor while the thread list has focus (its arrows reach this row).
            cursor && "[[data-testid=sidebar-body]:has([data-testid=thread-list]:focus)_&]:ring-1 [[data-testid=sidebar-body]:has([data-testid=thread-list]:focus)_&]:ring-cf-focus [[data-testid=sidebar-body]:has([data-testid=thread-list]:focus)_&]:ring-inset",
          )}
          onClick={() => {
            useUiStore.getState().setCursor(null);
            openEmber(threadId);
          }}
        >
          <EmberPlace name="row" size="row" state={flame} count={count} />
          <span className="flex min-w-0 flex-1 flex-col gap-0.5">
            <EmberLine threadId={threadId} pinned countRef={count} />
          </span>
        </div>
      </ContextMenuTrigger>
      <EmberRowMenu threadId={threadId} />
    </ContextMenu>
  );
}

/** Ember's row's menu (also the rail's flame's, sidebar/rail): the board, Ember's settings. */
export function EmberRowMenu({ threadId }: { threadId: string }) {
  return (
    <ContextMenuContent data-testid="ember-row-menu">
      <ContextMenuItem
        onSelect={() => {
          openEmber(threadId);
          openEmberBoard();
        }}
      >
        Open board
      </ContextMenuItem>
      <ContextMenuItem onSelect={openEmberSettings}>Settings</ContextMenuItem>
    </ContextMenuContent>
  );
}
