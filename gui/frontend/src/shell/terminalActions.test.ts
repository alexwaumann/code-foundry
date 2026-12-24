import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ThreadLayoutView } from "@/api/layout";
import { layoutOf, pane, row, seedLayout, space, tab } from "@/test/shellLayout";

/** Every command the actions ran: its name, args and the context's thread and terminal. */
const runs: { name: string; args: Record<string, string>; thread: string; terminal: string }[] = [];
const results = new Map<string, string>();
const applied: unknown[] = [];
/** What happens while a command runs (the user acting before its answer), by command name. */
const during = new Map<string, () => void>();

vi.mock("@/stores/commands", () => ({
  runCommandForResult: (name: string, args: Record<string, string>, opts: { ctx?: { activeThreadId?: string; activeTerminalId?: string } } = {}) => {
    runs.push({ name, args, thread: opts.ctx?.activeThreadId ?? "", terminal: opts.ctx?.activeTerminalId ?? "" });
    during.get(name)?.();
    return Promise.resolve({ message: "", resultJson: results.get(name) ?? "" });
  },
}));
vi.mock("@/api/layout", async (orig) => ({
  ...(await orig<typeof import("@/api/layout")>()),
  applyLayoutOp: (op: unknown) => {
    applied.push(op);
    return Promise.resolve({ rev: 0 });
  },
}));

const actions = await import("./terminalActions");
const { registerQuickHost, resetQuickHosts } = await import("./quickTerminal");
const { applyLayoutEvent, resetLayout, useLayoutStore } = await import("@/stores/layout");
const { resetShellView, useShellViewStore } = await import("@/stores/shellView");
const { useThreadsStore } = await import("@/stores/threads");
const { useUiStore } = await import("@/stores/ui");
const { useTerminalsStore } = await import("@/stores/terminals");

const quick = (open: boolean, ran = ""): ThreadLayoutView => ({ threadId: "s-1", spaceId: "sp-a", quick: { open, height: 0, ran }, remembered: [], rememberedPaneId: "", info: null });

/** Thread s-1's tab in p-1, its diff and a terminal tab in p-2, the Pull Requests page in p-2 too. */
async function seed(focusPane: string, active2 = "t-term", open = false): Promise<void> {
  await seedLayout(layoutAt(focusPane, active2, open));
}

/** seed's layout, to apply as a snapshot from inside a command (`during`). */
function layoutAt(focusPane: string, active2 = "t-term", open = false, termParams: Record<string, string> = { terminal: "term-1" }) {
  const l = layoutOf([
    space(
      row("s-r", [
        pane("p-1", [tab("t-th", "thread", "s-1")]),
        pane("p-2", [tab("t-diff", "diff", "s-1"), tab("t-term", "terminal", "s-1", { params: termParams, name: "logs" }), tab("t-prs", "prs")], active2),
      ]),
      focusPane,
    ),
  ]);
  return { ...l, threads: [quick(open)] };
}

/** The layout changes as a snapshot, the way the event source delivers one. */
function snapshot(l: ReturnType<typeof layoutAt>, rev: number): void {
  applyLayoutEvent({ kind: "snapshot", rev, layout: { ...l, rev }, clientId: "" });
}

const names = () => runs.map((r) => [r.name, r.args]);

beforeEach(() => {
  runs.length = 0;
  applied.length = 0;
  results.clear();
  during.clear();
  resetLayout();
  useThreadsStore.setState({ byId: { "s-1": { id: "s-1", name: "One", worktreePath: "/w", projectId: "" } }, order: ["s-1"] } as never);
});

afterEach(() => {
  resetQuickHosts();
  actions.endTabRename();
  document.body.innerHTML = "";
});

describe("a quick terminal going away under the keyboard (handBackFromQuick)", () => {
  /** The quick terminal's drawing, the keyboard in it (`keyboard`) or not. */
  const drawn = (keyboard: boolean) => {
    const box = document.createElement("div");
    box.setAttribute("data-quick-terminal", "s-1");
    const field = document.createElement("textarea");
    box.append(field);
    document.body.append(box);
    if (keyboard) field.focus();
  };
  const cases: [string, boolean, boolean, string][] = [
    ["closed (its shell exited) with the keyboard in it: the thread's prompt takes it", true, false, "p-1"],
    ["closed without the keyboard: nothing moves", false, false, ""],
    ["still open (its tab left, smart swap): nothing moves", true, true, ""],
  ];
  it.each(cases)("%s", async (_name, keyboard, open, pane) => {
    await seed("p-1", "t-term", open);
    resetShellView();
    drawn(keyboard);
    actions.handBackFromQuick("s-1");
    await Promise.resolve();
    expect(useShellViewStore.getState().focusRequest.paneId).toBe(pane);
  });
});

