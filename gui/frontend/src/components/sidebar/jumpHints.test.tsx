import { act, cleanup, render, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ThreadView } from "@/api/threads";
import { layoutOf, pane, seedLayout, space, tab } from "@/test/shellLayout";
import { withNeeds } from "@/test/needs";

// jsdom lays nothing out: this stand-in draws every row at its estimate (the real geometry is e2e's).
vi.mock("@tanstack/react-virtual", () => ({
  useVirtualizer: (o: { count: number; estimateSize: (i: number) => number; getItemKey: (i: number) => string | number; gap?: number }) => {
    const items: { index: number; key: string | number; start: number; size: number; end: number }[] = [];
    let at = 0;
    for (let i = 0; i < o.count; i++) {
      const size = o.estimateSize(i);
      items.push({ index: i, key: o.getItemKey(i), start: at, size, end: at + size });
      at += size + (o.gap ?? 0);
    }
    return { getVirtualItems: () => items, getTotalSize: () => at, measure: () => undefined, measureElement: () => undefined, scrollToIndex: () => undefined, scrollToOffset: () => undefined };
  },
}));
vi.mock("@/ember/stores/ember", async (orig) => ({ ...(await orig<typeof import("@/ember/stores/ember")>()), holdEmberBoard: () => () => undefined }));
vi.mock("@/components/sidebar/useLinkedPrs", async (orig) => ({ ...(await orig<typeof import("@/components/sidebar/useLinkedPrs")>()), useSidebarDashboard: () => undefined }));
const runCommandForResult = vi.hoisted(() => vi.fn(() => Promise.resolve({ message: "", resultJson: "{}" })));
vi.mock("@/stores/commands", async (orig) => ({ ...(await orig<typeof import("@/stores/commands")>()), runCommandForResult }));
vi.mock("@/api/threadSearch", async (orig) => ({ ...(await orig<typeof import("@/api/threadSearch")>()), readAskItems: () => new Promise(() => undefined) }));

const { Sidebar } = await import("./Sidebar");
const { HIDDEN_UNDER_JUMP } = await import("./jumpHints");
const { useJumpHoldStore } = await import("@/keys/jumpHold");
const { resetLayout } = await import("@/stores/layout");
const { useThreadsStore } = await import("@/stores/threads");
const { useProjectsStore } = await import("@/stores/projects");
const { useSettingsStore } = await import("@/stores/settings");
const { useShellSidebarStore } = await import("@/stores/shellSidebar");
const { sidebarThreadOrder } = await import("@/stores/shellList");
const { HOME, useUiStore } = await import("@/stores/ui");
const { resetNeeds } = await import("@/stores/needs");
const { useThreadStore } = await import("@/stores/thread");

/**
 * cmd+1..9's numbers on the sidebar while cmd is held: which row or icon shows which number, that
 * they are cmd+1..9's order in the expanded list and on the rail, what they hide and what they leave
 * alone. When cmd counts as held is keys/jumpHold.test.ts's; the tile's place on the row and that
 * nothing moves are e2e's (sidebar-jump-numbers.spec.ts).
 */

const thread = (o: Partial<ThreadView>) =>
  withNeeds({
    id: "s-1",
    name: "Write thread docs",
    projectId: "api",
    worktreePath: "/w/api",
    workspaceId: "",
    projectIds: ["api"],
    checkoutPaths: [],
    branch: "feat/sidebar",
    createdWorktree: false,
    pendingWorktreePath: "",
    pendingMove: null,
    pinned: false,
    archivedAtMs: null,
    snoozedUntilMs: null,
    savedAtMs: null,
    createdBy: "",
    createdByName: "",
    parentId: "",
    linkedPullRequests: [],
    status: "idle",
    statusReason: "",
    state: "connected",
    backgroundShellsRunning: 0,
    ...o,
  } as ThreadView);

const PROJECT = { id: "api", name: "code-foundry", git: true, githubSlug: "", remotes: [], worktrees: [{ path: "/w/api", branch: "feat/sidebar", head: "a", isMain: true }] };

