/**
 * Ember in the GUI: its board, from one shared EmberService.WatchBoard stream while
 * something on screen shows it (the pinned sidebar row, the chat, the Board panel), the
 * resident thread's id, ember.enabled, and the Board panel's scroll target.
 */
import { useMemo } from "react";
import { create } from "zustand";
import type { EmberBoardView, EmberTaskView, EmberTimerView } from "@/ember/api/ember";
import { watchEmberBoard } from "@/ember/api/ember";
import { invalidateOnTransportError } from "@/api/endpoint";
import { runStream } from "@/api/stream";
import {
  blockedTasks,
  boardSections,
  flameState,
  headerSummary,
  linkMeta,
  rowTitle,
  unclosedTasks,
  waitingThreads,
  waitingWords,
  workingThreads,
  type FlameState,
  type HeaderDot,
  type Words,
} from "@/ember/lib/ember";
import type { CitationBody } from "@/lib/citation";
import { celebrationBag, watchFinish, type Celebration } from "@/ember/lib/emberFinish";
import { quotedRequest } from "@/ember/lib/emberReply";
import { useSettingsStore } from "@/stores/settings";
import { waitingFollowUps } from "@/ember/lib/emberFollowUps";
import { useThreadsStore, type ThreadsData } from "@/stores/threads";

/** The resident's name the daemon gives Ember's thread (Thread.resident_name). */
export const EMBER_RESIDENT = "ember";
/** The setting that turns Ember on. */
export const EMBER_ENABLED = "ember.enabled";

interface EmberState {
  /** The last reset observed here, including a local result that beat the board. */
  reset: { threadId: string; resetId: string; archived?: boolean } | null;
  /** Only a change is played, by the flame that is active at that instant. */
  lastCelebration: Celebration | null;
  /** The last board WatchBoard sent; null before the first (or with no stream ever opened). */
  board: EmberBoardView | null;
  /** Why the stream retries; null while it is fine. */
  error: string | null;
  /** Counts the runs of boards that follow each other. The first of a run (a new stream, or one after a retry) tells how things are, not what just happened. */
  run: number;
  /** The task the Board panel scrolls to (a task link's click), bumped by seq for a repeat click. */
  focus: { id: string; seq: number } | null;
}

export const useEmberStore = create<EmberState>()(() => ({ reset: null, board: null, error: null, run: 0, focus: null, lastCelebration: null }));

const NO_TASKS: readonly EmberTaskView[] = [];
const NO_TIMERS: readonly EmberTimerView[] = [];

// ---------- the board stream ----------

const nextCelebration = celebrationBag();
let holders = 0;
let stop: (() => void) | null = null;

/**
 * Holds the board stream for a view that shows it, opening it for the first holder and
 * closing it after the last: one WatchBoard however many views show Ember. Returns the
 * release (harmless twice).
 */
export function holdEmberBoard(): () => void {
  holders++;
  if (stop === null) {
    const finished = watchFinish();
    let live: EmberBoardView | null = null;
    const unlisten = useThreadsStore.subscribe((now, before) => {
      const id = live?.status.threadId;
      if (id && now.byId[id] !== before.byId[id] && finished(live, now.byId[id])) {
        useEmberStore.setState({ lastCelebration: nextCelebration() });
      }
    });
    const close = runStream<EmberBoardView>({
      open: (signal) => watchEmberBoard(signal),
      onEvent: (board) => {
        // Only an identified resident supplies a baseline for the next finish.
        const id = "status" in board ? board.status.threadId : "";
        // Board pushes also carry worker activity. Keep the journal's schedule
        // stable across those pushes. A change always has a new revision or
        // a new immutable proposal ID.
        if (live && id === live.status.threadId && live.resetId === board.resetId) {
          // A reset reply or another window can get ahead of this stream.
          // Ignore any queued updates from the previous conversation.
          const { reset } = useEmberStore.getState();
          if (reset?.threadId === id && reset.resetId !== board.resetId) return;
          const entries = live.followUps;
          const proposals = live.followUpProposals;
          if (entries && entries.length === board.followUps?.length &&
            entries.every((f, i) => f.id === board.followUps?.[i]?.id && f.revision === board.followUps[i].revision)) {
            board = { ...board, followUps: entries };
          }
          if (proposals && proposals.length === board.followUpProposals?.length &&
            proposals.every((p, i) => p.id === board.followUpProposals?.[i]?.id)) {
            board = { ...board, followUpProposals: proposals };
          }
        }
        const first = live === null;
        live = id ? board : null;
        const celebrate = finished(live, id ? useThreadsStore.getState().byId[id] : undefined);
        useEmberStore.setState((s) => ({ board, error: null, run: first ? s.run + 1 : s.run, ...(celebrate && { lastCelebration: nextCelebration() }) }));
      },
      onStatus: (status, err) => {
        if (status === "retrying") {
          live = null;
          finished(null, undefined);
          useEmberStore.setState({ error: err ?? "the board's stream ended" });
        }
      },
      onError: invalidateOnTransportError,
    });
    stop = () => {
      unlisten();
      close();
    };
  }
  let released = false;
  return () => {
    if (released) return;
    released = true;
    holders--;
    if (holders > 0) return;
    stop?.();
    stop = null;
  };
}

