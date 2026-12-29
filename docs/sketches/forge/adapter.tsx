// The components imported from the app expect a window, selected resident, board and
// thread index. Give them a projection of this sketch only, never a live connection.
import { create } from "zustand";
import { NodeViewWrapper, type NodeViewProps } from "@tiptap/react";
import type { EmberBoardView, EmberTaskView } from "@/ember/api/ember";
import type { FlameState } from "@/ember/lib/ember";
import { state, stats, team, thread, type Model } from "./model";

export const EMBER_ENABLED = "ember.enabled";
export const useSettingsStore = create(() => ({ snapshot: { values: { [EMBER_ENABLED]: "true" } } }));
export const useUiStore = create(() => ({ selection: "" }));
export const useThreadsStore = create(() => ({
  owned: "",
  byId: {} as Record<string, { name: string; status: string }>,
}));
export const useEmberStore = create(() => ({
  board: null as EmberBoardView | null,
  error: null,
  run: 1,
  lastCelebration: "",
  flame: "idle" as FlameState,
}));
// Resolve the rest of EmberRow's imports without including any live panel commands.
// Only the pure status line is mounted, so a newly reachable action should fail loudly.
export const EMBER_VIEW = "ember";
export const EMBER_ROW_KEY = "resident";
function unavailable(): never {
  throw new Error("The sketch only uses EmberLine");
}
export { unavailable as holdEmberBoard, unavailable as openEmber, unavailable as openEmberBoard, unavailable as openEmberSettings };
// EmberLine reads these counts for the original resident in the upgrade preview.
export const useDoingCount = () => useEmberStore((s) => s.board?.status.counts.doing ?? 0);
export const useWorkingThreads = useDoingCount;
export const useRowTitle = () => useEmberStore((s) => s.board?.tasks.find((t) => t.state === "doing")?.title);
export const useWaitingThreads = () => useEmberStore((s) => s.board?.status.counts.blocked ?? 0);
export const useToCheckCount = () => useEmberStore((s) => s.board?.status.counts.todo ?? 0);
export const useWaitingWords = () => null;
export const usePendingTimers = () => 0;
export const useBlockedCount = () => 0;
export const useShellPane = () => null;
export const emberThreadOf = () => "forge";
export const useShownEmberThreadId = emberThreadOf;
export const useFlameState = () => useEmberStore((s) => s.flame);
export const selectionIsEmber = (id: string) => Boolean(id);
export const isPageVisible = () => !document.hidden;
export const isPageAttended = () => isPageVisible() && document.hasFocus();
export function onVisibilityChange(fn: (visible: boolean) => void) {
  const check = () => fn(isPageVisible());
  document.addEventListener("visibilitychange", check);
  return () => document.removeEventListener("visibilitychange", check);
}
export const onPageStateChange = onVisibilityChange;
export const useCanOpenAgents = () => false;
const useCards = create<Record<string, boolean>>(() => ({}));
export const useCardFold = (key: string) => useCards((s) => s[key] ?? true);
export const setTurnFolded = (_threadId: string, key: string, folded: boolean) => useCards.setState({ [key]: folded });
export function openThread(id: string) {
  window.dispatchEvent(new CustomEvent("forge-open", { detail: id }));
}
export const openAgentRun = openThread;

// The real editor with plain tags. The fixture has no attachment service or project index.
export function TagView({ node }: NodeViewProps) {
  return <NodeViewWrapper as="span">{node.attrs.name || node.attrs.path || node.attrs.id}</NodeViewWrapper>;
}

export function publish(m: Model, selected: string) {
  const id = selected || "forge";
  const own = stats(m, selected || undefined);
  const byId = Object.fromEntries(m.threads.map((t) => [t.id, { name: t.title, status: "idle" }]));
  const tasks: EmberTaskView[] = (selected ? team(m, selected) : m.tasks).map((t, position) => {
    const status = state(m, t);
    const waiting = status === "waiting";
    const active = waiting || status === "working";
    const w = thread(m, t.worker);
    return {
      id: t.id,
      position,
      title: t.title,
      detail: t.report,
      outcome: t.report,
      threadId: w.id,
      state: active ? "doing" : "done",
      parentId: "",
      branch: w.branch,
      createdAtMs: t.since,
      updatedAtMs: t.since,
      doneAtMs: t.until,
      thread: active
        ? {
            id: w.id,
            name: w.title,
            state: "connected",
            status: waiting ? "attention" : "busy",
            statusReason: waiting ? "question: decision" : "working",
            reportStatus: null,
            reportSummary: t.report,
            reportAtMs: null,
            createdAtMs: t.since,
            lastActivityAtMs: t.since,
            archived: false,
            saved: false,
            removed: false,
            descendants: [],
            descendantsWaiting: 0,
            descendantsWorking: 0,
            descendantsTotal: 0,
            setup: null,
            needsAnswer: waiting ? true : undefined,
          }
        : null,
    };
  });
  useThreadsStore.setState({ byId, owned: id });
  useEmberStore.setState({
    flame: own.needs ? "attention" : own.working ? "working" : "idle",
    board: {
      tasks,
      timers: [],
      status: {
        threadId: id,
        enabled: true,
        epoch: 1,
        consolidating: false,
        counts: { todo: own.reviews, doing: own.working, blocked: own.waiting, done: 0, cancelled: 0 },
      },
    },
  });
  useUiStore.setState({ selection: selected });
}
