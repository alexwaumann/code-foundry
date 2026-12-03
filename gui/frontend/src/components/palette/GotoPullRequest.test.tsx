import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { CommandView } from "@/api/command";
import type { ThreadView } from "@/api/threads";

/** The rows the virtualizer says are on screen ([start, end], inclusive); null: every row. */
const onScreen = vi.hoisted(() => ({ range: null as { startIndex: number; endIndex: number } | null }));
vi.mock("@tanstack/react-virtual", () => ({
  useVirtualizer: (o: { count: number; estimateSize: (i: number) => number; getItemKey: (i: number) => string | number }) => {
    const items: { index: number; key: string | number; start: number; size: number; end: number }[] = [];
    let at = 0;
    for (let i = 0; i < o.count; i++) {
      const size = o.estimateSize(i);
      items.push({ index: i, key: o.getItemKey(i), start: at, size, end: at + size });
      at += size;
    }
    return { getVirtualItems: () => items, getTotalSize: () => at, measure: () => undefined, scrollToIndex: () => undefined, scrollToOffset: () => undefined, range: onScreen.range };
  },
}));
const opened = vi.hoisted(() => [] as unknown[]);
vi.mock("@/stores/prPanel", async (orig) => ({
  ...(await orig<typeof import("@/stores/prPanel")>()),
  openPullRequestInPanel: (ref: unknown) => {
    opened.push(ref);
    return true;
  },
}));
vi.mock("@/api/command", async (orig) => ({ ...(await orig<typeof import("@/api/command")>()), ...(await import("@/test/daemonFakes")).commandFakes }));
vi.mock("@/api/gh", async (orig) => ({ ...(await orig<typeof import("@/api/gh")>()), ...(await import("@/test/prWorld")).prGhFakes }));

const { CommandPalette } = await import("./CommandPalette");
const { daemon, resetDaemon } = await import("@/test/daemonFakes");
const { seedPrWorld, SLUG } = await import("@/test/prWorld");
const { presentGotoPullRequest } = await import("@/stores/gotoPullRequest");
const { dashboardResource, pullRequestDetailResource, usePollStore } = await import("@/stores/gh");
const { resetPrefetch } = await import("@/stores/prPrefetch");
const { useThreadsStore } = await import("@/stores/threads");
const { useUiStore } = await import("@/stores/ui");

/**
 * Go to Pull Request (pr.goto; docs/notes/palette-go-to-pull-request.md) over the mock's pull
 * request world (src/test/prWorld.ts), and the command list's jump to it on a typed number.
 * The order and the statuses' words are lib/gotoPullRequest.test.ts's; this checks the page
 * lists, draws, reads and opens what it ranks. The e2e test keeps the keystrokes across the
 * jump in a real browser, and focus.
 */

const cmd = (name: string, title: string, o: Partial<CommandView> = {}): CommandView => ({ name, title, description: "", category: "General", args: [], keybindings: [], available: true, ...o });

const palette = () => screen.getByTestId("palette");
const input = () => within(palette()).getByRole<HTMLInputElement>("combobox");
const rows = () => screen.queryAllByTestId("goto-row");
const keys = () => rows().map((r) => r.dataset.key);
const rowOf = (key: string) => rows().find((r) => r.dataset.key === key) as HTMLElement;
const text = (row: HTMLElement, id: string) => row.querySelector(`[data-testid="${id}"]`)?.textContent;

async function settle(n = 3) {
  for (let i = 0; i < n; i++) {
    await act(async () => {
      await new Promise((r) => setTimeout(r, 0));
    });
  }
}

async function openPage() {
  render(<CommandPalette />);
  presentGotoPullRequest();
  await settle();
  await waitFor(() => {
    expect(rows().length).toBeGreaterThan(3);
  });
}

async function openCommands() {
  render(<CommandPalette />);
  act(() => {
    useUiStore.getState().openPalette();
  });
  await settle();
}

function type(q: string) {
  fireEvent.change(input(), { target: { value: q } });
}

