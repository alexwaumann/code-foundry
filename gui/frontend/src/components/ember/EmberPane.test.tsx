import { act, cleanup, fireEvent, render, renderHook, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ThreadView } from "@/api/threads";
import type { TimelineBridge } from "@/components/thread/timelineBridge";
import { TooltipProvider } from "@/components/ui/tooltip";
import { EMBER_THREAD, EmberWorld, putEmberThread, setEmberEnabled } from "@/test/emberBoard";
import { pickFromMore } from "@/test/emberMorePick";

// The board stream is the store's; the test publishes boards itself. The chat's rows, its
// composer and its cite layer are their own components' (and ember.spec.ts's): stand-ins
// here, the composer saying which prompt it shows, the chat keeping the bridge it was handed.
const timeline = vi.hoisted(() => ({ bridge: undefined as TimelineBridge | undefined }));
vi.mock("@/stores/ember", async (orig) => ({ ...(await orig<typeof import("@/stores/ember")>()), holdEmberBoard: () => () => undefined }));
vi.mock("./EmberTimeline", () => ({
  EmberTimeline: ({ bridge }: { bridge?: TimelineBridge }) => {
    timeline.bridge = bridge;
    return <div data-testid="ember-timeline" />;
  },
}));
vi.mock("@/components/thread/ThreadComposer", () => ({
  ThreadComposer: ({ placeholder, busyPlaceholder, onSent }: { placeholder: string; busyPlaceholder: string; onSent?: (sent: { text: string; attachments: [] }) => void }) => (
    <div data-testid="thread-composer" data-placeholder={placeholder} data-busy-placeholder={busyPlaceholder}>
      <button type="button" onClick={() => { onSent?.({ text: "Hello", attachments: [] }); }}>Send (stand-in)</button>
    </div>
  ),
}));
vi.mock("@/stores/thread", async (orig) => ({ ...(await orig<typeof import("@/stores/thread")>()), startThreadWatch: () => () => undefined }));
vi.mock("@/components/thread/cite/CiteLayer", () => ({ CiteLayer: () => null }));
vi.mock("@/api/layout", async (orig) => (await import("@/test/fakeLayout")).fakeLayoutApi(await orig()));
vi.mock("@/api/emberReset", () => ({ listEmberArchives: () => Promise.resolve([{ id: "reset", atMs: 1000, messages: 1 }]) }));

const { EmberBody } = await import("./EmberPane");
const { useEmberStore } = await import("@/stores/ember");
const { openEmberBoard } = await import("@/stores/emberPanel");
const { layoutSettled, resetFakeLayout, threadSeed } = await import("@/test/fakeLayout");
const { layoutTabs } = await import("@/test/layoutTabs");
const { applyWatchBatch, useThreadStore } = await import("@/stores/thread");
const { useThreadsStore } = await import("@/stores/threads");
const { useUiStore } = await import("@/stores/ui");
const { useViewsStore } = await import("@/stores/views");
const { useEmberSince } = await import("@/stores/emberSince");
const { checkpointKey, visit } = await import("@/lib/emberVisit");

/**
 * Ember's chat header (docs/notes/ember-3-gui.md, ember-fixes-2-gui.md,
 * ember-fixes-3-board.md): the flame and "Ember", the board's summary with its dot, Board
 * and Activity, no thread buttons, and Ember's prompt.
 */

let world: EmberWorld;

/** The Board button's name, words and status. */
const boardButton = () => {
  const b = screen.getByTestId("ember-board-toggle");
  return { label: b.getAttribute("aria-label"), text: b.textContent, status: b.dataset.status };
};
const showBody = () => render(<TooltipProvider><EmberBody threadId={EMBER_THREAD} /></TooltipProvider>);
const header = () => screen.getByTestId("thread-header");
const summary = () => screen.getByTestId("ember-header-status");
const dot = () => summary().querySelector("[data-dot]")?.getAttribute("data-dot") ?? null;

beforeEach(async () => {
  await resetFakeLayout(threadSeed(EMBER_THREAD));
  setEmberEnabled(true);
  putEmberThread();
  useUiStore.setState({ selection: { kind: "thread", id: EMBER_THREAD } });
  world = new EmberWorld();
  world.publish();
});

afterEach(() => {
  cleanup();
  useEmberStore.setState({ board: null, error: null, focus: null });
  timeline.bridge = undefined;
});

