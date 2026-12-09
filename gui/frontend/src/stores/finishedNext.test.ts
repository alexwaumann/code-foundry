import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ThreadView } from "@/api/threads";
import { layoutOf, pane, seedLayout, space, tab } from "@/test/shellLayout";

/**
 * thread.finished.next's pick over the real stores: the unread thread whose status changed last,
 * in any space, opened as a sidebar row's click opens it (openThread: select, which the selection
 * bridge turns into thread.open --focus, the daemon showing its space). The rule itself is
 * lib/shellSections.unread.test.ts.
 */
const { openNextFinished } = await import("./finishedNext");
const { getUnreadIds } = await import("./shellList");
const { useThreadsStore } = await import("./threads");
const { useUiStore } = await import("./ui");
const { resetLayout } = await import("./layout");

const thread = (id: string, o: Partial<ThreadView> = {}) =>
  ({
    id,
    name: id,
    pinned: false,
    archivedAtMs: null,
    snoozedUntilMs: null,
    savedAtMs: null,
    createdBy: "",
    status: "idle",
    statusReason: "at prompt",
    state: "disconnected",
    statusChangedAtMs: null,
    ...o,
  }) as ThreadView;
const finished = (at: number, o: Partial<ThreadView> = {}) => ({ status: "attention", statusReason: "finished", statusChangedAtMs: at, ...o }) as const;

function setThreads(...ts: ThreadView[]): void {
  useThreadsStore.setState({ byId: Object.fromEntries(ts.map((t) => [t.id, t])), order: ts.map((t) => t.id) });
}

/** Main (current, s-here's tab focused) and Release; s-1..s-6 live in Release. */
const LAYOUT = {
  ...layoutOf([space(pane("p-1", [tab("t-h", "thread", "s-here")]), "p-1", { id: "sp-a", name: "Main" }), space(null, "", { id: "sp-b", name: "Release" })]),
  threads: ["s-1", "s-2", "s-3", "s-4", "s-5", "s-6"].map((threadId) => ({ threadId, spaceId: "sp-b", quick: null, remembered: [], rememberedPaneId: "", info: null })),
};

let select: ReturnType<typeof vi.fn>;
beforeEach(async () => {
  resetLayout();
  await seedLayout(LAYOUT);
  select = vi.fn();
  useUiStore.setState({ select, selection: { kind: "thread", id: "s-here" } } as never);
});
afterEach(() => {
  resetLayout();
});

describe("thread.finished.next", () => {
  it("orders the unread threads of every space by their last status change, the blocked and the put away left out", () => {
    setThreads(
      thread("s-here", finished(10)),
      thread("s-1", finished(30)),
      thread("s-2", { status: "attention", statusReason: "snooze ended", statusChangedAtMs: 40 }),
      thread("s-3", { status: "attention", statusReason: "permission: Bash", statusChangedAtMs: 50 }),
      thread("s-4", finished(60, { archivedAtMs: 1 })),
      thread("s-5", finished(70, { transcriptMissing: true })),
      // Pinned: the list key drops its time, the thread's own still orders it.
      thread("s-6", finished(20, { pinned: true })),
    );
    expect(getUnreadIds()).toEqual(["s-2", "s-1", "s-6", "s-here"]);
  });

  it("opens the newest in another space the way a row click does", () => {
    setThreads(thread("s-here"), thread("s-1", finished(30)), thread("s-2", finished(20)));
    expect(openNextFinished()).toBe(true);
    expect(select).toHaveBeenCalledWith({ kind: "thread", id: "s-1" }, { focusPrompt: true });
  });

  it("skips to the next one when the newest is the focused thread, still unread", () => {
    setThreads(thread("s-here", finished(90)), thread("s-1", finished(30)));
    openNextFinished();
    expect(select).toHaveBeenCalledWith({ kind: "thread", id: "s-1" }, { focusPrompt: true });
  });

  it("does nothing when no thread is unread", () => {
    setThreads(thread("s-here"), thread("s-1", { status: "attention", statusReason: "question: Which?", statusChangedAtMs: 5 }));
    expect(openNextFinished()).toBe(false);
    expect(select).not.toHaveBeenCalled();
  });
});
