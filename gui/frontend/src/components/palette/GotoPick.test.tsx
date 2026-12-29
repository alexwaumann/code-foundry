import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@tanstack/react-virtual", () => ({
  useVirtualizer: (o: { count: number; estimateSize: (i: number) => number; getItemKey: (i: number) => string | number }) => {
    const items: { index: number; key: string | number; start: number; size: number; end: number }[] = [];
    let at = 0;
    for (let i = 0; i < o.count; i++) {
      const size = o.estimateSize(i);
      items.push({ index: i, key: o.getItemKey(i), start: at, size, end: at + size });
      at += size;
    }
    return { getVirtualItems: () => items, getTotalSize: () => at, measure: () => undefined, scrollToIndex: () => undefined, scrollToOffset: () => undefined, range: null };
  },
}));
const openThread = vi.fn<(id: string, opts?: unknown) => void>();
vi.mock("@/stores/openThread", async (orig) => ({ ...(await orig<typeof import("@/stores/openThread")>()), openThread: (id: string, opts?: unknown) => { openThread(id, opts); } }));
const openedPr = vi.hoisted(() => [] as unknown[]);
vi.mock("@/stores/prPanel", async (orig) => ({
  ...(await orig<typeof import("@/stores/prPanel")>()),
  openPullRequestInPanel: (ref: unknown) => {
    openedPr.push(ref);
    return true;
  },
}));
vi.mock("@/api/command", async (orig) => ({ ...(await orig<typeof import("@/api/command")>()), ...(await import("@/test/daemonFakes")).commandFakes }));
vi.mock("@/api/gh", async (orig) => ({ ...(await orig<typeof import("@/api/gh")>()), ...(await import("@/test/prWorld")).prGhFakes }));
vi.mock("@/api/events", async (orig) => ({ ...(await orig<typeof import("@/api/events")>()), currentClientId: () => "w1" }));

const { CommandPalette } = await import("./CommandPalette");
const { invocationsOf, resetDaemon } = await import("@/test/daemonFakes");
const { seedWorld } = await import("@/test/projectsWorld");
const { seedPrWorld, SLUG } = await import("@/test/prWorld");
const { presentGotoThread } = await import("@/stores/gotoThread");
const { showView } = await import("@/stores/views");
const { closeAsked } = await import("@/stores/askedDialog");
const { pickPullRequest, useGotoPickStore } = await import("@/stores/gotoPick");
const { useUiStore } = await import("@/stores/ui");

/**
 * A pick in the go-to pages (stores/gotoPick): a caller's (thread.goto and pr.goto with pick,
 * internal/command's pickers), answered in dialog.answered, and the window's own with sections
 * (pickPullRequest). The pages' lists are GotoThread.test.tsx's and GotoPullRequest.test.tsx's.
 */

const CALLER = 'Page "release-notes.html"';
const rows = () => screen.queryAllByTestId("goto-row");
const keys = () => rows().map((r) => r.dataset.key);
const input = () => screen.getByTestId<HTMLInputElement>("goto-input");
const answers = () => invocationsOf("dialog.answered").map((i) => [i.args.answer, i.args.value].filter(Boolean).join(":"));
const selected = () => rows().find((r) => r.getAttribute("aria-selected") === "true")?.dataset.key;

async function settle(n = 3) {
  for (let i = 0; i < n; i++) {
    await act(async () => {
      await new Promise((r) => setTimeout(r, 0));
    });
  }
}

async function picker(view: string, params: Record<string, string> = {}) {
  render(<CommandPalette />);
  act(() => {
    showView(view, { pick: "true", id: "d1", window: "w1", caller: CALLER, ...params });
  });
  await settle();
}

beforeEach(() => {
  resetDaemon();
  seedWorld();
  seedPrWorld();
  openThread.mockClear();
  openedPr.length = 0;
});
afterEach(() => {
  act(() => {
    useUiStore.getState().closePalette();
  });
  cleanup();
});