function linkThread(id: string, links: readonly [string, number][]): void {
  const linkedPullRequests = links.map(([slug, number]) => ({ slug, number, url: `https://github.com/${slug}/pull/${String(number)}`, linkedAt: null }));
  useThreadsStore.setState((s) => ({ byId: { ...s.byId, [id]: { id, linkedPullRequests } as unknown as ThreadView } }));
}

let world = seedPrWorld();
// cmdk scrolls its highlighted item into view; jsdom has no layout.
Element.prototype.scrollIntoView = () => undefined;

beforeEach(() => {
  resetDaemon();
  world = seedPrWorld();
  resetPrefetch();
  opened.length = 0;
  onScreen.range = null;
  usePollStore.setState({ lastError: "" });
  dashboardResource.store.setState({ entries: {} });
  pullRequestDetailResource.store.setState({ entries: {} });
  useThreadsStore.setState({ byId: {}, order: [] });
  daemon.commands = [cmd("thread.new", "New Thread", { category: "Thread" }), cmd("pr.goto", "Go to Pull Request", { category: "View" }), cmd("worktree.create", "Create Worktree", { args: [{ name: "branch", type: "string", required: true, description: "Branch name", enumValues: [], defaultValue: "" }] })];
});
afterEach(() => {
  act(() => {
    useUiStore.getState().closePalette();
  });
  cleanup();
});

describe("Go to Pull Request", () => {
  it("opens on its page, field focused, every pull request the app knows; no chip and no way back", async () => {
    await openPage();
    expect(palette().dataset.mode).toBe("pullrequests");
    expect(input()).toBe(document.activeElement);
    expect(input().placeholder).toBe("Number or title…");
    expect(screen.queryByTestId("goto-lead")).toBeNull();
    expect(screen.getByTestId("goto-hints").textContent).toBe("⏎openescclose");
    // Open ones first, then merged; every repository (the viewer's and the projects').
    expect(keys()[0]).toBe(`${SLUG}#142`);
    expect(keys()).toContain("other-org/lib#77");
    expect(keys().at(-1)).toBe("alexwaumann/ghostty-playground#10");
    // Backspace on the empty field stays: the page was not reached from the command list.
    fireEvent.keyDown(input(), { key: "Backspace" });
    expect(palette().dataset.mode).toBe("pullrequests");
  });

  it("draws the state icon, #N muted, the title, and the repository with a status", async () => {
    await openPage();
    const ready = rowOf(`${SLUG}#142`);
    expect(ready.querySelector("svg")?.getAttribute("aria-label")).toBe("open");
    expect(text(ready, "goto-pr-number")).toBe("#142");
    expect(text(ready, "goto-row-label")).toBe("#142feat(gui): virtualized sidebar tree with thread rows");
    expect(text(ready, "goto-row-meta")).toBe("code-foundry · Ready to merge");
    expect(text(rowOf(`${SLUG}#139`), "goto-row-meta")).toBe("code-foundry · Review requested");
    const draft = rowOf(`${SLUG}#149`);
    expect(draft.querySelector("svg")?.getAttribute("aria-label")).toBe("draft");
    expect(text(draft, "goto-row-meta")).toBe("code-foundry · Draft");
    const merged = rowOf(`${SLUG}#138`);
    expect(merged.querySelector("svg")?.getAttribute("aria-label")).toBe("merged");
    expect(text(merged, "goto-row-meta")).toMatch(/^code-foundry · Merged \d+d ago$/);
  });

  it("a number lists that pull request and those starting with it, a title query emphasizes its match", async () => {
    await openPage();
    type("#142");
    expect(keys()).toEqual([`${SLUG}#142`]);
    expect(rowOf(`${SLUG}#142`).querySelector("[data-hit]")).toBeNull();
    type("glyph");
    expect(keys()).toEqual(["alexwaumann/ghostty-playground#14", "alexwaumann/ghostty-playground#12"]);
    expect([...palette().querySelectorAll("[data-hit]")].map((e) => e.textContent)).toEqual(["glyph", "glyph"]);
    type("no such thing");
    expect(screen.getByTestId("goto-empty").textContent).toBe("No pull requests match.");
  });

  it("Enter opens the highlighted pull request in its tab and closes the palette; a click opens its row", async () => {
    await openPage();
    type("glyph");
    fireEvent.keyDown(input(), { key: "ArrowDown" });
    fireEvent.keyDown(input(), { key: "Enter" });
    expect(opened).toEqual([{ slug: "alexwaumann/ghostty-playground", number: 12 }]);
    expect(useUiStore.getState().palette.open).toBe(false);
    cleanup();
    await openPage();
    fireEvent.click(rowOf(`${SLUG}#139`));
    expect(opened.at(-1)).toEqual({ slug: SLUG, number: 139 });
  });

  it("a linked pull request nothing has read is listed by number and repository; only on screen is its detail read", async () => {
    // The first five rows are on screen; a thread links #131 once the lists are listed: it
    // sorts last (state unknown), off screen.
    onScreen.range = { startIndex: 0, endIndex: 4 };
    await openPage();
    act(() => {
      linkThread("s-1", [[SLUG, 131]]);
    });
    const row = rowOf(`${SLUG}#131`);
    expect(text(row, "goto-row-label")).toBe("#131");
    expect(text(row, "goto-row-meta")).toBe("code-foundry");
    expect(row.querySelector("svg")?.getAttribute("aria-label")).toBe("unknown");
    await settle();
    expect(world.reads.detail.get(`${SLUG}#131`)).toBeUndefined();
    // Typed, it is on screen: one read, then its title and state.
    type("131");
    await waitFor(() => {
      expect(text(rowOf(`${SLUG}#131`), "goto-row-meta")).toBe("code-foundry · Closed");
    });
    expect(text(rowOf(`${SLUG}#131`), "goto-row-label")).toBe("#131feat(gui): tabbed terminals (superseded by split panes)");
    expect(world.reads.detail.get(`${SLUG}#131`)).toBe(1);
  });
});