/** Creation order: idle i-1..i-10 (listed newest first), an ask, a busy thread (Working), a snoozed one. */
const WORLD: ThreadView[] = [
  ...Array.from({ length: 10 }, (_, i) => thread({ id: `i-${String(i + 1)}`, name: `Idle ${String(i + 1)}`, lastActivityAtMs: 1000 + i })),
  thread({ id: "ask", name: "Ask", status: "attention", statusReason: "permission", statusChangedAtMs: Date.now() }),
  thread({ id: "busy", name: "Busy", status: "busy" }),
  thread({ id: "zz", name: "Snoozed", snoozedUntilMs: Date.now() + 3_600_000 }),
];

function setThreads(...ts: ThreadView[]): void {
  act(() => {
    useThreadsStore.setState({ byId: Object.fromEntries(ts.map((t) => [t.id, t])), order: ts.map((t) => t.id), loaded: true });
  });
}

const hold = (on: boolean) => {
  act(() => {
    useJumpHoldStore.setState({ held: on });
  });
};

beforeEach(async () => {
  Element.prototype.scrollIntoView = vi.fn();
  resetLayout();
  useShellSidebarStore.setState({ needsCollapsed: false, activeCollapsed: false });
  resetNeeds();
  useSettingsStore.setState({ snapshot: null });
  useUiStore.setState({
    selection: HOME,
    cursorKey: null,
    sidebarExpanded: true,
    workingCollapsed: false,
    snoozedCollapsed: true,
    archivedCollapsed: true,
    renamingThreadId: null,
    palette: { open: false, query: "", commandName: null, page: "commands", returnTo: "content" },
  });
  useProjectsStore.setState({ byId: { api: PROJECT } as never, order: ["api"] });
  useJumpHoldStore.setState({ held: false });
  setThreads(...WORLD);
  await seedLayout(layoutOf([space(pane("p-1", [tab("t-1", "thread", "i-1", { key: "thread:i-1" })], "t-1"), "p-1", { drafts: [{ id: "d-1", label: "Release notes", params: {} }] })]));
  useThreadStore.setState({ logs: {}, pending: {}, synced: {}, answering: {} });
});

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
  resetLayout();
});

const show = () => render(<Sidebar />);
const row = (id: string) => document.querySelector<HTMLElement>(`[data-row-key="s:${id}"]`) as HTMLElement;
/** The numbers drawn, thread id to number, top to bottom. */
const drawn = () =>
  [...document.querySelectorAll<HTMLElement>('[data-row-key^="s:"]')].flatMap((r) => {
    const hint = within(r).queryByTestId("jump-hint");
    return hint ? [[r.getAttribute("data-row-key")?.slice(2), Number(hint.getAttribute("data-n"))]] : [];
  });
/** cmd+1..9's targets as the key handler computes them, numbered. */
const jumps = () => sidebarThreadOrder().slice(0, 9).map((id, i) => [id, i + 1]);

