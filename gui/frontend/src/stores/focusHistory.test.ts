import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { LayoutNodeView } from "@/api/layout";
import type { FocusHistoryState } from "./focusHistory";
import { act, renderHook } from "@testing-library/react";
import { layoutOf, pane, row, seedLayout, space, tab } from "@/test/shellLayout";

// The verbs a step runs; focus_tab is applied at once by the slice (optimistic), as the real call does.
const runCommandForResult = vi.hoisted(() => vi.fn());
vi.mock("@/stores/commands", async (orig) => ({ ...(await orig<typeof import("@/stores/commands")>()), runCommandForResult }));

const { canStepFocus, canStepFocusNow, FOCUS_HISTORY_MAX, liveEntry, pushEntry, resetFocusHistory, startFocusHistory, stepFocus, stepIndex, useCanStepFocus, useFocusHistoryStore } = await import("./focusHistory");
const { useThreadsStore } = await import("./threads");
const { resetLayout, useLayoutStore } = await import("./layout");
const { useSettingsStore } = await import("./settings");
const { useShellViewStore, resetShellView } = await import("./shellView");

/** Two spaces: Main with two panes (a thread and a diff), Review with one pane of two tabs. */
const LAYOUT = layoutOf([
  space(row("s-r", [pane("p-1", [tab("t-a", "thread", "s-1"), tab("t-b", "thread", "s-2")]), pane("p-2", [tab("t-d", "diff", "s-1")])]), "p-1", { id: "sp-a", name: "Main" }),
  space(pane("p-9", [tab("t-x", "prs"), tab("t-y", "projects")]), "p-9", { id: "sp-b", name: "Review" }),
]);

const runs: { name: string; args: Record<string, string> }[] = [];
const flush = () => new Promise((r) => setTimeout(r, 0));

/** Moves the layout's focus as the daemon's commit would (its event): to a tab, switching to its space. */
async function focus(tabId: string, rev: number): Promise<void> {
  let cur = useLayoutStore.getState().currentSpaceId;
  const visit = (n: LayoutNodeView | null): { node: LayoutNodeView | null; pane: string } => {
    if (!n) return { node: n, pane: "" };
    if (n.t === "pane") return n.tabs.some((t) => t.id === tabId) ? { node: { ...n, active: tabId }, pane: n.id } : { node: n, pane: "" };
    let pane = "";
    const kids = n.kids.map((k) => {
      const r = visit(k);
      pane ||= r.pane;
      return r.node ?? k;
    });
    return { node: { ...n, kids }, pane };
  };
  LAYOUT.spaces = LAYOUT.spaces.map((sp) => {
    const r = visit(sp.root);
    if (!r.pane) return sp;
    cur = sp.id;
    return { ...sp, root: r.node, focus: r.pane };
  });
  await seedLayout({ ...LAYOUT, rev, currentSpaceId: cur });
  await flush();
}

let stop: () => void = () => undefined;

beforeEach(async () => {
  runs.length = 0;
  runCommandForResult.mockImplementation((name: string, args: Record<string, string>) => {
    runs.push({ name, args });
    return Promise.resolve({ message: "", resultJson: JSON.stringify({ revision: 999, changed: true }) });
  });
  resetLayout();
  resetFocusHistory();
  resetShellView();
  LAYOUT.spaces = layoutOf([
    space(row("s-r", [pane("p-1", [tab("t-a", "thread", "s-1"), tab("t-b", "thread", "s-2")]), pane("p-2", [tab("t-d", "diff", "s-1")])]), "p-1", { id: "sp-a", name: "Main" }),
    space(pane("p-9", [tab("t-x", "prs"), tab("t-y", "projects")]), "p-9", { id: "sp-b", name: "Review" }),
  ]).spaces;
  LAYOUT.currentSpaceId = "sp-a";
  await seedLayout(LAYOUT);
  stop = startFocusHistory();
});

afterEach(() => {
  stop();
  vi.clearAllMocks();
  resetLayout();
  useSettingsStore.setState({ snapshot: null });
  useThreadsStore.setState({ byId: {}, order: [], loaded: false });
});

/** The fields of a thread the steps read (previewOnOpen's), for the threads store. */
function thread(id: string, o: { archived?: boolean; snoozed?: boolean; saved?: boolean; createdBy?: string } = {}) {
  return { id, createdBy: o.createdBy ?? "", archivedAtMs: o.archived ? 1 : null, snoozedUntilMs: o.snoozed ? 9e12 : null, savedAtMs: o.saved ? 1 : null };
}

