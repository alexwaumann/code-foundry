import type { Notice, NoticeButton } from "@/lib/notify";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ThreadView } from "@/api/threads";
import type { TerminalView } from "@/api/terminal";

const notify = vi.hoisted(() => vi.fn<(n: Notice) => void>());
vi.mock("@/lib/notify", () => ({ notify, notifyProgress: vi.fn(), dismissNotice: vi.fn() }));
// A thread's stream, which stays open and says nothing.
vi.mock("@/api/thread", async (orig) => ({
  ...(await orig<typeof import("@/api/thread")>()),
  watchThread: async function* (_id: string, signal: AbortSignal) {
    await new Promise((done) => {
      signal.addEventListener("abort", done);
    });
    yield* [];
  },
}));

const takeHeld = vi.hoisted(() => vi.fn<(threadId: string) => Promise<{ text: string; attachments: { path: string; name: string }[] }[]>>());
vi.mock("@/api/composer", () => ({ takeHeld }));

const { applyIntent, clearPendingFocus, PENDING_FOCUS_MS } = await import("./intents");
const { mountComposer, resetHeld } = await import("./composerStaged");
const { useThreadsStore } = await import("./threads");
const { useTerminalsStore } = await import("./terminals");
const { HOME, useUiStore } = await import("./ui");
const { getDraft, updateDraft } = await import("./compose");
const { threadDraftKey } = await import("./threadActions");
const { useItemRevealStore } = await import("./itemReveal");
const { resetLayout } = await import("./layout");
const { resetShellView, useShellViewStore } = await import("./shellView");
const { registerQuickHost, resetQuickHosts } = await import("@/shell/quickTerminal");
const { layoutOf, pane, row, seedLayout, space, tab } = await import("@/test/shellLayout");

function term(id: string, labels: Record<string, string>): TerminalView {
  return { id, argv: ["/bin/zsh"], cwd: "/src/app", cols: 80, rows: 24, title: "", state: "running", exitCode: 0, startedAtMs: null, exitedAtMs: null, altScreen: false, liveCwd: "", foreground: "", lastCommand: "", labels };
}
const thread = (id: string) => ({ id, projectId: "r1", worktreePath: "/src/app", workspaceId: "", state: "connected" }) as ThreadView;
const shell = { kind: "shell", thread: "s1", project: "r1", worktree: "/src/app" };

function setTerminals(list: TerminalView[]): void {
  useTerminalsStore.setState({ byId: Object.fromEntries(list.map((t) => [t.id, t])), order: list.map((t) => t.id), loaded: true });
}
const focusTerminal = (terminalId: string) => {
  applyIntent({ kind: "focusTerminal", terminalId });
};

beforeEach(() => {
  vi.clearAllMocks();
  useThreadsStore.setState({ byId: { s1: thread("s1") }, order: ["s1"] });
  setTerminals([term("sh", shell), term("raw", {})]);
  useUiStore.setState({ selection: HOME, promptFocusSeq: 0 });
  clearPendingFocus();
});

describe("focusTerminal", () => {
  afterEach(() => {
    resetLayout();
    resetShellView();
    resetQuickHosts();
  });

  it("moves the keyboard into the terminal's tab once the layout shows it, not the tab still showing; nothing else moves", async () => {
    // sh's tab is open but hidden behind the thread's in p-2; p-1 has the focus.
    const grid = (active: string, focus: string, rev: number) =>
      layoutOf([space(row("r", [pane("p-1", [tab("t-th", "thread", "s1")]), pane("p-2", [tab("t-x", "diff", "s1"), tab("t-sh", "terminal", "s1", { params: { terminal: "sh" } })], active)]), focus)], rev);
    await seedLayout(grid("t-x", "p-1", 1));
    focusTerminal("sh");
    focusTerminal("unknown");
    await new Promise((r) => setTimeout(r, 0));
    expect(useShellViewStore.getState().focusRequest.seq).toBe(0);
    // terminal.open's commit: the tab active, its pane focused.
    await seedLayout(grid("t-sh", "p-2", 2));
    await vi.waitFor(() => {
      expect(useShellViewStore.getState().focusRequest).toEqual({ paneId: "p-2", seq: 1 });
    });
    expect(useUiStore.getState().selection).toEqual(HOME);
    expect(useUiStore.getState().promptFocusSeq).toBe(0);
    expect(notify).not.toHaveBeenCalled();
  });

  it("a quick terminal: its thread's quick terminal takes the keyboard (as it mounts)", () => {
    setTerminals([term("q", { ...shell, slot: "quick" })]);
    const focus = vi.fn();
    focusTerminal("q");
    expect(focus).not.toHaveBeenCalled();
    registerQuickHost("s1", focus);
    expect(focus).toHaveBeenCalledOnce();
  });
});