describe("the expanded list", () => {
  it("numbers the first nine threads cmd+1..9 reach, in their order; nothing before cmd is held or after it goes", () => {
    show();
    expect(screen.queryAllByTestId("jump-hint")).toHaveLength(0);
    hold(true);
    expect(drawn()).toEqual([
      ["ask", 1],
      ["i-10", 2],
      ["i-9", 3],
      ["i-8", 4],
      ["i-7", 5],
      ["i-6", 6],
      ["i-5", 7],
      ["i-4", 8],
      ["i-3", 9],
    ]);
    expect(drawn()).toEqual(jumps());
    hold(false);
    expect(screen.queryAllByTestId("jump-hint")).toHaveLength(0);
  });

  it("rows past the ninth and drafts are left as they are: no number, no data-jump", () => {
    show();
    hold(true);
    for (const id of ["i-2", "i-1", "busy"]) {
      expect(within(row(id)).queryByTestId("jump-hint")).toBeNull();
      expect(row(id).hasAttribute("data-jump")).toBe(false);
    }
    const draft = document.querySelector<HTMLElement>('[data-row-key="d:d-1"]') as HTMLElement;
    expect(within(draft).queryByTestId("jump-hint")).toBeNull();
    expect(draft.hasAttribute("data-jump")).toBe(false);
  });

  it("line 1's right slot stays in place, hidden under the number: the status slot and a Needs you row's ask", () => {
    show();
    hold(true);
    expect(row("i-10").getAttribute("data-jump")).toBe("2");
    const slot = within(row("i-10")).getByTestId("row-hover-slot");
    expect(slot.className).toContain(HIDDEN_UNDER_JUMP);
    expect(row("ask").getAttribute("data-jump")).toBe("1");
    const ask = within(row("ask")).getByTestId("row-ask").parentElement as HTMLElement;
    expect(ask.className).toContain(HIDDEN_UNDER_JUMP);
    // The tile is not a target and is not read out.
    const hint = within(row("i-10")).getByTestId("jump-hint");
    expect(hint.getAttribute("aria-hidden")).toBe("true");
    expect(hint.className).toContain("pointer-events-none");
  });

  it("a collapsed section's rows are not numbered; the numbers move on to the next rows, as the jump does", () => {
    useShellSidebarStore.setState({ activeCollapsed: true });
    show();
    hold(true);
    expect(drawn()).toEqual([
      ["ask", 1],
      ["busy", 2],
    ]);
    expect(drawn()).toEqual(jumps());
  });

  it("an open Snoozed footer's one-line row is numbered when cmd+1..9 reach it, its time hidden in place", () => {
    setThreads(WORLD[0] as ThreadView, WORLD[12] as ThreadView);
    act(() => {
      useUiStore.setState({ snoozedCollapsed: false });
    });
    show();
    hold(true);
    expect(drawn()).toEqual([
      ["i-1", 1],
      ["zz", 2],
    ]);
    expect(drawn()).toEqual(jumps());
    expect(within(row("zz")).getByTestId("row-quiet-end").className).toContain(HIDDEN_UNDER_JUMP);
  });

  it.each<[string, Partial<ReturnType<typeof useUiStore.getState>>]>([
    ["the command palette", { palette: { open: true, query: "", commandName: null, page: "commands", returnTo: "content" } }],
    ["the project picker", { palette: { open: true, query: "", commandName: null, page: "projects", returnTo: "content" } }],
    ["a rename", { renamingThreadId: "i-5" }],
  ])("none while %s is open", (_name, ui) => {
    act(() => {
      useUiStore.setState(ui);
    });
    show();
    hold(true);
    expect(screen.queryAllByTestId("jump-hint")).toHaveLength(0);
  });
});

describe("the rail", () => {
  beforeEach(() => {
    useUiStore.setState({ sidebarExpanded: false });
  });

  it("numbers its first nine icons in cmd+1..9's order, the digit in the icon's place (the icon hidden, kept)", () => {
    show();
    hold(true);
    expect(drawn()).toEqual(jumps());
    expect(drawn().map(([, n]) => n)).toEqual([1, 2, 3, 4, 5, 6, 7, 8, 9]);
    const glyph = within(row("ask")).getByTestId("rail-row-glyph");
    expect(glyph.className).toContain("invisible");
    expect(within(glyph).getByTestId("rail-row-icon")).toBeTruthy();
    // The tenth icon and the draft keep their icons and get no number.
    expect(within(row("i-2")).getByTestId("rail-row-glyph").className).not.toContain("invisible");
    expect(within(document.querySelector<HTMLElement>('[data-row-key="d:d-1"]') as HTMLElement).queryByTestId("jump-hint")).toBeNull();
  });

  it("a pinned icon's pin is hidden with its icon", () => {
    setThreads(thread({ id: "pin", name: "Pinned", pinned: true }));
    show();
    hold(true);
    const glyph = within(row("pin")).getByTestId("rail-row-glyph");
    expect(glyph.className).toContain("invisible");
    expect(within(glyph).getByTestId("rail-pinned")).toBeTruthy();
  });

  it("Needs you and Active collapsed in the expanded list are still on the rail, and numbered as cmd+1..9 jump there", () => {
    useShellSidebarStore.setState({ needsCollapsed: true, activeCollapsed: true });
    show();
    hold(true);
    expect(drawn()[0]).toEqual(["ask", 1]);
    expect(drawn()).toHaveLength(9);
    expect(drawn()).toEqual(jumps());
  });

  it("Working's thread, in its card, is neither numbered nor jumped to", () => {
    setThreads(WORLD[0] as ThreadView, WORLD[11] as ThreadView);
    show();
    hold(true);
    expect(drawn()).toEqual([["i-1", 1]]);
    expect(jumps()).toEqual([["i-1", 1]]);
  });
});