/** The threads store loaded with these threads. */
function loadThreads(...ts: ReturnType<typeof thread>[]): void {
  useThreadsStore.setState({ byId: Object.fromEntries(ts.map((t) => [t.id, t as never])), order: ts.map((t) => t.id), loaded: true });
}

const panes = () => {
  useSettingsStore.setState({ snapshot: { values: { "layout.threads_open_as": "panes" } } as never });
};

const tabsOf = () => useFocusHistoryStore.getState().entries.map((e) => e.tab);

describe("pushEntry", () => {
  const e = (tab: string) => ({ space: "sp-a", pane: "p-1", tab });

  it("appends a new focus and drops what was after the current entry", () => {
    let h: FocusHistoryState = { entries: [e("a"), e("b"), e("c")], index: 1 };
    h = pushEntry(h, e("d"));
    expect(h.entries.map((x) => x.tab)).toEqual(["a", "b", "d"]);
    expect(h.index).toBe(2);
  });

  it("does not push the current entry again", () => {
    const h = { entries: [e("a")], index: 0 };
    expect(pushEntry(h, e("a"))).toBe(h);
  });

  it("keeps at most FOCUS_HISTORY_MAX entries, dropping the oldest", () => {
    let h: FocusHistoryState = { entries: [], index: -1 };
    for (let i = 0; i < FOCUS_HISTORY_MAX + 5; i++) h = pushEntry(h, e(String(i)));
    expect(h.entries).toHaveLength(FOCUS_HISTORY_MAX);
    expect(h.entries[0]?.tab).toBe("5");
    expect(h.index).toBe(FOCUS_HISTORY_MAX - 1);
  });
});

describe("recording", () => {
  it("records the focus at the start, then each focus change and space switch, once each", async () => {
    expect(tabsOf()).toEqual(["t-a"]);
    await focus("t-d", 2);
    await focus("t-d", 3); // the same focus confirmed again: nothing new
    await focus("t-x", 4); // another space
    expect(tabsOf()).toEqual(["t-a", "t-d", "t-x"]);
    expect(useFocusHistoryStore.getState().entries.map((e) => e.space)).toEqual(["sp-a", "sp-a", "sp-b"]);
  });

  it("records a space with no pane as the space alone", async () => {
    await seedLayout({ ...LAYOUT, rev: 2, spaces: [...LAYOUT.spaces, space(null, "", { id: "sp-c", name: "Empty" })], currentSpaceId: "sp-c" });
    await flush();
    expect(useFocusHistoryStore.getState().entries.at(-1)).toEqual({ space: "sp-c", pane: "", tab: "" });
  });
});