describe("the focusThread intent (child threads)", () => {
  const now = Date.now();
  const made = (id: string, over: Partial<ThreadView>): ThreadView => ({ ...thread(id), createdBy: "", createdAtMs: now, ...over });
  const selected = () => useUiStore.getState().selection;
  afterEach(() => {
    vi.useRealTimers();
  });

  it.each<[string, Partial<ThreadView>, boolean]>([
    ["the user's new thread", {}, true],
    ["a new child (its creator exists)", { createdBy: "s1" }, false],
    ["a new child whose creator was removed", { createdBy: "gone" }, true],
    // No creation-time guess: a hidden child made long ago is skipped too; only an
    // explicit intent (thread.open --focus) selects it.
    ["a child created long ago", { createdBy: "s1", createdAtMs: now - 60_000 }, false],
    ["a child with no creation time", { createdBy: "s1", createdAtMs: null }, false],
  ])("%s: switches the view %s", (_name, over, switches) => {
    useThreadsStore.setState({ byId: { s1: thread("s1"), n: made("n", over) }, order: ["s1", "n"] });
    applyIntent({ kind: "focusThread", threadId: "n" });
    expect(selected()).toEqual(switches ? { kind: "thread", id: "n" } : HOME);
    expect(useUiStore.getState().promptFocusSeq).toBe(switches ? 1 : 0);
  });

  it("an explicit one (thread.open --focus) selects a hidden child created long ago, and leaves the keyboard to the layout's commit", () => {
    useThreadsStore.setState({ byId: { s1: thread("s1"), n: made("n", { createdBy: "s1", createdAtMs: now - 60_000 }) }, order: ["s1", "n"] });
    applyIntent({ kind: "focusThread", threadId: "n", explicit: true });
    expect(selected()).toEqual({ kind: "thread", id: "n" });
    // Its commit names the thread's tab for the keyboard (shell/keyboardFollows.ts): one move, not two.
    expect(useUiStore.getState().promptFocusSeq).toBe(0);
  });

  it("an explicit one (--focus: the user asked) selects even a new hidden child, when it arrives too", () => {
    useThreadsStore.setState({ byId: { s1: thread("s1"), n: made("n", { createdBy: "s1" }) }, order: ["s1", "n"] });
    applyIntent({ kind: "focusThread", threadId: "n", explicit: true });
    expect(selected()).toEqual({ kind: "thread", id: "n" });

    applyIntent({ kind: "focusThread", threadId: "late", explicit: true });
    expect(selected()).toEqual({ kind: "thread", id: "n" });
    useThreadsStore.setState((s) => ({ byId: { ...s.byId, late: made("late", { createdBy: "s1" }) }, order: [...s.order, "late"] }));
    expect(selected()).toEqual({ kind: "thread", id: "late" });
  });

  it.each<[string, Partial<ThreadView>, boolean]>([
    ["a shown thread", {}, true],
    ["a hidden child", { createdBy: "s1" }, false],
  ])("one not in the list yet is decided when it arrives: %s", (_name, over, switches) => {
    applyIntent({ kind: "focusThread", threadId: "late" });
    expect(selected()).toEqual(HOME);
    useThreadsStore.setState({ byId: { s1: thread("s1"), late: made("late", over) }, order: ["s1", "late"] });
    expect(selected()).toEqual(switches ? { kind: "thread", id: "late" } : HOME);
  });

  it("a pending one is dropped by a selection, another intent, or PENDING_FOCUS_MS", () => {
    vi.useFakeTimers();
    applyIntent({ kind: "focusThread", threadId: "late" });
    useUiStore.getState().select({ kind: "view", name: "projects" });
    useThreadsStore.setState({ byId: { s1: thread("s1"), late: made("late", {}) }, order: ["s1", "late"] });
    expect(selected()).toEqual({ kind: "view", name: "projects" });

    applyIntent({ kind: "focusThread", threadId: "later" });
    applyIntent({ kind: "showView", name: "help" });
    useThreadsStore.setState((s) => ({ byId: { ...s.byId, later: made("later", {}) }, order: [...s.order, "later"] }));
    expect(selected()).not.toEqual({ kind: "thread", id: "later" });

    useUiStore.setState({ selection: HOME });
    applyIntent({ kind: "focusThread", threadId: "latest" });
    vi.advanceTimersByTime(PENDING_FOCUS_MS + 1);
    useThreadsStore.setState((s) => ({ byId: { ...s.byId, latest: made("latest", {}) }, order: [...s.order, "latest"] }));
    expect(selected()).toEqual(HOME);
  });
});