describe("the command list's jump to Go to Pull Request", () => {
  it("# as the first character: the page with the query, its chip, and ⌫ back to commands", async () => {
    await openCommands();
    expect(input().placeholder).toBe("Type a command, or a pull request number…");
    type("#");
    expect(palette().dataset.mode).toBe("pullrequests");
    expect(input().value).toBe("#");
    expect(input()).toBe(document.activeElement);
    expect(screen.getByTestId("goto-lead").textContent).toBe("Go to Pull Request");
    expect(screen.getByTestId("goto-hints").textContent).toBe("⏎open⌫back to commandsescclose");
    type("#14");
    expect(palette().dataset.mode).toBe("pullrequests");
    // Backspace with text left edits it; on the empty field it goes back to the commands, empty.
    type("");
    fireEvent.keyDown(input(), { key: "Backspace" });
    expect(palette().dataset.mode).toBe("commands");
    expect(input().value).toBe("");
    expect(useUiStore.getState().palette).toMatchObject({ open: true, page: "commands" });
  });

  it.each([
    ["a digit no command matches", [] as CommandView[], "pullrequests"],
    ["a digit some command matches", [cmd("pane.focus.9", "Focus Pane 9")], "commands"],
  ])("%s", async (_name, extra, mode) => {
    daemon.commands = [...daemon.commands, ...extra];
    await openCommands();
    type("9");
    expect(palette().dataset.mode).toBe(mode);
    expect(input().value).toBe("9");
  });

  it("a letter first, or a digit after it, stays on the commands", async () => {
    await openCommands();
    type("n");
    type("n1");
    expect(palette().dataset.mode).toBe("commands");
  });

  it("not while a command asks for its arguments", async () => {
    await openCommands();
    fireEvent.click(palette().querySelector('[data-command="worktree.create"]') as HTMLElement);
    await settle();
    expect(palette().dataset.mode).toBe("args");
    type("1");
    expect(palette().dataset.mode).toBe("args");
    expect(input().value).toBe("1");
  });

  it("an input method composing: the commands stay until it commits, then the page takes the text", async () => {
    await openCommands();
    fireEvent.compositionStart(input());
    type("1");
    expect(palette().dataset.mode).toBe("commands");
    fireEvent.compositionEnd(input());
    expect(palette().dataset.mode).toBe("pullrequests");
    expect(input().value).toBe("1");
  });
});
