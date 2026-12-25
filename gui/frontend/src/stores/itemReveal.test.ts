import { act, renderHook } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { ThreadItemView } from "@/api/thread";
import { registerTimeline, type TimelineHandle } from "./cite";
import { useThreadStore } from "./thread";
import { revealItem, showThreadItem, useItemReveal, useItemRevealStore } from "./itemReveal";

const T = "s-1";
const item = (id: string): ThreadItemView => ({ id, ordinal: 1, kind: "text", text: "x", parentToolUseId: "", createdAtMs: 0, updatedAtMs: 0, streaming: false });
const loadLog = (...ids: string[]) => {
  useThreadStore.setState((s) => ({ logs: { ...s.logs, [T]: { seq: 1, byId: Object.fromEntries(ids.map((id) => [id, item(id)])), order: ids, pending: [], mcp: null, commands: [], agents: [] } } }));
};

/** A thread timeline whose rows are `rows` (row key by the item it shows); `unfold` adds `hidden` to them, as opening its turn does. */
function timeline(rows: Record<string, string>, hidden: Record<string, string> = {}) {
  const shown: [string, string | undefined][] = [];
  const handle: TimelineHandle = {
    scroller: document.createElement("div"),
    showRow: (key, align) => {
      shown.push([key, align]);
      return true;
    },
    unpin: () => undefined,
    unfold: (itemId) => {
      if (!(itemId in hidden)) return false;
      Object.assign(rows, hidden);
      return true;
    },
    rowKeys: () => Object.values(rows),
    rowOf: (itemId) => rows[itemId],
    rowStart: () => undefined,
    topRow: () => 0,
  };
  return { shown, drop: registerTimeline(T, handle) };
}

const drops: (() => void)[] = [];
/** Renders the hook, unmounted after the test. */
function mount(on: { on: boolean }) {
  const r = renderHook(({ on }: { on: boolean }) => {
    useItemReveal(T, on);
  }, { initialProps: on });
  drops.push(r.unmount);
  return r;
}

afterEach(() => {
  for (const d of drops.splice(0)) d();
  useThreadStore.setState({ logs: {} });
  useItemRevealStore.setState({ byThread: {} });
  vi.useRealTimers();
});

describe("revealItem", () => {
  it("scrolls to the row that shows the item, its top at the list's top", async () => {
    const tl = timeline({ r2: "g:r1" });
    drops.push(tl.drop);
    await expect(revealItem(T, "r2")).resolves.toBe(true);
    expect(tl.shown).toEqual([["g:r1", "start"]]);
  });

  it("opens the fold that hides the item first", async () => {
    const tl = timeline({}, { t0: "t0" });
    drops.push(tl.drop);
    await expect(revealItem(T, "t0")).resolves.toBe(true);
    expect(tl.shown).toEqual([["t0", "start"]]);
  });

  it("gives up when no row ever shows it", async () => {
    const tl = timeline({ u1: "u1" });
    drops.push(tl.drop);
    await expect(revealItem(T, "nope")).resolves.toBe(false);
    expect(tl.shown).toEqual([]);
  });
});

describe("useItemReveal", () => {
  it("waits for the pane to be on screen and the log to have the item, then shows it once", async () => {
    const tl = timeline({ i1: "i1" });
    drops.push(tl.drop);
    showThreadItem(T, "i1");
    const { rerender } = mount({ on: false });
    loadLog("i1");
    await act(async () => {
      await new Promise((r) => requestAnimationFrame(r));
    });
    // A tab in its pane's background: nothing yet.
    expect(tl.shown).toEqual([]);
    rerender({ on: true });
    await vi.waitFor(() => {
      expect(tl.shown).toEqual([["i1", "start"]]);
    });
    await vi.waitFor(() => {
      expect(useItemRevealStore.getState().byThread[T]).toBeUndefined();
    });
    // Done with: the tab coming back does not scroll again.
    rerender({ on: false });
    rerender({ on: true });
    await act(async () => {
      await new Promise((r) => requestAnimationFrame(r));
    });
    expect(tl.shown).toHaveLength(1);
  });

  it("waits for the item to arrive in the log", async () => {
    const tl = timeline({ i1: "i1", i2: "i2" });
    drops.push(tl.drop);
    loadLog("i1");
    mount({ on: true });
    act(() => {
      showThreadItem(T, "i2");
    });
    await act(async () => {
      await new Promise((r) => requestAnimationFrame(r));
    });
    expect(tl.shown).toEqual([]);
    act(() => {
      loadLog("i1", "i2");
    });
    await vi.waitFor(() => {
      expect(tl.shown).toEqual([["i2", "start"]]);
    });
  });

  it("a later request for the thread replaces one still waiting", async () => {
    const tl = timeline({ i1: "i1", i2: "i2" });
    drops.push(tl.drop);
    showThreadItem(T, "i1");
    showThreadItem(T, "i2");
    loadLog("i1", "i2");
    mount({ on: true });
    await vi.waitFor(() => {
      expect(tl.shown).toEqual([["i2", "start"]]);
    });
  });
});