describe("the showThreadItem intent (thread.open --item)", () => {
  it("leaves the selection and keeps the item for the thread's pane to show", () => {
    useUiStore.setState({ selection: HOME });
    applyIntent({ kind: "showThreadItem", threadId: "s1", itemId: "i1" });
    expect(useItemRevealStore.getState().byThread).toEqual({ s1: "i1" });
    expect(useUiStore.getState().selection).toEqual(HOME);
    useItemRevealStore.setState({ byThread: {} });
  });
});

describe("the stageComposer intent (composer.stage)", () => {
  afterEach(() => {
    resetHeld();
    takeHeld.mockReset();
  });

  it("a composer of the thread that this window has takes what the daemon holds", async () => {
    takeHeld.mockResolvedValue([{ text: "Add my first project", attachments: [] }]);
    updateDraft(threadDraftKey("s1"), { text: "" });
    const unmount = mountComposer("s1");
    applyIntent({ kind: "stageComposer", threadId: "s1" });
    await vi.waitFor(() => {
      expect(getDraft(threadDraftKey("s1")).text).toBe("Add my first project");
    });
    expect(takeHeld).toHaveBeenCalledWith("s1");
    unmount();
  });

  it("a window with no composer of the thread takes nothing until one mounts", () => {
    applyIntent({ kind: "stageComposer", threadId: "s1" });
    expect(takeHeld).not.toHaveBeenCalled();
  });
});