describe("cmd+j", () => {
  it("closed, on the thread's tab: terminal.quick opens it with the focus, and the keyboard goes in once it mounts", async () => {
    await seed("p-1");
    await actions.quickKey();
    expect(names()).toEqual([["terminal.quick", { thread: "s-1", open: "true", focus: "true" }]]);
    const focus = vi.fn();
    registerQuickHost("s-1", focus);
    expect(focus).toHaveBeenCalledTimes(1);
  });

  it("open, the keyboard elsewhere: only the keyboard moves", async () => {
    await seed("p-1", "t-term", true);
    const focus = vi.fn();
    registerQuickHost("s-1", focus);
    await actions.quickKey();
    expect(runs).toEqual([]);
    expect(focus).toHaveBeenCalledTimes(1);
  });

  it("open, with the keyboard in it: terminal.quick closes it", async () => {
    await seed("p-1", "t-term", true);
    document.body.innerHTML = '<section data-quick-terminal="s-1"><textarea id="x"></textarea></section>';
    document.getElementById("x")?.focus();
    await actions.quickKey();
    expect(names()).toEqual([["terminal.quick", { thread: "s-1", open: "false" }]]);
  });

  it("closing it hands the keyboard to the thread's prompt, unless the user went to another pane meanwhile", async () => {
    const cases: [string, string, string][] = [
      ["the thread's pane still focused: its prompt", "p-1", "p-1"],
      ["another pane focused before the answer: nothing moves", "p-2", ""],
    ];
    for (const [, focusAfter, want] of cases) {
      await seed("p-1", "t-term", true);
      resetShellView();
      document.body.innerHTML = '<section data-quick-terminal="s-1"><textarea id="x"></textarea></section>';
      document.getElementById("x")?.focus();
      during.set("terminal.quick", () => {
        snapshot(layoutAt(focusAfter, "t-term", false), 2);
      });
      await actions.quickKey();
      expect(useShellViewStore.getState().focusRequest.paneId).toBe(want);
    }
  });

  it("on a linked surface: goes to its thread and opens it", async () => {
    await seed("p-2", "t-diff");
    await actions.quickKey();
    expect(names()).toEqual([["terminal.quick", { thread: "s-1", open: "true", focus: "true" }]]);
  });

  it("on a tab of no thread: nothing", async () => {
    await seed("p-2", "t-prs");
    await actions.quickKey();
    expect(runs).toEqual([]);
  });
});

