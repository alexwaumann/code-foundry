import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { LayoutOpView } from "@/api/layout";
import { layoutOf, pane, seedLayout, space, tab } from "@/test/shellLayout";
import type { StatusLineKind } from "@/lib/statusLine";

const calls: string[][] = [];
vi.mock("@/shell/commands", () => ({
  closeTabNow: (id: string) => {
    calls.push(["tab.close", id]);
    return Promise.resolve(null);
  },
  focusTabNow: (id: string) => {
    calls.push(["tab.focus", id]);
    return Promise.resolve(true);
  },
  focusPaneNow: () => Promise.resolve(true),
  // The menu's Close and Close others wait for their commit before the keyboard follows (shell/tabMenuClose.ts).
  afterRev: () => Promise.resolve(),
  runLayoutCommand: (name: string, args: Record<string, string>) => {
    calls.push([name, args.tab ?? "", ...(args.others ? ["others"] : [])]);
    return Promise.resolve({ rev: 2, changed: true });
  },
  runLayoutOp: (_title: string, op: LayoutOpView) => {
    if (op.op === "keep_tab") calls.push([op.op, op.tab ?? ""]);
    return Promise.resolve();
  },
}));

const { PaneTabStrip } = await import("./PaneTabStrip");
const { tooltipText } = await import("@/test/tooltip");
const { useTabCut } = await import("@/shell/tabCut");
const { resetLayout } = await import("@/stores/layout");
const { useThreadsStore } = await import("@/stores/threads");
const { statusRegistry } = await import("@/lib/statusRegistry");
const { resetPageKeyboard, takePageKeyboard } = await import("@/shell/pageKeyboard");

const strip = layoutOf([
  space(
    pane("p-1", [tab("t-th", "thread", "s-1", { title: "Old name" }), tab("t-d", "diff", "s-1", { title: "main vs working" }), tab("t-prs", "prs"), tab("t-c", "compose")], "t-d"),
    "p-1",
  ),
]);

const tabs = () => screen.getAllByTestId("shell-tab");

beforeEach(async () => {
  calls.length = 0;
  resetLayout();
  resetPageKeyboard();
  useThreadsStore.setState({ byId: { "s-1": { id: "s-1", name: "Refactor sidebar tree" } } as never });
  await seedLayout(strip);
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  resetLayout();
});