describe("notify", () => {
  it("a link it carries is a button that opens its target", async () => {
    const { useViewsStore } = await import("./views");
    useViewsStore.setState({ settingsOpen: false, settingsPage: "general", usageOpen: true });
    applyIntent({ kind: "notify", level: "info", title: "Remembered: Use tabs", body: 'By thread "Fix login".', link: "settings:memory", linkLabel: "Show in Settings" });
    const opts = notify.mock.calls[0]?.[0] as Notice & { action: NoticeButton };
    expect(opts).toMatchObject({ level: "info", title: "Remembered: Use tabs" });
    expect(opts.description).toBe('By thread "Fix login".');
    expect(opts.action.label).toBe("Show in Settings");
    opts.action.onClick();
    expect(useViewsStore.getState()).toMatchObject({ settingsOpen: true, settingsPage: "memory", usageOpen: false });
  });

  it("a second link is a button before the first; a page showing the change skips the toast", async () => {
    const { useViewsStore } = await import("./views");
    useViewsStore.setState({ themesOpen: false });
    const intent = {
      kind: "notify" as const,
      level: "info" as const,
      title: "Ocean Dusk applied to dark",
      body: "",
      link: "thread:s-0123456789ab",
      linkLabel: "Show thread",
      secondaryLink: "theme-edit:ocean-dusk",
      secondaryLinkLabel: "Edit",
      unlessShowing: "themes",
    };
    applyIntent(intent);
    const opts = notify.mock.calls[0]?.[0];
    expect(opts?.title).toBe("Ocean Dusk applied to dark");
    expect(opts?.action?.label).toBe("Show thread");
    expect(opts?.cancel?.label).toBe("Edit");
    notify.mockClear();
    useViewsStore.setState({ themesOpen: true });
    applyIntent(intent);
    expect(notify).not.toHaveBeenCalled();
    useViewsStore.setState({ themesOpen: false });
  });

  it("a page's button is shown with its toast's id, which notification.toast.close takes down", async () => {
    const { dismissNotice } = await import("@/lib/notify");
    applyIntent({ kind: "notify", level: "info", title: "Review request withdrawn", body: "ana on #142", link: "answer:toast-9", linkLabel: "Undo" });
    const opts = notify.mock.calls[0]?.[0] as Notice & { action: NoticeButton };
    expect(opts).toMatchObject({ id: "toast-9", action: { label: "Undo" } });
    expect(opts.onClose).toBeTypeOf("function");
    applyIntent({ kind: "showView", name: "notification.toast.close", params: { toast: "toast-9" } });
    expect(dismissNotice).toHaveBeenCalledWith("toast-9");
  });

  it.each(["success", "info", "warning", "error"] as const)("a %s notification is a toast of that level", (level) => {
    applyIntent({ kind: "notify", level, title: "Remembered: Use tabs", body: 'By thread "Fix login".' });
    expect(notify).toHaveBeenCalledWith({ level, title: "Remembered: Use tabs", description: 'By thread "Fix login".' });
  });

  it.each([
    ["no link", undefined, undefined],
    ["a link this window does not know", "nowhere:at-all", { description: "b" }],
  ])("%s: no button", (_name, link, want) => {
    applyIntent({ kind: "notify", level: "info", title: "t", body: link ? "b" : "", ...(link ? { link, linkLabel: "Go" } : {}) });
    expect(notify).toHaveBeenCalledWith({ level: "info", title: "t", ...want });
  });
});

describe("showView from the daemon", () => {
  it("needs.popup from this window's press stays shut once the user closed a popup since (Escape right after the key)", async () => {
    const { useNeedsStore, dismissNeedsPopup, popupDismissals } = await import("./needs");
    useNeedsStore.setState({ popup: null });
    const at = String(popupDismissals());
    applyIntent({ kind: "showView", name: "needs.popup", params: { thread: "s1", seq: "1", dismissed: at } });
    expect(useNeedsStore.getState().popup).toBe("s1");
    // The next press goes out with the count as it is; the user closes the popup before its answer.
    const pressed = String(popupDismissals());
    dismissNeedsPopup();
    applyIntent({ kind: "showView", name: "needs.popup", params: { thread: "s2", seq: "2", dismissed: pressed } });
    expect(useNeedsStore.getState().popup).toBeNull();
    // Another window's or the CLI's press carries no count: it opens.
    applyIntent({ kind: "showView", name: "needs.popup", params: { thread: "s2", seq: "3" } });
    expect(useNeedsStore.getState().popup).toBe("s2");
  });

  it("settings opens the sheet, needs.popup opens and closes the popup the daemon chose, help opens the overlay", async () => {
    const { startViewSync, useViewsStore } = await import("./views");
    const { useNeedsStore } = await import("./needs");
    useViewsStore.setState({ settingsOpen: false, usageOpen: false, themesOpen: false, helpOpen: false });
    useNeedsStore.setState({ popup: null });
    const stop = startViewSync();
    try {
      applyIntent({ kind: "showView", name: "settings" });
      expect(useViewsStore.getState().settingsOpen).toBe(true);
      applyIntent({ kind: "showView", name: "needs.popup", params: { thread: "s2", seq: "1" } });
      expect(useNeedsStore.getState().popup).toBe("s2");
      // No thread: the popup closes (Ember's chat opened in its place).
      applyIntent({ kind: "showView", name: "needs.popup", params: { seq: "2" } });
      expect(useNeedsStore.getState().popup).toBeNull();
      applyIntent({ kind: "showView", name: "help" });
      expect(useViewsStore.getState().helpOpen).toBe(true);
    } finally {
      stop();
    }
  });
});