describe("the other terminal keys", () => {
  it("cmd+t: terminal.new with the focused tab's thread as the context", async () => {
    await seed("p-2", "t-diff");
    await actions.newTerminalTab();
    expect(runs).toEqual([{ name: "terminal.new", args: {}, thread: "s-1", terminal: "" }]);
  });

  it("cmd+t with no thread and no checkout: a free shell", async () => {
    await seed("p-2", "t-prs");
    useUiStore.setState({ selection: { kind: "none" } });
    await actions.newTerminalTab();
    expect(names()).toEqual([["terminal.new", { "no-thread": "true" }]]);
  });

  it("cmd+t with no thread focused: a free shell, whatever the sidebar has selected", async () => {
    await seed("p-2", "t-prs");
    useUiStore.setState({ selection: { kind: "thread", id: "s-1" } });
    await actions.newTerminalTab();
    useUiStore.setState({ selection: { kind: "none" } });
    expect(names()).toEqual([["terminal.new", { "no-thread": "true" }]]);
  });

  it("cmd+t from a checkout's shell of no thread (a Projects page's): another in that checkout; the + menu's Terminal there is a free one", async () => {
    await seedLayout(layoutOf([space(pane("p-1", [tab("t-x", "terminal", "", { params: { terminal: "term-x" } })]), "p-1")]));
    useTerminalsStore.setState({ byId: { "term-x": { id: "term-x", labels: { kind: "shell", project: "repo-cf", worktree: "/w/feat" } } } as never, order: ["term-x"] });
    await actions.newTerminalTab();
    await actions.newTerminalTab({ thread: "", pane: "p-1" });
    useTerminalsStore.setState({ byId: {}, order: [] });
    expect(names()).toEqual([["terminal.new", {}], ["terminal.new", { "no-thread": "true", pane: "p-1" }]]);
    expect(runs[0]).toMatchObject({ thread: "" });
  });

  it("the palette's New Terminal in Home Folder (and the + menu's, in its pane): terminal.new --no-thread", async () => {
    await seed("p-1");
    await actions.newFreeTerminalTab();
    await actions.newTerminalTab({ thread: "", pane: "p-2" });
    expect(names()).toEqual([["terminal.new", { "no-thread": "true" }], ["terminal.new", { "no-thread": "true", pane: "p-2" }]]);
  });

  it("cmd+shift+j: terminal.cycle from the focused tab", async () => {
    await seed("p-1");
    await actions.cycleTerminals();
    expect(names()).toEqual([["terminal.cycle", { tab: "t-th", focus: "true" }]]);
  });

  it("a code block's Run: the thread's quick terminal types it (terminal.quick --run), then opens with the keyboard in it", async () => {
    await seed("p-2", "t-prs");
    results.set("terminal.quick", JSON.stringify({ revision: 0, threadId: "s-1", open: true, terminalId: "term-q" }));
    await actions.runInQuickTerminal("s-1", "make test");
    expect(runs).toEqual([
      { name: "terminal.quick", args: { thread: "s-1", run: "make test" }, thread: "s-1", terminal: "" },
      { name: "terminal.quick", args: { thread: "s-1", open: "true", focus: "true" }, thread: "", terminal: "" },
    ]);
    const focus = vi.fn();
    registerQuickHost("s-1", focus);
    expect(focus).toHaveBeenCalledTimes(1);
  });

  it("a code block's Run while the quick terminal is busy: the daemon's new linked terminal ran it, its tab takes the keyboard, the quick terminal stays as it was", async () => {
    await seed("p-1");
    resetShellView();
    useTerminalsStore.setState({ byId: { "term-q": { id: "term-q", state: "running", labels: { kind: "shell", thread: "s-1", slot: "quick" } } } as never, order: ["term-q"], loaded: true });
    results.set("terminal.quick", JSON.stringify({ revision: 0, threadId: "s-1", open: false, terminalId: "term-1" }));
    await actions.runInQuickTerminal("s-1", "make test");
    expect(names()).toEqual([["terminal.quick", { thread: "s-1", run: "make test" }]]);
    expect(useShellViewStore.getState().focusRequest.paneId).toBe("p-2");
    const focus = vi.fn();
    registerQuickHost("s-1", focus);
    expect(focus).not.toHaveBeenCalled();
  });

  it("a code block's Run the daemon refused: nothing opens", async () => {
    await seed("p-1");
    results.set("terminal.quick", "");
    await actions.runInQuickTerminal("s-1", "make test");
    expect(names()).toEqual([["terminal.quick", { thread: "s-1", run: "make test" }]]);
  });
});

describe("cmd+r and cmd+shift+r", () => {
  it("on a terminal tab: its name field, then the automatic name through tab.rename --auto", async () => {
    await seed("p-2", "t-term");
    actions.renameFocusedTab();
    expect(actions.useTabRenameStore.getState().tabId).toBe("t-term");
    expect(runs).toEqual([]);
    actions.autoNameFocusedTab();
    expect(names()).toEqual([["tab.rename", { tab: "t-term", auto: "true" }]]);
  });

  it("on a thread's tab: today's rename, and the name generated again", async () => {
    await seed("p-1");
    useUiStore.setState({ sidebarExpanded: true, renamingThreadId: null } as never);
    actions.renameFocusedTab();
    expect(useUiStore.getState().renamingThreadId).toBe("s-1");
    expect(actions.useTabRenameStore.getState().tabId).toBe("");
    actions.autoNameFocusedTab();
    expect(names()).toEqual([["thread.rename", { thread: "s-1", auto: "true" }]]);
  });

  it("on another tab: nothing", async () => {
    await seed("p-2", "t-prs");
    actions.renameFocusedTab();
    actions.autoNameFocusedTab();
    expect(runs).toEqual([]);
    expect(actions.useTabRenameStore.getState().tabId).toBe("");
  });
});