describe("EmberBody's header", () => {
  it("the flame and Ember, the board's summary, the ⋯ menu and Board; no archive; Ember's prompt", () => {
    showBody();
    expect(screen.getByTestId("ember-title").textContent).toBe("Ember");
    expect(summary().textContent).toBe("4 threads working · 1 blocked · 1 queued");
    // The blocked wails task: amber.
    expect(dot()).toBe("amber");
    const board = screen.getByTestId("ember-board-toggle");
    expect(board.getAttribute("aria-pressed")).toBe("false");
    // Requests, Memory and Activity are in the ⋯ menu.
    expect(screen.getByRole("button", { name: "More" }).getAttribute("aria-haspopup")).toBe("menu");
    for (const name of ["Requests", "Memory", "Activity"]) expect(screen.queryByRole("button", { name })).toBeNull();
    expect(header().querySelector('[data-command-button="thread.archive"]')).toBeNull();
    expect(screen.getByTestId("thread-composer").dataset.placeholder).toBe("Tell Ember what you want done…");
    expect(screen.getByTestId("thread-composer").dataset.busyPlaceholder).toBe("Tell Ember more; it reads it mid-turn…");
  });

  it("the summary and the Board button follow the board: workers waiting on the user first, then timers", () => {
    showBody();
    // A team member finishing leaves the count.
    act(() => {
      world.status("s-ember-team-post", "attention", "finished");
    });
    expect(summary().textContent).toBe("3 threads working · 1 blocked · 1 queued");
    expect(boardButton()).toEqual({ label: "Board, 3 working", text: "Board3 working", status: "working" });
    act(() => {
      world.status("s-ember-team-post", "busy", "working");
    });
    act(() => {
      world.status("s-ember-team-put", "attention", "question: 404 or 422 for a bad id?");
    });
    expect(summary().textContent).toBe("1 needs you · 3 threads working · 1 blocked · 1 queued");
    expect(boardButton()).toEqual({ label: "Board, 1 needs you", text: "Board1 needs you", status: "needs" });
    act(() => {
      world.status("s-ember-notes", "attention", "permission: Bash git push");
    });
    expect(summary().textContent).toBe("2 need you · 2 threads working · 1 blocked · 1 queued");
    expect(boardButton()).toEqual({ label: "Board, 2 need you", text: "Board2 need you", status: "needs" });
    expect(dot()).toBe("amber");
    act(() => {
      world.addTimer("sub-1", 30, { note: "check the notes draft" });
    });
    expect(summary().textContent).toBe("2 need you · 2 threads working · 1 blocked · 1 queued · 1 scheduled");
  });

  it("Board opens the board beside the chat, pressed; pressed again it stays", async () => {
    showBody();
    const toggle = screen.getByTestId("ember-board-toggle");
    const kinds = () => layoutTabs().map((t) => [t.kind, t.thread]);
    await act(async () => {
      fireEvent.click(toggle);
      await layoutSettled();
    });
    expect(toggle.getAttribute("aria-pressed")).toBe("true");
    expect(kinds()).toEqual([
      ["thread", EMBER_THREAD],
      ["ember.board", EMBER_THREAD],
    ]);
    await act(async () => {
      fireEvent.click(toggle);
      await layoutSettled();
    });
    expect(toggle.getAttribute("aria-pressed")).toBe("true");
    expect(kinds()).toEqual([
      ["thread", EMBER_THREAD],
      ["ember.board", EMBER_THREAD],
    ]);
  });

  it("a task link's click (TaskPointer) opens the board too, pressed", async () => {
    showBody();
    const toggle = screen.getByTestId("ember-board-toggle");
    expect(toggle.getAttribute("aria-pressed")).toBe("false");
    await act(async () => {
      openEmberBoard("t-9c0d1e2f");
      await layoutSettled();
    });
    expect(toggle.getAttribute("aria-pressed")).toBe("true");
  });

  it("opens and dismisses Activity independently of chat and thread fold choices", async () => {
    const folds = { [EMBER_THREAD]: { "u-1": true, "u-2": false }, "s-other": { "u-9": true } };
    const expanded = { [EMBER_THREAD]: { "t:tool-1": true } };
    useThreadStore.setState({ folds, expanded });
    showBody();
    pickFromMore("Activity");
    const history = await screen.findByRole("dialog", { name: "Activity" });
    expect(history.textContent).toContain("Activity");
    fireEvent.click(screen.getByRole("button", { name: "Close activity" }));
    await waitFor(() => { expect(screen.queryByRole("dialog", { name: "Activity" })).toBeNull(); });
    expect(useThreadStore.getState().folds).toBe(folds);
    expect(useThreadStore.getState().expanded).toBe(expanded);
  });
});