describe("PaneTabStrip", () => {
  it("draws the pane's tabs in order, each named by its surface, the active one selected", () => {
    render(<PaneTabStrip paneId="p-1" focused />);
    expect(tabs().map((t) => t.getAttribute("data-tab-id"))).toEqual(["t-th", "t-d", "t-prs", "t-c"]);
    // A thread's tab is the thread's current name, not the layout's stored title.
    expect(tabs().map((t) => t.querySelector('[data-testid="shell-tab-label"]')?.textContent)).toEqual(["Refactor sidebar tree", "main vs working", "Pull Requests", "New thread"]);
    expect(screen.getAllByRole("tab").map((t) => t.getAttribute("aria-selected"))).toEqual(["false", "true", "false", "false"]);
    expect(tabs()[1]?.hasAttribute("data-active")).toBe(true);
  });

  it("renames a thread's tab when the thread is renamed", () => {
    render(<PaneTabStrip paneId="p-1" focused />);
    act(() => {
      useThreadsStore.setState({ byId: { "s-1": { id: "s-1", name: "Virtualize the sidebar" } } as never });
    });
    expect(tabs()[0]?.textContent).toContain("Virtualize the sidebar");
  });

  it("a click focuses a tab (tab.focus); the active tab of the focused pane asks nothing", () => {
    render(<PaneTabStrip paneId="p-1" focused />);
    const [thread, diff] = screen.getAllByRole("tab");
    if (!thread || !diff) throw new Error("tabs");
    fireEvent.click(diff);
    expect(calls).toEqual([]);
    fireEvent.click(thread);
    expect(calls).toEqual([["tab.focus", "t-th"]]);
  });

  it("a click on a tab asks its page for the keyboard (shell/pageKeyboard.ts), the active one's too: the press focused its pane first", () => {
    render(<PaneTabStrip paneId="p-1" focused />);
    const [, diff, prs] = screen.getAllByRole("tab");
    if (!diff || !prs) throw new Error("tabs");
    fireEvent.click(prs);
    expect(takePageKeyboard("t-prs")).toBe(true);
    fireEvent.click(diff);
    expect(takePageKeyboard("t-d")).toBe(true);
  });

  it("the active tab of a pane without the focus focuses on a click", () => {
    render(<PaneTabStrip paneId="p-1" focused={false} />);
    const diff = screen.getAllByRole("tab")[1];
    if (!diff) throw new Error("tab");
    fireEvent.click(diff);
    expect(calls).toEqual([["tab.focus", "t-d"]]);
  });

  it("the × and a middle click close a tab (tab.close), once its surface agreed (shell/closeTab.ts)", async () => {
    render(<PaneTabStrip paneId="p-1" focused />);
    fireEvent.click(screen.getByRole("button", { name: "Close Pull Requests" }));
    const thread = tabs()[0];
    if (!thread) throw new Error("tab");
    fireEvent(thread, new MouseEvent("auxclick", { bubbles: true, button: 1 }));
    await vi.waitFor(() => {
      expect(calls).toEqual([
        ["tab.close", "t-prs"],
        ["tab.close", "t-th"],
      ]);
    });
  });

  /** Every tab is 150px by nature; the strip is `width` wide (its padding, gaps, the "+", the collapse and the full screen buttons take 110px of it). */
  function stripOf(width: number): void {
    vi.spyOn(Element.prototype, "getBoundingClientRect").mockImplementation(function (this: Element) {
      if (this.getAttribute("data-testid") === "shell-tab-strip") return new DOMRect(0, 0, width, 44);
      if (this.hasAttribute("data-measure-tab")) return new DOMRect(0, 0, 150, 28);
      return new DOMRect(0, 0, 0, 0);
    });
  }

  it("fits tabs to the strip: the active tab keeps its whole name, the others shorten", () => {
    stripOf(530);
    render(<PaneTabStrip paneId="p-1" focused />);
    expect(tabs().map((t) => t.getAttribute("data-label"))).toEqual(["short", "full", "short", "short"]);
  });

  it("tight, tabs go icon-only, the farthest from the active tab first, with no × and the name kept for a screen reader", () => {
    stripOf(332);
    render(<PaneTabStrip paneId="p-1" focused />);
    const labels = tabs().map((t) => t.getAttribute("data-label"));
    expect(labels[3]).toBe("icon");
    expect(labels[1]).not.toBe("icon");
    expect(tabs()[3]?.querySelector('[data-testid="shell-tab-close"]')).toBeNull();
    expect(tabs()[3]?.querySelector(".sr-only")?.textContent).toBe("New thread");
  });

  it("with room for every tab, all show whole", () => {
    stripOf(1000);
    render(<PaneTabStrip paneId="p-1" focused />);
    expect(tabs().map((t) => t.getAttribute("data-label"))).toEqual(["full", "full", "full", "full"]);
  });

  it.each([
    { name: "idle", thread: { status: "idle" }, kind: null, tone: null },
    { name: "working", thread: { status: "busy" }, kind: "working", tone: "bg-cf-info" },
    { name: "a permission ask", thread: { status: "attention", statusReason: "permission: Bash" }, kind: "input", tone: "bg-cf-warning" },
    { name: "done", thread: { status: "attention", statusReason: "finished" }, kind: "finished", tone: "bg-cf-success" },
    { name: "an error", thread: { status: "error" }, kind: "error", tone: "bg-cf-error" },
    { name: "archived while asking", thread: { status: "attention", statusReason: "permission: Bash", archivedAtMs: 1 }, kind: null, tone: null },
  ])("a thread's tab icon carries its status's dot, active or not: $name", ({ thread, kind, tone }) => {
    act(() => {
      useThreadsStore.setState({ byId: { "s-1": { id: "s-1", name: "Refactor sidebar tree", statusReason: "", archivedAtMs: null, ...thread } } as never });
    });
    render(<PaneTabStrip paneId="p-1" focused />);
    const dots = tabs().map((t) => t.querySelector('[data-testid="shell-tab-status"]'));
    // Only the thread's own tab, not its diff; the thread's tab is not the active one here.
    expect(dots.slice(1).every((d) => d === null)).toBe(true);
    const dot = dots[0] ?? null;
    if (kind === null) {
      expect(dot).toBeNull();
      return;
    }
    expect(dot?.getAttribute("data-kind")).toBe(kind);
    expect(dot?.classList.contains(tone)).toBe(true);
    expect(dot?.getAttribute("aria-label")).toBe(statusRegistry[kind as StatusLineKind].word);
  });

  it("a linked tab's hover names its thread; another tab's only a cut name", () => {
    stripOf(1000);
    render(<PaneTabStrip paneId="p-1" focused />);
    const [thread, diff] = screen.getAllByRole("tab");
    if (!thread || !diff) throw new Error("tabs");
    expect(tooltipText(diff)).toBe("Diff of Refactor sidebar tree");
    expect(tooltipText(thread)).toBeNull();
  });

  it("tells the header whether the active tab's name is cut", () => {
    const cut = () => useTabCut.getState().cut["p-1"] ?? false;
    stripOf(1000);
    render(<PaneTabStrip paneId="p-1" focused />);
    expect(cut()).toBe(false);
    cleanup();
    stripOf(250);
    render(<PaneTabStrip paneId="p-1" focused />);
    expect(cut()).toBe(true);
    // A strip that goes forgets its pane.
    cleanup();
    expect("p-1" in useTabCut.getState().cut).toBe(false);
  });
});