// ---------- selectors ----------

/** ember.enabled from the settings snapshot (off until a snapshot says "true"). */
export function useEmberEnabled(): boolean {
  return useSettingsStore((s) => s.snapshot?.values[EMBER_ENABLED] === "true");
}

/** Ember's thread id from the thread list (a resident, so among the owned threads); "" while it has none. */
export function emberThreadOf(s: ThreadsData): string {
  return (s.owned ?? []).find((id) => s.byId[id]?.resident === EMBER_RESIDENT) ?? "";
}

export function useEmberThreadId(): string {
  return useThreadsStore(emberThreadOf);
}

export function useEmberResetId(threadId: string): string {
  return useEmberStore(({ reset, board }) => reset?.threadId === threadId ? reset.resetId :
    board?.status.threadId === threadId ? board.resetId ?? "" : "");
}

/** Ember's thread when Ember is on and has one: the pinned row shows then; "" otherwise. */
export function useShownEmberThreadId(): string {
  const enabled = useEmberEnabled();
  const id = useEmberThreadId();
  return enabled ? id : "";
}

/** Whether a thread is Ember's (its chat replaces the thread pane). */
export function useIsEmberThread(threadId: string): boolean {
  return useThreadsStore((s) => s.byId[threadId]?.resident === EMBER_RESIDENT);
}

export function useEmberTasks(): readonly EmberTaskView[] {
  return useEmberStore((s) => s.board?.tasks ?? NO_TASKS);
}

/**
 * The request a message to Ember continues, from the task or request it quotes (ember/lib/emberReply
 * quotedRequest), read at send; null when it quotes none or this is not Ember's thread.
 */
export function getQuotedRequest(threadId: string, cites: readonly Pick<CitationBody, "threadId" | "text">[]): string | null {
  const board = useEmberStore.getState().board;
  if (!board || !("status" in board) || board.status.threadId !== threadId || !cites.length) return null;
  return quotedRequest(threadId, cites, board.requests ?? [], new Map(board.tasks.map((t) => [t.id, t.parentId])));
}

/** How many tasks are doing, whatever their workers do (the pinned row's "Worker idle"). */
export function useDoingCount(): number {
  return useEmberStore((s) => s.board?.tasks.filter((t) => t.state === "doing").length ?? 0);
}

/** How many timers Ember has pending (the board's Scheduled section). */
export function pendingTimers(board: EmberBoardView | null): number {
  return board?.timers.length ?? 0;
}

/** The chat header's "1 needs you · 2 threads working · 1 blocked · 1 queued". */
export function useHeaderSummary(): string {
  return useEmberStore((s) => headerSummary(s.board?.tasks ?? NO_TASKS, pendingTimers(s.board), waitingFollowUps(s.board).length).text);
}

/** The chat header's dot: amber while something waits on the user, sky while workers run. */
export function useHeaderDot(): HeaderDot {
  return useEmberStore((s) => headerSummary(s.board?.tasks ?? NO_TASKS, pendingTimers(s.board), waitingFollowUps(s.board).length).dot);
}

/** The pinned row's middle part: the waiting worker's task, else the first doing task, else the first blocked one. */
export function useRowTitle(): string {
  return useEmberStore((s) => waitingFollowUps(s.board)[0]?.title ?? rowTitle(s.board?.tasks ?? NO_TASKS));
}

/** Blocked tasks no worker of which waits on the user (the row's Blocked, the header's "N blocked"). */
export function useBlockedCount(): number {
  return useEmberStore((s) => blockedTasks(s.board?.tasks ?? NO_TASKS));
}

/** The pending timers' count (the row's "N scheduled"). */
export function usePendingTimers(): number {
  return useEmberStore((s) => pendingTimers(s.board));
}

/** The first waiting worker's words ("Needs input", "Stopped at budget · $0.21"), as text and tone; null when none waits. */
export function useWaitingWords(): Words | null {
  const text = useEmberStore((s) => waitingWords(s.board?.tasks ?? NO_TASKS)?.text ?? "");
  const tone = useEmberStore((s) => waitingWords(s.board?.tasks ?? NO_TASKS)?.tone ?? "muted");
  return useMemo(() => (text ? { text, tone } : null), [text, tone]);
}