describe("back and forward", () => {
  it("go back across panes and spaces, then forward again, switching space by focusing the tab", async () => {
    await focus("t-d", 2);
    await focus("t-x", 3);
    expect(canStepFocus(useFocusHistoryStore.getState(), useLayoutStore.getState(), 1)).toBe(false);

    await stepFocus(-1);
    // tab.focus switches the space: the slice applies it at once.
    expect(runs.at(-1)).toEqual({ name: "tab.focus", args: { tab: "t-d", focus: "true" } });
    expect(useLayoutStore.getState().currentSpaceId).toBe("sp-a");
    expect(useShellViewStore.getState().focusRequest.paneId).toBe("p-2");
    await flush();
    // The step's own focus is the current entry: nothing was pushed, forward is still there.
    expect(tabsOf()).toEqual(["t-a", "t-d", "t-x"]);
    expect(useFocusHistoryStore.getState().index).toBe(1);

    await stepFocus(1);
    expect(runs.at(-1)).toEqual({ name: "tab.focus", args: { tab: "t-x", focus: "true" } });
    expect(useLayoutStore.getState().currentSpaceId).toBe("sp-b");
  });

  it("a second press before the first is answered keeps the keyboard where it went", async () => {
    await focus("t-d", 2);
    await focus("t-x", 3);
    let answer: () => void = () => undefined;
    runCommandForResult.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          answer = () => {
            resolve({ message: "", resultJson: JSON.stringify({ revision: 998, changed: true }) });
          };
        }),
    );
    const first = stepFocus(-1);
    const second = stepFocus(-1);
    answer();
    await first;
    expect(useShellViewStore.getState().focusRequest.paneId).toBe("");
    await second;
    expect(useShellViewStore.getState().focusRequest.paneId).toBe("p-1");
  });

  it("skips entries whose tab is gone, and finds a moved tab where it is now", async () => {
    await focus("t-d", 2);
    await focus("t-x", 3);
    // t-d closes and t-a moves to Review's pane.
    LAYOUT.spaces = [
      space(pane("p-1", [tab("t-b", "thread", "s-2")]), "p-1", { id: "sp-a", name: "Main" }),
      space(pane("p-9", [tab("t-x", "prs"), tab("t-y", "projects"), tab("t-a", "thread", "s-1")]), "p-9", { id: "sp-b", name: "Review" }),
    ];
    await seedLayout({ ...LAYOUT, rev: 4, currentSpaceId: "sp-b" });
    await flush();
    const s = useLayoutStore.getState();
    const h = useFocusHistoryStore.getState();
    expect(liveEntry(h.entries[1] ?? { space: "", pane: "", tab: "" }, s)).toBeNull();
    expect(liveEntry(h.entries[0] ?? { space: "", pane: "", tab: "" }, s)).toEqual({ space: "sp-b", pane: "p-9", tab: "t-a", thread: "s-1" });
    expect(stepIndex(h, s, -1)).toBe(0);
    await stepFocus(-1);
    expect(runs.at(-1)).toEqual({ name: "tab.focus", args: { tab: "t-a", focus: "true" } });
  });

  it("skips an entry that shows what is focused now, and goes nowhere at the ends", async () => {
    await focus("t-d", 2);
    await focus("t-a", 3); // back where it started: [t-a, t-d, t-a]
    const h = useFocusHistoryStore.getState();
    expect(stepIndex(h, useLayoutStore.getState(), -1)).toBe(1);
    // Close t-d: the only earlier entry left is t-a, which is focused, so back goes nowhere.
    LAYOUT.spaces = [space(pane("p-1", [tab("t-a", "thread", "s-1"), tab("t-b", "thread", "s-2")]), "p-1", { id: "sp-a", name: "Main" }), LAYOUT.spaces[1] ?? space(null, "")];
    await seedLayout({ ...LAYOUT, rev: 4, currentSpaceId: "sp-a" });
    await flush();
    expect(canStepFocus(useFocusHistoryStore.getState(), useLayoutStore.getState(), -1)).toBe(false);
    expect(await stepFocus(-1)).toBe(false);
    expect(runs).toEqual([]);
  });

  it("switches to a space recorded without a tab with space.focus", async () => {
    LAYOUT.spaces = [...LAYOUT.spaces, space(null, "", { id: "sp-c", name: "Empty" })];
    await seedLayout({ ...LAYOUT, rev: 2, currentSpaceId: "sp-c" });
    await flush();
    await focus("t-x", 3);
    await stepFocus(-1);
    expect(runs.at(-1)).toEqual({ name: "space.focus", args: { space: "sp-c", focus: "true" } });
  });

  it("goes nowhere to the empty space that is now the one on screen, and back leaves a new space in one press", async () => {
    const opened = (tabs: boolean) => [
      ...LAYOUT.spaces.filter((sp) => sp.id !== "sp-c"),
      space(tabs ? pane("p-c", [tab("t-c", "projects")]) : null, tabs ? "p-c" : "", { id: "sp-c", name: "New" }),
    ];
    // A fresh window: an empty space, then its first tab. There is nothing behind it.
    resetFocusHistory();
    await seedLayout({ ...LAYOUT, rev: 2, spaces: opened(false), currentSpaceId: "sp-c" });
    await flush();
    await seedLayout({ ...LAYOUT, rev: 3, spaces: opened(true), currentSpaceId: "sp-c" });
    await flush();
    expect(tabsOf()).toEqual(["", "t-c"]);
    expect(canStepFocusNow(-1)).toBe(false);
    expect(await stepFocus(-1)).toBe(false);
    expect(runs).toEqual([]);
    // The same with another space visited before it: straight back there.
    useFocusHistoryStore.setState((h) => ({ entries: [{ space: "sp-b", pane: "p-9", tab: "t-x" }, ...h.entries], index: h.index + 1 }));
    expect(await stepFocus(-1)).toBe(true);
    expect(runs.at(-1)).toEqual({ name: "tab.focus", args: { tab: "t-x", focus: "true" } });
  });

  // Threads open as panes or single: opening a thread replaces the one its pane showed, so
  // back and forward are the pane's thread history.
  it("under panes, back opens a replaced thread again; under tabs it skips it", async () => {
    // s-1 is focused (t-a); s-3 replaces it in p-1, as the daemon's open does.
    LAYOUT.spaces = [space(pane("p-1", [tab("t-c", "thread", "s-3")]), "p-1", { id: "sp-a", name: "Main" }), LAYOUT.spaces[1] ?? space(null, "")];
    await seedLayout({ ...LAYOUT, rev: 2, currentSpaceId: "sp-a" });
    await flush();
    const h = useFocusHistoryStore.getState();
    expect(h.entries.map((e) => e.thread)).toEqual(["s-1", "s-3"]);
    expect(canStepFocus(h, useLayoutStore.getState(), -1)).toBe(false);
    expect(canStepFocus(h, useLayoutStore.getState(), -1, true)).toBe(true);
    useSettingsStore.setState({ snapshot: { values: { "layout.threads_open_as": "tabs" } } as never });
    expect(await stepFocus(-1)).toBe(false);
    useSettingsStore.setState({ snapshot: { values: { "layout.threads_open_as": "panes" } } as never });
    expect(await stepFocus(-1)).toBe(true);
    expect(runs.at(-1)).toEqual({ name: "thread.open", args: { thread: "s-1", focus: "true" } });
    // s-1 comes back with a new tab id: still the same entry, so forward stays (nothing pushed).
    LAYOUT.spaces = [space(pane("p-1", [tab("t-e", "thread", "s-1")]), "p-1", { id: "sp-a", name: "Main" }), LAYOUT.spaces[1] ?? space(null, "")];
    await seedLayout({ ...LAYOUT, rev: 3, currentSpaceId: "sp-a" });
    await flush();
    expect(useFocusHistoryStore.getState()).toMatchObject({ index: 0 });
    expect(useFocusHistoryStore.getState().entries).toHaveLength(2);
    expect(await stepFocus(1)).toBe(true);
    expect(runs.at(-1)).toEqual({ name: "thread.open", args: { thread: "s-3", focus: "true" } });
    useSettingsStore.setState({ snapshot: null });
  });

  // A removed thread's entry: reopening it would fail with an error toast, so it is skipped.
  describe("removed threads under panes and single", () => {
    const entry = (thread: string, tab = "t-gone") => ({ space: "sp-a", pane: "p-1", tab, thread });
    const gone = (id: string) => id !== "s-gone";

    it.each([
      { name: "a thread that exists and is closed opens again", e: entry("s-0"), reopen: true, exists: gone, want: { space: "sp-a", pane: "", tab: "", thread: "s-0" } },
      { name: "a removed thread is no place", e: entry("s-gone"), reopen: true, exists: gone, want: null },
      { name: "a removed thread whose tab is still live is that tab", e: entry("s-gone", "t-a"), reopen: true, exists: gone, want: { space: "sp-a", pane: "p-1", tab: "t-a", thread: "s-gone" } },
      { name: "without reopen a closed thread is no place", e: entry("s-0"), reopen: false, exists: gone, want: null },
    ])("liveEntry: $name", ({ e, reopen, exists, want }) => {
      expect(liveEntry(e, useLayoutStore.getState(), reopen, exists)).toEqual(want);
    });

    it("nothing counts as removed before the threads store has loaded", () => {
      panes();
      useFocusHistoryStore.setState({ entries: [entry("s-gone"), { space: "sp-a", pane: "p-1", tab: "t-a", thread: "s-1" }], index: 1 });
      expect(canStepFocusNow(-1)).toBe(true);
      loadThreads(thread("s-1"));
      expect(canStepFocusNow(-1)).toBe(false);
    });

    it("back skips a removed thread in one press, and goes nowhere when only removed ones are behind", async () => {
      panes();
      // s-0, s-1, then s-3 focused in p-1; s-0 and s-1 were replaced, s-1 then removed.
      LAYOUT.spaces = [space(pane("p-1", [tab("t-c", "thread", "s-3")]), "p-1", { id: "sp-a", name: "Main" }), LAYOUT.spaces[1] ?? space(null, "")];
      await seedLayout({ ...LAYOUT, rev: 2, currentSpaceId: "sp-a" });
      await flush();
      useFocusHistoryStore.setState({ entries: [entry("s-0", "t-0"), entry("s-1", "t-1"), { space: "sp-a", pane: "p-1", tab: "t-c", thread: "s-3" }], index: 2 });
      loadThreads(thread("s-0"), thread("s-1"), thread("s-3"));
      const hook = renderHook(() => useCanStepFocus(-1));
      expect(hook.result.current).toBe(true);
      act(() => {
        loadThreads(thread("s-0"), thread("s-3"));
      });
      expect(hook.result.current).toBe(true);

      expect(await stepFocus(-1)).toBe(true);
      expect(runs).toEqual([{ name: "thread.open", args: { thread: "s-0", focus: "true" } }]);
      expect(useFocusHistoryStore.getState().index).toBe(0);

      // Only the removed s-1 behind s-3: back has nowhere to go, and the button follows the store.
      useFocusHistoryStore.setState({ entries: [entry("s-1", "t-1"), { space: "sp-a", pane: "p-1", tab: "t-c", thread: "s-3" }], index: 1 });
      act(() => {
        loadThreads(thread("s-1"), thread("s-3"));
      });
      expect(hook.result.current).toBe(true);
      expect(canStepFocusNow(-1)).toBe(true);
      act(() => {
        loadThreads(thread("s-3"));
      });
      expect(hook.result.current).toBe(false);
      expect(canStepFocusNow(-1)).toBe(false);
      expect(await stepFocus(-1)).toBe(false);
      expect(runs).toHaveLength(1);
      hook.unmount();
    });

    // As a click opens them (stores/openThread.ts previewOnOpen).
    it.each([
      { name: "an active top-level thread opens kept", t: thread("s-0"), preview: false },
      { name: "an archived thread opens as the preview", t: thread("s-0", { archived: true }), preview: true },
      { name: "a snoozed thread opens as the preview", t: thread("s-0", { snoozed: true }), preview: true },
      { name: "a thread saved for later opens as the preview", t: thread("s-0", { saved: true }), preview: true },
      { name: "a child opens as the preview", t: thread("s-0", { createdBy: "s-3" }), preview: true },
    ])("reopening: $name", async ({ t, preview }) => {
      panes();
      LAYOUT.spaces = [space(pane("p-1", [tab("t-c", "thread", "s-3")]), "p-1", { id: "sp-a", name: "Main" }), LAYOUT.spaces[1] ?? space(null, "")];
      await seedLayout({ ...LAYOUT, rev: 2, currentSpaceId: "sp-a" });
      await flush();
      useFocusHistoryStore.setState({ entries: [entry("s-0", "t-0"), { space: "sp-a", pane: "p-1", tab: "t-c", thread: "s-3" }], index: 1 });
      loadThreads(t, thread("s-3"));
      expect(await stepFocus(-1)).toBe(true);
      expect(runs.at(-1)).toEqual({ name: "thread.open", args: { thread: "s-0", focus: "true", ...(preview ? { preview: "true" } : {}) } });
    });

    it("a thread opened again in another space than its entry's is still that entry, so forward stays", async () => {
      panes();
      // s-9 was focused in Review, then archived (its tab closed); s-3 is focused in Main.
      LAYOUT.spaces = [space(pane("p-1", [tab("t-c", "thread", "s-3")]), "p-1", { id: "sp-a", name: "Main" }), space(pane("p-9", [tab("t-x", "prs")]), "p-9", { id: "sp-b", name: "Review" })];
      await seedLayout({ ...LAYOUT, rev: 2, currentSpaceId: "sp-a" });
      await flush();
      useFocusHistoryStore.setState({ entries: [{ space: "sp-b", pane: "p-9", tab: "t-z", thread: "s-9" }, { space: "sp-a", pane: "p-1", tab: "t-c", thread: "s-3" }], index: 1 });
      loadThreads(thread("s-9", { archived: true }), thread("s-3"));
      expect(await stepFocus(-1)).toBe(true);
      expect(runs.at(-1)).toEqual({ name: "thread.open", args: { thread: "s-9", focus: "true", preview: "true" } });
      // The daemon opens s-9 in the current space, replacing s-3.
      LAYOUT.spaces = [space(pane("p-1", [tab("t-e", "thread", "s-9")]), "p-1", { id: "sp-a", name: "Main" }), LAYOUT.spaces[1] ?? space(null, "")];
      await seedLayout({ ...LAYOUT, rev: 3, currentSpaceId: "sp-a" });
      await flush();
      expect(useFocusHistoryStore.getState().index).toBe(0);
      expect(useFocusHistoryStore.getState().entries).toHaveLength(2);
      expect(await stepFocus(1)).toBe(true);
      expect(runs.at(-1)).toEqual({ name: "thread.open", args: { thread: "s-3", focus: "true" } });
    });
  });
});