describe("Reset and Run again", () => {
  it("Reset runs terminal.new --replace on that terminal", async () => {
    await actions.resetTerminal("term-1");
    expect(runs).toEqual([{ name: "terminal.new", args: { replace: "term-1" }, thread: "", terminal: "term-1" }]);
  });

  it("Reset of a tab's shell: the keyboard goes into the tab once it shows the new shell", async () => {
    await seed("p-1");
    resetShellView();
    results.set("terminal.new", JSON.stringify({ id: "term-2" }));
    during.set("terminal.new", () => {
      snapshot(layoutAt("p-1", "t-term", false, { terminal: "term-2" }), 2);
    });
    await actions.resetTerminal("term-1");
    expect(useShellViewStore.getState().focusRequest.paneId).toBe("p-2");
  });

  it("Reset of a quick terminal: the keyboard goes into the thread's quick terminal", async () => {
    await seed("p-1", "t-term", true);
    useTerminalsStore.setState({ byId: { "term-q": { labels: { kind: "shell", thread: "s-1", slot: "quick" } } } as never, order: ["term-q"] });
    const focus = vi.fn();
    registerQuickHost("s-1", focus);
    results.set("terminal.new", JSON.stringify({ id: "term-q2" }));
    await actions.resetTerminal("term-q");
    expect(focus).toHaveBeenCalledTimes(1);
  });

  it("Run again types the restored command, then the tab forgets it and the keyboard goes into it", async () => {
    await seedLayout(layoutAt("p-1", "t-term", false, { terminal: "term-1", ran: "make dev" }));
    resetShellView();
    await actions.runAgain({ id: "t-term", params: { terminal: "term-1", ran: "make dev" } }, "make dev");
    expect(useShellViewStore.getState().focusRequest.paneId).toBe("p-2");
    expect(runs).toEqual([{ name: "terminal.send", args: { terminal: "term-1", run: "make dev" }, thread: "", terminal: "term-1" }]);
    expect(applied).toHaveLength(1);
    expect(JSON.stringify(applied[0])).toContain('"tab":"t-term"');
    expect(JSON.stringify(applied[0])).not.toContain("make dev");
  });

  it("Run again writes the tab's params as they are once it ran, and keeps the line when a Reset replaced the shell", async () => {
    const restored = { terminal: "term-1", ran: "make dev" };
    // A rename of the line's tab meanwhile (another param): kept, the line dropped.
    await seedLayout(layoutAt("p-2", "t-term", false, restored));
    during.set("terminal.send", () => {
      snapshot(layoutAt("p-2", "t-term", false, { ...restored, cwd: "/w/sub" }), 2);
    });
    await actions.runAgain({ id: "t-term", params: restored }, "make dev");
    expect(applied).toEqual([{ op: "set_tab_params", tab: "t-term", params: { terminal: "term-1", cwd: "/w/sub" } }]);

    // A Reset meanwhile: the tab shows a new shell, which never ran it; nothing is written.
    applied.length = 0;
    await seedLayout({ ...layoutAt("p-2", "t-term", false, restored), rev: 3 });
    during.set("terminal.send", () => {
      snapshot(layoutAt("p-2", "t-term", false, { terminal: "term-2", ran: "make dev" }), 4);
    });
    await actions.runAgain({ id: "t-term", params: restored }, "make dev");
    expect(applied).toEqual([]);
    expect(useLayoutStore.getState().tabs["t-term"]?.params).toEqual({ terminal: "term-2", ran: "make dev" });
  });
});

describe("a quick terminal restored after a snooze", () => {
  /** s-1's quick shell `id`, running. */
  const quickShell = (id: string) => {
    useTerminalsStore.setState({
      byId: { [id]: { id, argv: ["/bin/zsh", "-l"], cwd: "/w", cols: 80, rows: 24, title: "", state: "running", exitCode: 0, startedAtMs: 1, exitedAtMs: null, altScreen: false, labels: { kind: "shell", thread: "s-1", slot: "quick" }, liveCwd: "/w", foreground: "", lastCommand: "" } },
      order: [id],
      loaded: true,
    });
  };
  const restored = () => ({ ...layoutAt("p-1", "t-term", true), threads: [quick(true, "make dev")] });

  it("Run again types the command in its shell, then the thread's quick terminal forgets it and the keyboard goes into it", async () => {
    await seedLayout(restored());
    quickShell("term-q");
    const focus = vi.fn();
    registerQuickHost("s-1", focus);
    await actions.runQuickAgain("s-1", "term-q", "make dev");
    expect(focus).toHaveBeenCalledTimes(1);
    expect(runs).toEqual([{ name: "terminal.send", args: { terminal: "term-q", run: "make dev" }, thread: "", terminal: "term-q" }]);
    expect(applied).toEqual([{ op: "set_quick", thread: "s-1", open: true, forget_ran: true }]);
  });

  it("a Reset while it waited put a new shell there, which never ran it: the line stays", async () => {
    await seedLayout(restored());
    quickShell("term-q");
    during.set("terminal.send", () => {
      quickShell("term-q2");
    });
    await actions.runQuickAgain("s-1", "term-q", "make dev");
    expect(applied).toEqual([]);
  });

  it("× drops the line, the open state as the layout has it; with no line, nothing is sent", async () => {
    await seedLayout({ ...layoutAt("p-1", "t-term", true), threads: [quick(false, "make dev")] });
    await actions.forgetQuickRan("s-1");
    expect(applied).toEqual([{ op: "set_quick", thread: "s-1", open: false, forget_ran: true }]);
    applied.length = 0;
    await seedLayout({ ...layoutAt("p-1", "t-term", true), rev: 9 });
    await actions.forgetQuickRan("s-1");
    expect(applied).toEqual([]);
  });
});