/** Worker threads working now (leads' teams included): the flame's working state, the row's Working and "N threads". */
export function useWorkingThreads(): number {
  return useEmberStore((s) => workingThreads(s.board?.tasks ?? NO_TASKS));
}

/** Tasks waiting on Ember alone: a worker reported and is idle, or a parent's pieces all closed (the row's To check). */
export function useToCheckCount(): number {
  return useEmberStore((s) => unclosedTasks(s.board?.tasks ?? NO_TASKS));
}

/** Worker threads (leads' teams included) waiting on the user's answer: the row's Needs input, Ember's attention. */
export function useWaitingThreads(): number {
  return useEmberStore((s) => waitingThreads(s.board?.tasks ?? NO_TASKS) + waitingFollowUps(s.board).length);
}

/** A task link's words after its title, joined ("in progress · 3 pieces · 2 working"); "" for a task not on the board. */
export function useLinkMeta(taskId: string): string {
  return useEmberStore((s) => linkMeta(s.board?.tasks ?? NO_TASKS, taskId).parts.join(" · "));
}

/** Whether one of a linked task's workers waits on the user (its words read "needs you", amber). */
export function useLinkWaiting(taskId: string): boolean {
  return useEmberStore((s) => linkMeta(s.board?.tasks ?? NO_TASKS, taskId).waiting);
}

/** A linked task's title on the board now (Ember may have renamed it since); "" for a task not on the board. */
export function useLinkTitle(taskId: string): string {
  return useEmberStore((s) => s.board?.tasks.find((t) => t.id === taskId)?.title ?? "");
}

/** A linked done task's branch (ember task done --branch); "" otherwise. */
export function useLinkBranch(taskId: string): string {
  return useEmberStore((s) => {
    const t = s.board?.tasks.find((x) => x.id === taskId);
    return t?.state === "done" ? t.branch : "";
  });
}

/** The Board panel's header counts: cards in progress and up next, and Ember's pending timers. */
export function useBoardCounts(now: number): { inProgress: number; upNext: number; scheduled: number } {
  const inProgress = useEmberStore((s) => boardSections(s.board?.tasks ?? NO_TASKS, now).inProgress.length);
  const upNext = useEmberStore((s) => boardSections(s.board?.tasks ?? NO_TASKS, now).upNext.length);
  const scheduled = useEmberStore((s) => s.board?.timers.length ?? 0);
  return { inProgress, upNext, scheduled };
}

/** Ember's pending timers, soonest first (the Board's Scheduled section). */
export function useEmberTimers(): readonly EmberTimerView[] {
  return useEmberStore((s) => s.board?.timers ?? NO_TIMERS);
}

// ---------- the Board panel's target ----------

/** Asks the Board panel to scroll to a task (and mark it). */
export function focusEmberTask(id: string): void {
  useEmberStore.setState((s) => ({ focus: { id, seq: (s.focus?.seq ?? 0) + 1 } }));
}

// ---------- the flame ----------

/**
 * The flame's state for Ember's thread (ember/lib/ember flameState): working only while a
 * worker thread works, not while a task is doing with its worker idle. A primitive, so a
 * view re-renders only when it changes.
 */
export function useFlameState(threadId: string): FlameState {
  const working = useWorkingThreads();
  const waiting = useWaitingThreads();
  const state = useThreadsStore((s) => s.byId[threadId]?.state ?? "unknown");
  const status = useThreadsStore((s) => s.byId[threadId]?.status ?? "unknown");
  return flameState(threadId ? { state, status } : undefined, working, waiting);
}

// ---------- attention ----------

/**
 * Ember's thread when it needs the user (any need the daemon gives it: a prompt, a reply not
 * seen yet; or a worker of its board waiting on an answer: `workersWaiting`) and Ember is on; ""
 * otherwise.
 * cmd+shift+a reaches it first (its row is the sidebar's first);
 * the Dock applies its own interruption preference. A worker's prompt
 * stays until it is answered: opening Ember's chat does not clear it.
 */
export function emberAttentionId(threads: ThreadsData, enabled: boolean, workersWaiting = 0): string {
  const id = enabled ? emberThreadOf(threads) : "";
  const t = id ? threads.byId[id] : undefined;
  return t && (t.needs !== undefined || workersWaiting > 0) ? id : "";
}

export function getEmberAttentionId(): string {
  const board = useEmberStore.getState().board;
  const waiting = waitingThreads(board?.tasks ?? NO_TASKS) + waitingFollowUps(board).length;
  return emberAttentionId(useThreadsStore.getState(), useSettingsStore.getState().snapshot?.values[EMBER_ENABLED] === "true", waiting);
}

