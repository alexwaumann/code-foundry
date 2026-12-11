import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ThreadLayoutView } from "@/api/layout";

vi.mock("@tanstack/react-virtual", () => ({
  useVirtualizer: (o: { count: number; estimateSize: (i: number) => number; getItemKey: (i: number) => string | number }) => {
    const items: { index: number; key: string | number; start: number; size: number; end: number }[] = [];
    let at = 0;
    for (let i = 0; i < o.count; i++) {
      const size = o.estimateSize(i);
      items.push({ index: i, key: o.getItemKey(i), start: at, size, end: at + size });
      at += size;
    }
    return { getVirtualItems: () => items, getTotalSize: () => at, measure: () => undefined, scrollToIndex: () => undefined, scrollToOffset: () => undefined };
  },
}));
const openThread = vi.fn<(id: string, opts?: unknown) => void>();
vi.mock("@/stores/openThread", async (orig) => ({ ...(await orig<typeof import("@/stores/openThread")>()), openThread: (id: string, opts?: unknown) => { openThread(id, opts); } }));
vi.mock("@/api/command", async (orig) => ({ ...(await orig<typeof import("@/api/command")>()), ...(await import("@/test/daemonFakes")).commandFakes }));

const { CommandPalette } = await import("./CommandPalette");
const { presentGotoThread } = await import("@/stores/gotoThread");
const { seedWorld, thread } = await import("@/test/projectsWorld");
const { useLayoutStore } = await import("@/stores/layout");
const { useThreadsStore } = await import("@/stores/threads");
const { useUiStore } = await import("@/stores/ui");

/**
 * Go to Thread (thread.goto; docs/notes/palette-go-to-thread.md) over the mock's world: s-7
 * archived, s-8 and s-9 snoozed. The ranking itself is lib/gotoThread.test.ts's; this checks
 * the page lists, draws and opens what it ranks. The e2e test keeps focus and another space.
 */

const rows = () => screen.queryAllByTestId("goto-row");
const ids = () => rows().map((r) => r.dataset.key);
const input = () => screen.getByTestId("goto-input");
const rowOf = (id: string) => rows().find((r) => r.dataset.key === id) as HTMLElement;

async function openPage() {
  render(<CommandPalette />);
  presentGotoThread();
  await act(async () => {
    await Promise.resolve();
  });
}

function type(q: string) {
  fireEvent.change(input(), { target: { value: q } });
}

function inSpace(threadId: string, spaceId: string): ThreadLayoutView {
  return { threadId, spaceId, quick: null, remembered: [], rememberedPaneId: "" } as unknown as ThreadLayoutView;
}

beforeEach(() => {
  seedWorld();
  openThread.mockClear();
  useLayoutStore.setState({ currentSpaceId: "", defaultSpaceId: "", threads: {} });
});
afterEach(() => {
  act(() => {
    useUiStore.getState().closePalette();
  });
  cleanup();
});

