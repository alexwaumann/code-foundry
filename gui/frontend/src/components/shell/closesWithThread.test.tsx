import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ThreadView } from "@/api/threads";
import { layoutOf, pane, row, seedLayout, space, tab } from "@/test/shellLayout";

// The "Closes with thread" switch (docs/notes/tab-closes-with-thread.md): the row under a linked
// tab's strip and the tab's context menu run tab.closes-with-thread with the value they show.
const runs: { name: string; args: Record<string, string> }[] = [];
const runCommandForResult = vi.hoisted(() => vi.fn());
vi.mock("@/stores/commands", async (orig) => ({ ...(await orig<typeof import("@/stores/commands")>()), runCommandForResult }));

const { LinkedRow } = await import("./LinkedRow");
const { TabContextMenu } = await import("./PaneTabStrip");
const { resetLayout, useLayoutStore } = await import("@/stores/layout");
const { useThreadsStore } = await import("@/stores/threads");

const thread = { id: "s-1", name: "Treat a gateway error that comes back at once as the network", status: "idle", createdBy: "", archivedAtMs: null, snoozedUntilMs: null, linkedPullRequests: [] } as unknown as ThreadView;

beforeEach(async () => {
  runs.length = 0;
  runCommandForResult.mockImplementation((name: string, args: Record<string, string>) => {
    runs.push({ name, args });
    return Promise.resolve({ message: "", resultJson: "" });
  });
  resetLayout();
  useThreadsStore.setState({ byId: { "s-1": thread }, order: ["s-1"], loaded: true });
  await seedLayout(
    layoutOf([
      space(
        row("s-r", [
          pane("p-1", [tab("t-th", "thread", "s-1", { key: "thread:s-1" })]),
          pane("p-2", [tab("t-pr", "pullrequest", "s-1", { key: "pr:o/r#940" }), tab("t-off", "pullrequest", "s-1", { key: "pr:o/r#941", stays: true }), tab("t-term", "terminal", "s-1", { key: "term:t-x", params: { terminal: "t-x" } }), tab("t-prs", "prs", "", { key: "prs" })], "t-pr"),
        ]),
        "p-1",
      ),
    ]),
  );
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  resetLayout();
});

const settle = () => act(() => new Promise((r) => setTimeout(r, 0)));
const tabOf = (id: string) => {
  const t = useLayoutStore.getState().tabs[id];
  if (!t) throw new Error(id);
  return t;
};

describe("the switch at the right of the linked row", () => {
  it("shows on for a tab that closes with its thread and off for one that stays, and runs the verb with the new value", async () => {
    render(<LinkedRow tab={tabOf("t-pr")} />);
    const sw = screen.getByTestId("shell-linked-row-closes-switch");
    expect(sw.getAttribute("aria-checked")).toBe("true");
    expect(sw.getAttribute("aria-label")).toBe("Closes with thread");
    expect(screen.getByTestId("shell-linked-row-closes-words").textContent).toBe("Closes with thread");
    fireEvent.click(sw);
    await settle();
    expect(runs).toEqual([{ name: "tab.closes-with-thread", args: { tab: "t-pr", on: "false" } }]);
    cleanup();
    runs.length = 0;
    render(<LinkedRow tab={tabOf("t-off")} />);
    expect(screen.getByTestId("shell-linked-row-closes-switch").getAttribute("aria-checked")).toBe("false");
    // The words are its label: a press on them flips it too.
    fireEvent.click(screen.getByTestId("shell-linked-row-closes-words"));
    await settle();
    expect(runs).toEqual([{ name: "tab.closes-with-thread", args: { tab: "t-off", on: "true" } }]);
  });

  it("follows the daemon: a change to the tab's flag redraws the switch", () => {
    render(<LinkedRow tab={tabOf("t-pr")} />);
    act(() => {
      const s = useLayoutStore.getState();
      useLayoutStore.setState({ tabs: { ...s.tabs, "t-pr": { ...tabOf("t-pr"), stays: true } } });
    });
    cleanup();
    render(<LinkedRow tab={tabOf("t-pr")} />);
    expect(screen.getByTestId("shell-linked-row-closes-switch").getAttribute("aria-checked")).toBe("false");
  });
});

describe("the row as its pane narrows (measured)", () => {
  /** Widths by element: the row, its natural-width copy, the name and the words in that copy. */
  function widths(row: number) {
    vi.spyOn(Element.prototype, "getBoundingClientRect").mockImplementation(function (this: Element) {
      const id = this.getAttribute("data-testid") ?? this.getAttribute("data-fit") ?? "";
      const w = { "shell-linked-row": row, "shell-linked-row-probe": 630, name: 330, words: 118 }[id] ?? 0;
      return { width: w, height: 32, x: 0, y: 0, top: 0, left: 0, right: w, bottom: 32, toJSON: () => ({}) };
    });
  }

  it.each([
    ["wide: the words show, the switch needs no tooltip", 640, true],
    ["the pane's minimum: the name is cut, the words stay", 480, true],
    ["a terminal-only pane: the words drop, the switch keeps its name in a tooltip", 300, false],
  ])("%s", (_name, row, words) => {
    widths(row);
    render(<LinkedRow tab={tabOf("t-pr")} />);
    expect(screen.getByTestId("shell-linked-row").hasAttribute("data-words")).toBe(words);
    expect(screen.queryByTestId("shell-linked-row-closes-words") !== null).toBe(words);
    expect(screen.getByTestId("shell-linked-row-closes-switch").hasAttribute("data-tip")).toBe(!words);
    // The kind and the name never drop.
    expect(screen.getByTestId("shell-linked-row-link").textContent).toBe(`Pull request of ${thread.name}`);
  });
});

describe("the tab's context menu", () => {
  function openMenu(id: string): HTMLElement | null {
    render(
      <TabContextMenu tab={tabOf(id)}>
        <div data-testid="trigger">tab</div>
      </TabContextMenu>,
    );
    fireEvent.contextMenu(screen.getByTestId("trigger"));
    return screen.queryByTestId("shell-tab-menu");
  }
  const items = (menu: HTMLElement) => [...menu.querySelectorAll('[role^="menuitem"], [role="separator"]')].map((e) => (e.getAttribute("role") === "separator" ? "—" : `${e.textContent}${e.getAttribute("aria-checked") === "true" ? " ✓" : ""}`));

  it("of a linked pull request has the switch, checked while on; a pick runs the verb", async () => {
    const menu = openMenu("t-pr");
    if (!menu) throw new Error("no menu");
    expect(items(menu)).toEqual(["Closes with thread ✓", "—", "Close⌘W", "Close others"]);
    fireEvent.click(within(menu).getByTestId("shell-tab-menu-closes"));
    await settle();
    expect(runs).toEqual([{ name: "tab.closes-with-thread", args: { tab: "t-pr", on: "false" } }]);
  });

  it("of a tab that stays shows it unchecked", () => {
    const menu = openMenu("t-off");
    if (!menu) throw new Error("no menu");
    expect(items(menu)).toEqual(["Closes with thread", "—", "Close⌘W", "Close others"]);
  });

  it("of a linked terminal ends its own items with it", () => {
    const menu = openMenu("t-term");
    if (!menu) throw new Error("no menu");
    expect(items(menu)).toEqual(["Rename…", "Automatic name", "—", "Close terminal", "Close others", "—", "Closes with thread ✓"]);
  });

  it("of an unlinked tab has none, only the closes every tab's menu ends with", () => {
    const menu = openMenu("t-prs");
    if (!menu) throw new Error("no menu");
    expect(items(menu)).toEqual(["Close⌘W", "Close others"]);
  });
});