describe("a preview tab", () => {
  const withPreview = (active: string) =>
    layoutOf([space(pane("p-1", [tab("t-a", "thread", "s-1"), tab("t-pv", "thread", "s-2", { preview: true })], active), "p-1")]);
  const tabOf = (id: string) => tabs().find((t) => t.getAttribute("data-tab-id") === id) as HTMLElement;

  beforeEach(async () => {
    useThreadsStore.setState({ byId: { "s-1": { id: "s-1", name: "Sizes" }, "s-2": { id: "s-2", name: "Reviewer", archivedAtMs: 1 } } as never });
    await seedLayout(withPreview("t-pv"));
  });

  it("a double click keeps a preview (once); a kept tab's double click does nothing", () => {
    render(<PaneTabStrip paneId="p-1" focused />);
    fireEvent.doubleClick(tabOf("t-a"));
    expect(calls).toEqual([]);
    fireEvent.doubleClick(tabOf("t-pv").querySelector('[data-testid="shell-tab-label"]') as HTMLElement);
    expect(calls).toEqual([["keep_tab", "t-pv"]]);
  });

  it("reading keeps nothing: a click on it, its keyboard focus", () => {
    render(<PaneTabStrip paneId="p-1" focused={false} />);
    const pv = screen.getAllByRole("tab")[1];
    if (!pv) throw new Error("tab");
    pv.focus();
    fireEvent.click(pv);
    expect(calls).toEqual([["tab.focus", "t-pv"]]);
  });
});

describe("every tab's context menu ends with Close and Close others", () => {
  const settle = () =>
    act(async () => {
      await new Promise((r) => setTimeout(r, 0));
    });
  function openMenu(id: string): HTMLElement {
    render(<PaneTabStrip paneId="p-1" focused />);
    const el = tabs().find((t) => t.getAttribute("data-tab-id") === id);
    if (!el) throw new Error(`no tab ${id}`);
    fireEvent.contextMenu(el);
    return screen.getByTestId("shell-tab-menu");
  }
  const items = (menu: HTMLElement) =>
    [...menu.querySelectorAll('[role^="menuitem"], [role="separator"]')].map((e) => (e.getAttribute("role") === "separator" ? "—" : `${e.textContent}${e.getAttribute("aria-checked") === "true" ? " ✓" : ""}${e.hasAttribute("data-disabled") ? " (off)" : ""}`));

  it.each([
    ["an unlinked page", "t-prs", ["Close⌘W", "Close others"]],
    ["a composer", "t-c", ["Close⌘W", "Close others"]],
    ["a linked diff: its switch, then the closes", "t-d", ["Closes with thread ✓", "—", "Close⌘W", "Close others"]],
  ])("%s", (_name, id, want) => {
    expect(items(openMenu(id))).toEqual(want);
  });

  it("acts on the tab right-clicked, not the pane's active one", async () => {
    fireEvent.click(within(openMenu("t-prs")).getByTestId("shell-tab-menu-close-others"));
    await settle();
    expect(calls).toEqual([["tab.close", "t-prs", "others"]]);
    cleanup();
    calls.length = 0;
    fireEvent.click(within(openMenu("t-c")).getByTestId("shell-tab-menu-close"));
    await settle();
    expect(calls).toEqual([["tab.close", "t-c"]]);
  });

  it("Close others is off for a tab alone in its pane", async () => {
    await seedLayout(layoutOf([space(pane("p-1", [tab("t-prs", "prs")]), "p-1")]));
    expect(items(openMenu("t-prs"))).toEqual(["Close⌘W", "Close others (off)"]);
  });
});