/**
 * The dock (docs/notes/ember-thread-parity.md, PR 2): the thread's row above the composer
 * (ComposerRow) with the bridge the chat was handed, in place of the agents strip. The
 * segments' own rules are ComposerRow.test.tsx's; the Working time on a live turn and Jump to
 * bottom after a scroll are e2e (ember.spec.ts).
 */
describe("EmberBody's dock", () => {
  const ember = (o: Partial<ThreadView>) => {
    act(() => {
      useThreadsStore.setState((s) => ({ byId: { ...s.byId, [EMBER_THREAD]: { ...(s.byId[EMBER_THREAD] as ThreadView), ...o } } }));
    });
  };
  it("replaces an open drawer and its reading position with the perched welcome on a reset of the same thread", async () => {
    const before = useThreadStore.getState();
    try {
      applyWatchBatch(EMBER_THREAD, [{ kind: "snapshot", threadId: EMBER_THREAD, seq: 1, items: [], pending: [], mcp: null, commands: [], agents: [] }]);
      showBody();
      expect(screen.getByTestId("ember-empty")).toBeTruthy();
      expect(screen.queryByTestId("ember-reset-notice")).toBeNull();
      act(() => { timeline.bridge?.setAway(true); });
      pickFromMore("Requests");
      expect(screen.getByRole("dialog", { name: "Requests" })).toBeTruthy();
      act(() => {
        useEmberStore.setState({ board: { ...world.board(), resetId: "reset", tasks: [] } });
      });
      expect(screen.queryByRole("dialog")).toBeNull();
      expect(screen.queryByTestId("thread-jump-bottom")).toBeNull();
      expect(screen.getByTestId("ember-empty").querySelector('.perch [data-part="sprite"]')?.getAttribute("opacity")).toBe("0"); // It peeks out from nothing.
      await screen.findByRole("button", { name: "View previous chat" });
      act(() => {
        applyWatchBatch(EMBER_THREAD, [{ kind: "appended", threadId: EMBER_THREAD, seq: 2,
          item: { id: "new", kind: "text", text: "New conversation", ordinal: 1, createdAtMs: 2, updatedAtMs: 2, parentToolUseId: "", streaming: false } }]);
      });
      expect(screen.queryByTestId("ember-empty")).toBeNull();
      expect(screen.queryByTestId("ember-reset-notice")).toBeNull();
    } finally {
      cleanup();
      useThreadStore.setState(before);
    }
  });
  it("a worker's question waits above the composer, and gives way while Ember's own request is open", () => {
    const worker = "s-ember-team-put";
    const pending = [{ requestId: "req-1", itemId: "ask-1", question: true, summary: "Which code?", toolName: "AskUserQuestion" }];
    const previous = useThreadStore.getState().pending;
    world.status(worker, "attention", "question: 404 or 422?");
    showBody();
    try {
      const ask = screen.getByTestId("ember-ask");
      expect(ask.getAttribute("aria-label")).toBe("Question from Notes API: validate PUT /notes/:id");
      expect(ask.textContent).toContain("404 or 422?");
      expect(useUiStore.getState().selection).toEqual({ kind: "thread", id: EMBER_THREAD });
      act(() => {
        useThreadStore.setState({ pending: { [EMBER_THREAD]: { threadId: EMBER_THREAD, seq: 3, pending } } });
      });
      expect(screen.queryByTestId("ember-ask")).toBeNull();
    } finally {
      act(() => { useThreadStore.setState({ pending: previous }); });
    }
  });

  it("back after work finished: the New since line marks what is new; a send hides it for the visit, and the next visit starts afresh", () => {
    const left = Date.UTC(2026, 11, 22, 9, 16);
    localStorage.setItem(checkpointKey(EMBER_THREAD), JSON.stringify(visit(world.board().tasks, "e1", left)));
    act(() => {
      useThreadStore.setState((s) => ({
        synced: { ...s.synced, [EMBER_THREAD]: true },
        logs: { ...s.logs, [EMBER_THREAD]: { seq: 1, byId: {}, order: ["e1"], pending: [], mcp: null, commands: [], agents: [] } },
      }));
    });
    world.task("t-1a2b3c4d", { state: "done" });
    world.task("t-4c5d6e7f", { state: "blocked", outcome: "Needs a decision" });
    const since = renderHook(() => useEmberSince(EMBER_THREAD));
    // A visit is while the window has focus (jsdom's hasFocus says so only once something took it).
    const focus = vi.spyOn(document, "hasFocus").mockReturnValue(true);
    const view = showBody();
    try {
      expect(since.result.current).toEqual({ after: "e1", at: left, work: "1 blocked · 1 finished" });
      fireEvent.click(screen.getByRole("button", { name: "Send (stand-in)" }));
      expect(since.result.current).toBeUndefined();
      // The visit ends with the chat; what was seen is remembered, so nothing is new next time.
      view.unmount();
      showBody();
      expect(since.result.current).toBeUndefined();
    } finally {
      localStorage.removeItem(checkpointKey(EMBER_THREAD));
      since.unmount();
      focus.mockRestore();
    }
  });

  it("has a place for itself on the composer, but not while something is asked or in the empty chat", () => {
    const places = () => screen.queryAllByTestId("ember-place").map((el) => el.dataset.place);
    const previous = useThreadStore.getState();
    useThreadStore.setState({ logs: {}, synced: {} });
    showBody();
    expect(places()).toEqual([]);
    try {
      act(() => { applyWatchBatch(EMBER_THREAD, [{ kind: "snapshot", threadId: EMBER_THREAD, seq: 1, items: [], pending: [], mcp: null, commands: [], agents: [] }]); });
      expect(places()).toEqual(["perch"]);
      act(() => {
        applyWatchBatch(EMBER_THREAD, [{ kind: "appended", threadId: EMBER_THREAD, seq: 2,
          item: { id: "one", kind: "text", text: "Hello", ordinal: 1, createdAtMs: 2, updatedAtMs: 2, parentToolUseId: "", streaming: false } }]);
      });
      expect(places()).toEqual(["header", "composer"]);
      // A worker's question is on the composer now.
      act(() => { world.status("s-ember-team-put", "attention", "question: 404 or 422?"); });
      expect(places()).toEqual(["header"]);
      act(() => { world.status("s-ember-team-put", "busy", "working"); });
      expect(places()).toEqual(["header", "composer"]);
      // Its own takes the composer's place.
      const pending = [{ requestId: "req-1", itemId: "ask-1", question: true, summary: "Which code?", toolName: "AskUserQuestion" }];
      act(() => { applyWatchBatch(EMBER_THREAD, [{ kind: "pending", threadId: EMBER_THREAD, seq: 3, pending }]); });
      expect(places()).toEqual(["header"]);
    } finally {
      cleanup();
      act(() => { useThreadStore.setState(previous); });
    }
  });

  it("the chat and the row share one bridge: away from the bottom the row shows Jump to bottom, which runs the list's jump", () => {
    showBody();
    const bridge = timeline.bridge;
    expect(bridge).toBeDefined();
    if (!bridge) return;
    const jump = vi.fn();
    bridge.setJump(jump);
    act(() => {
      bridge.setAway(true);
    });
    fireEvent.click(screen.getByTestId("thread-jump-bottom"));
    expect(jump).toHaveBeenCalledOnce();
    act(() => {
      bridge.setAway(false);
    });
    expect(screen.queryByTestId("thread-jump-bottom")).toBeNull();
  });

  it("while Ember works the pill says Working; never a snooze segment", () => {
    ember({ state: "connected", status: "busy" });
    showBody();
    expect(screen.getByTestId("pill-working").textContent).toContain("Working");
    expect(screen.queryByTestId("pill-snooze")).toBeNull();
    ember({ status: "idle" });
    expect(screen.queryByTestId("pill-working")).toBeNull();
  });

  it("while Ember is off: the conversation stays, the header says Off, a note with Open Ember settings takes the composer's place; on again, the composer is back", () => {
    useViewsStore.setState({ settingsOpen: false, settingsPage: "" });
    act(() => {
      setEmberEnabled(false);
    });
    showBody();
    expect(screen.getByTestId("ember-timeline")).toBeTruthy();
    expect(summary().textContent).toBe("Off");
    expect(dot()).toBeNull();
    expect(screen.queryByTestId("thread-composer")).toBeNull();
    expect(screen.queryByTestId("ember-board-toggle")).toBeNull();
    const off = screen.getByTestId("ember-off");
    expect(off.textContent).toContain("Ember is off.");
    fireEvent.click(screen.getByRole("button", { name: "Open Ember settings" }));
    expect(useViewsStore.getState()).toMatchObject({ settingsOpen: true, settingsPage: "ember" });

    act(() => {
      setEmberEnabled(true);
    });
    expect(screen.queryByTestId("ember-off")).toBeNull();
    expect(screen.getByTestId("thread-composer")).toBeTruthy();
    expect(summary().textContent).not.toBe("Off");
  });
});