describe("a caller's pick", () => {
  it("names who picks, says pick, and Enter answers with the row and opens nothing", async () => {
    await picker("thread.goto", { query: "refactor" });
    expect(screen.getByTestId("goto-pick").textContent).toBe(`Pick a thread for ${CALLER}`);
    expect(screen.getByTestId("goto-hints").textContent).toContain("⏎pick");
    expect(input().value).toBe("refactor");
    // The chip stays while the user types.
    fireEvent.change(input(), { target: { value: "refac" } });
    expect(screen.getByTestId("goto-pick")).toBeTruthy();
    fireEvent.keyDown(input(), { key: "Enter" });
    expect(answers()).toEqual(["done:s-1"]);
    expect(openThread).not.toHaveBeenCalled();
    expect(useUiStore.getState().palette.open).toBe(false);
    expect(useGotoPickStore.getState().pick).toBeNull();
  });

  it("leaves no trace: the page opens after it as the user left it, with no query", async () => {
    await picker("thread.goto", { query: "refactor" });
    fireEvent.keyDown(input(), { key: "Enter" });
    act(() => {
      presentGotoThread();
    });
    await settle();
    expect(input().value).toBe("");
    expect(screen.queryByTestId("goto-pick")).toBeNull();
    fireEvent.keyDown(input(), { key: "Enter" });
    expect(openThread).toHaveBeenCalledTimes(1);
    expect(answers()).toEqual(["done:s-1"]);
  });

  it("the palette closed without a pick declines", async () => {
    await picker("pr.goto");
    act(() => {
      useUiStore.getState().closePalette();
    });
    expect(answers()).toEqual(["declined"]);
  });

  it("the palette turned to another page declines", async () => {
    await picker("pr.goto");
    act(() => {
      useUiStore.getState().openThreadsPalette("");
    });
    await settle();
    expect(answers()).toEqual(["declined"]);
    expect(screen.queryByTestId("goto-pick")).toBeNull();
  });

  it("a caller that goes closes it, and hears nothing", async () => {
    await picker("pr.goto");
    act(() => {
      closeAsked({ id: "d1", window: "w1" });
    });
    expect(useUiStore.getState().palette.open).toBe(false);
    expect(answers()).toEqual([]);
  });

  it("does not take over the palette the user has open, typed in or not: busy", async () => {
    render(<CommandPalette />);
    act(() => {
      useUiStore.getState().openPalette();
    });
    await settle();
    act(() => {
      showView("pr.goto", { pick: "true", id: "d1", window: "w1", caller: CALLER });
    });
    await settle();
    expect(answers()).toEqual(["busy"]);
    expect(useUiStore.getState().palette.page).not.toBe("pullrequests");
    expect(screen.queryByTestId("goto-pick")).toBeNull();
  });

  it("another window's pick is not this one's", async () => {
    await picker("pr.goto", { window: "w2" });
    expect(useUiStore.getState().palette.open).toBe(false);
    expect(answers()).toEqual([]);
  });

  it("a pull request answers as owner/name#number", async () => {
    await picker("pr.goto");
    expect(screen.getByTestId("goto-pick").textContent).toBe(`Pick a pull request for ${CALLER}`);
    const first = keys()[0] ?? "";
    fireEvent.keyDown(input(), { key: "Enter" });
    expect(answers()).toEqual([`done:${first}`]);
    expect(openedPr).toEqual([]);
  });
});

describe("the window's own pick of a pull request", () => {
  const READY = "Ready to merge";
  const OTHERS = "Other pull requests";

  async function pick(onPick = vi.fn(), onCancel = vi.fn()) {
    render(<CommandPalette />);
    act(() => {
      pickPullRequest({
        sections: { titles: [READY, OTHERS], of: (k) => (k.number === 77 ? READY : OTHERS) },
        reason: (k) => (k.number === 10 ? "checks are failing" : ""),
        onPick,
        onCancel,
      });
    });
    await settle();
    return { onPick, onCancel };
  }

  it("shows its sections in order, with titles the keys and the row count pass over", async () => {
    await pick();
    const groups = screen.getAllByTestId("goto-group");
    expect(groups.map((g) => g.textContent)).toEqual([READY, OTHERS]);
    for (const g of groups) expect(g.getAttribute("role")).toBe("presentation");
    expect(keys()[0]).toBe("other-org/lib#77");
    const n = rows().length;
    expect(rows().map((r) => [r.getAttribute("aria-posinset"), r.getAttribute("aria-setsize")])).toEqual(rows().map((_, i) => [String(i + 1), String(n)]));
    // The first row is highlighted; up wraps to the last row, down comes back past the title.
    expect(selected()).toBe("other-org/lib#77");
    fireEvent.keyDown(input(), { key: "ArrowUp" });
    expect(selected()).toBe(keys().at(-1));
    fireEvent.keyDown(input(), { key: "ArrowDown" });
    expect(selected()).toBe("other-org/lib#77");
    fireEvent.keyDown(input(), { key: "ArrowDown" });
    expect(selected()).toBe(keys()[1]);
  });

  it("a dimmed row says why, and stays one to pick", async () => {
    const { onPick } = await pick();
    const dim = rows().find((r) => r.dataset.key === "alexwaumann/ghostty-playground#10") as HTMLElement;
    expect(within(dim).getByTestId("goto-row-meta").textContent).toContain("checks are failing");
    expect(dim.querySelector("[data-dimmed]")).not.toBeNull();
    expect(rows().filter((r) => r.querySelector("[data-dimmed]"))).toHaveLength(1);
    fireEvent.click(dim);
    expect(onPick).toHaveBeenCalledWith({ slug: "alexwaumann/ghostty-playground", number: 10 });
    expect(openedPr).toEqual([]);
    expect(answers()).toEqual([]);
  });

  it("names nobody in its chip; Escape cancels", async () => {
    const { onPick, onCancel } = await pick();
    expect(screen.getByTestId("goto-pick").textContent).toBe("Pick a pull request");
    act(() => {
      useUiStore.getState().closePalette();
    });
    expect(onCancel).toHaveBeenCalledTimes(1);
    expect(onPick).not.toHaveBeenCalled();
  });

  it("a pick that a new one replaces is cancelled", async () => {
    const first = await pick();
    act(() => {
      pickPullRequest({ onPick: vi.fn() });
    });
    expect(first.onCancel).toHaveBeenCalledTimes(1);
    expect(screen.queryAllByTestId("goto-group")).toEqual([]);
    expect(keys()[0]).toBe(`${SLUG}#142`);
  });
});