describe("Go to Thread", () => {
  it("lists top-level threads only: a thread another thread created is left out", async () => {
    useThreadsStore.setState((s) => ({ byId: { ...s.byId, "s-4": { ...(s.byId["s-4"] as (typeof s.byId)[string]), createdBy: "s-5" } } }));
    await openPage();
    expect(ids()).not.toContain("s-4");
    expect(ids()).toContain("s-5");
  });

  it("opens on its page with the field focused and every thread but the archived one, snoozed last", async () => {
    await openPage();
    expect(useUiStore.getState().palette).toMatchObject({ open: true, page: "threads" });
    expect(screen.getByTestId("palette").dataset.mode).toBe("threads");
    expect(input()).toBe(document.activeElement);
    expect(input().getAttribute("placeholder")).toBe("Go to a thread…");
    // Most recent first (s-5 now, s-4 17 min ago, …), then the snoozed ones by recency.
    expect(ids()).toEqual(["s-5", "s-4", "s-2", "s-1", "s-6", "s-3", "s-9", "s-8"]);
    expect(ids()).not.toContain("s-7");
    expect(screen.getByTestId("goto-hints").textContent).toBe("⏎openescclose");
  });

  it("draws the status icon, the name and the place; a snoozed row is dimmed with the snoozed mark", async () => {
    await openPage();
    const working = rowOf("s-1");
    expect(working.querySelector('[data-testid="row-status-icon"]')?.getAttribute("data-kind")).toBe("working");
    expect(working.querySelector('[data-testid="goto-row-label"]')?.textContent).toBe("Refactor sidebar tree");
    expect(working.querySelector('[data-testid="goto-row-meta"]')?.textContent).toBe("code-foundry");
    expect(working.querySelector("[data-dimmed]")).toBeNull();
    // No status word on the row: the icon says it.
    expect(working.textContent).toBe("Refactor sidebar treecode-foundry");
    const snoozed = rowOf("s-9");
    expect(snoozed.querySelector("[data-dimmed]")).not.toBeNull();
    expect(snoozed.querySelector('[data-testid="goto-snoozed"]')).not.toBeNull();
    expect(snoozed.querySelector('[data-testid="row-status-icon"]')).toBeNull();
    expect(snoozed.querySelector('[data-testid="goto-row-meta"]')?.textContent).toBe("ghostty-playground");
  });

  it("names a thread without a project 'No project'", async () => {
    act(() => {
      useThreadsStore.setState((s) => ({ byId: { ...s.byId, "s-np": thread("s-np", { projectId: "", worktreePath: "/Users/dev", name: "Loose ends", lastActivityAtMs: Date.now() + 1 }) }, order: [...s.order, "s-np"] }));
    });
    await openPage();
    expect(ids()[0]).toBe("s-np");
    expect(rowOf("s-np").querySelector('[data-testid="goto-row-meta"]')?.textContent).toBe("No project");
  });

  it("puts the current space's threads before the others'", async () => {
    useLayoutStore.setState({ currentSpaceId: "sp-1", defaultSpaceId: "sp-1", threads: { "s-5": inSpace("s-5", "sp-2"), "s-4": inSpace("s-4", "sp-2") } });
    await openPage();
    expect(ids()).toEqual(["s-2", "s-1", "s-6", "s-3", "s-5", "s-4", "s-9", "s-8"]);
  });

  it("filters as you type, emphasizes the match, and Enter opens the first row's thread", async () => {
    await openPage();
    type("refactor");
    expect(ids()).toEqual(["s-1", "s-8"]);
    expect(rowOf("s-1").querySelector("[data-hit]")?.textContent).toBe("Refactor");
    expect(rowOf("s-1").getAttribute("aria-selected")).toBe("true");
    fireEvent.keyDown(input(), { key: "Enter" });
    expect(openThread).toHaveBeenCalledWith("s-1", undefined);
    expect(useUiStore.getState().palette.open).toBe(false);
  });

  it("arrow keys move the highlight (wrapping) and Enter opens that row", async () => {
    await openPage();
    type("refactor");
    fireEvent.keyDown(input(), { key: "ArrowDown" });
    expect(rowOf("s-8").getAttribute("aria-selected")).toBe("true");
    fireEvent.keyDown(input(), { key: "ArrowDown" });
    expect(rowOf("s-1").getAttribute("aria-selected")).toBe("true");
    fireEvent.keyDown(input(), { key: "ArrowUp" });
    fireEvent.keyDown(input(), { key: "Enter" });
    expect(openThread).toHaveBeenCalledWith("s-8", undefined);
  });

  it("a number finds the threads linked to that pull request", async () => {
    act(() => {
      useThreadsStore.setState((s) => {
        const t = s.byId["s-3"];
        if (t === undefined) return {};
        return { byId: { ...s.byId, "s-3": { ...t, linkedPullRequests: [{ slug: "alexwaumann/code-foundry", number: 151, url: "", linkedAt: null, role: "none" as const, reviewHeadSha: "", reviewedAt: null }] } } };
      });
    });
    await openPage();
    type("#151");
    expect(ids()).toEqual(["s-3"]);
    expect(rowOf("s-3").querySelector("[data-hit]")).toBeNull();
  });

  it("digits in a thread's name find it, emphasized", async () => {
    act(() => {
      useThreadsStore.setState((s) => {
        const t = s.byId["s-4"];
        return t === undefined ? {} : { byId: { ...s.byId, "s-4": { ...t, name: "Fix issue 4521 login loop" } } };
      });
    });
    await openPage();
    type("4521");
    expect(ids()).toEqual(["s-4"]);
    expect(rowOf("s-4").querySelector("[data-hit]")?.textContent).toBe("4521");
    type("#4521");
    expect(ids()).toEqual([]);
  });

  it("a click opens the thread; the pointer highlights only when it moves", async () => {
    await openPage();
    expect(rowOf("s-5").getAttribute("aria-selected")).toBe("true");
    fireEvent.pointerMove(rowOf("s-3"));
    expect(rowOf("s-3").getAttribute("aria-selected")).toBe("true");
    fireEvent.click(rowOf("s-6"));
    expect(openThread).toHaveBeenCalledWith("s-6", undefined);
  });

  it("a thread archived or snoozed while the page is open leaves or moves down; activity alone reorders nothing", async () => {
    await openPage();
    const patch = (id: string, o: Record<string, unknown>) => {
      act(() => {
        useThreadsStore.setState((s) => {
          const t = s.byId[id];
          return t === undefined ? {} : { byId: { ...s.byId, [id]: { ...t, ...o } } };
        });
      });
    };
    patch("s-3", { lastActivityAtMs: Date.now() + 1 });
    expect(ids()).toEqual(["s-5", "s-4", "s-2", "s-1", "s-6", "s-3", "s-9", "s-8"]);
    patch("s-4", { archivedAtMs: Date.now() });
    patch("s-5", { snoozedUntilMs: Date.now() + 60_000 });
    expect(ids()).toEqual(["s-3", "s-2", "s-1", "s-6", "s-5", "s-9", "s-8"]);
    expect(rowOf("s-5").querySelector("[data-dimmed]")).not.toBeNull();
  });

  it("says when nothing matches", async () => {
    await openPage();
    type("zzz");
    expect(rows()).toHaveLength(0);
    expect(screen.getByTestId("goto-empty").textContent).toBe("No threads match.");
  });
});
