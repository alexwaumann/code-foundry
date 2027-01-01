import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { CommandView } from "@/api/command";
import type { ThreadView } from "@/api/threads";
import { layoutOf, pane, row, seedLayout, space, tab } from "@/test/shellLayout";
import { withNeeds } from "@/test/needs";

// The verbs the top bar runs: layout verbs through runCommandForResult, space.remove through
// invokeConfirmed (the dialog was the question). The commands' answers carry a rev and the space.
const runs: { name: string; args: Record<string, string> }[] = [];
const asked: string[] = [];
const runCommandForResult = vi.hoisted(() => vi.fn());
const invokeConfirmed = vi.hoisted(() => vi.fn());
vi.mock("@/stores/commands", async (orig) => ({ ...(await orig<typeof import("@/stores/commands")>()), runCommandForResult, invokeConfirmed }));
const startCommandNamed = vi.hoisted(() => vi.fn(() => true));
const notify = vi.hoisted(() => vi.fn());
vi.mock("@/lib/notify", async (orig) => ({ ...(await orig<typeof import("@/lib/notify")>()), notify }));
// This window's events stream, which a caller's ask names.
vi.mock("@/api/events", async (orig) => ({ ...(await orig<typeof import("@/api/events")>()), currentClientId: () => "w1" }));
// The real view actions' chords, unless a test takes cmd+b away.
const unboundViewActions = vi.hoisted(() => ({ on: false }));
vi.mock("@/keys/bindings", async (orig) => {
  const real = await orig<typeof import("@/keys/bindings")>();
  return { ...real, startCommandNamed, viewActionChord: (of: string | (() => void)) => (unboundViewActions.on ? "" : real.viewActionChord(of)) };
});

const { TopBar } = await import("./TopBar");
const { tooltipText } = await import("@/test/tooltip");
const { AppDialogOutlet } = await import("@/components/dialog/AppDialogOutlet");
const { openRemoveSpaceDialog, presentAskedRemoveSpace } = await import("./openRemoveSpace");
const { removeSpaceSummary } = await import("@/shell/spaces");
const { presentCommand } = await import("@/keys/bindings");
const { resetLayout } = await import("@/stores/layout");
const { useCommandsStore } = await import("@/stores/commands");
const { useThreadsStore } = await import("@/stores/threads");
const { resetFocusHistory, useFocusHistoryStore } = await import("@/stores/focusHistory");
const { useShellDragStore, resetShellDrag } = await import("@/shell/drag/state");
const { useSettingsStore } = await import("@/stores/settings");

/** The sidebar's Needs you scope (sidebar.needs_scope): every space, or the current one only. */
const scope = (v: "all" | "space") => {
  useSettingsStore.setState({ snapshot: { values: { "sidebar.needs_scope": v } } as never });
};

const command = (name: string, title: string): CommandView => ({ name, title, description: "", category: "View", args: [], keybindings: [], available: true });

const thread = (id: string, o: Partial<ThreadView> = {}) =>
  withNeeds({
    id,
    name: id,
    projectId: "",
    worktreePath: "",
    workspaceId: "",
    projectIds: [],
    checkoutPaths: [],
    branch: "",
    createdWorktree: false,
    pendingWorktreePath: "",
    pendingMove: null,
    pinned: false,
    archivedAtMs: null,
    snoozedUntilMs: null,
    createdBy: "",
    createdByName: "",
    parentId: "",
    linkedPullRequests: [],
    status: "idle",
    state: "connected",
    ...o,
  } as ThreadView);

/** Three spaces: Main (two panes), Release (one pane), Reviews (empty). s-2 and s-3 live in Release. */
const LAYOUT = {
  ...layoutOf([
    space(row("s-r", [pane("p-1", [tab("t-a", "thread", "s-1")]), pane("p-2", [tab("t-d", "diff", "s-1")])]), "p-1", { id: "sp-a", name: "Main" }),
    space(pane("p-9", [tab("t-x", "thread", "s-2")]), "p-9", { id: "sp-b", name: "Release 0.22" }),
    space(null, "", { id: "sp-c", name: "Reviews" }),
  ]),
  threads: [
    { threadId: "s-2", spaceId: "sp-b", quick: null, remembered: [], rememberedPaneId: "", info: null },
    { threadId: "s-3", spaceId: "sp-b", quick: null, remembered: [], rememberedPaneId: "", info: null },
    { threadId: "s-4", spaceId: "sp-b", quick: null, remembered: [], rememberedPaneId: "", info: null },
  ],
};

function setThreads(...ts: ThreadView[]): void {
  useThreadsStore.setState({ byId: Object.fromEntries(ts.map((t) => [t.id, t])), order: ts.map((t) => t.id), loaded: true });
}

const settle = () => act(() => new Promise((r) => setTimeout(r, 0)));

beforeEach(async () => {
  runs.length = 0;
  asked.length = 0;
  runCommandForResult.mockImplementation((name: string, args: Record<string, string>) => {
    runs.push({ name, args });
    return Promise.resolve({ message: "", resultJson: JSON.stringify({ rev: 1, changed: true, space: name === "space.new" ? "sp-new" : "" }) });
  });
  invokeConfirmed.mockImplementation(async (name: string, args: Record<string, string>, _ctx: unknown, _caller: unknown, opts: { ask?: (r: unknown) => Promise<boolean> } = {}) => {
    runs.push({ name, args });
    // The daemon asks first; the dialog's own question answers it.
    if (opts.ask && (await opts.ask({ title: name, message: "", confirmLabel: "Remove", command: name, args }))) asked.push(name);
    return { message: "", resultJson: "" };
  });
  Element.prototype.scrollIntoView = vi.fn();
  Element.prototype.hasPointerCapture = vi.fn(() => false);
  resetLayout();
  resetFocusHistory();
  resetShellDrag();
  useSettingsStore.setState({ snapshot: null });
  useCommandsStore.setState({ commands: [command("view.back", "Back"), command("view.forward", "Forward")] });
  // s-1 needs the user in Main, s-2 and s-3 in Release; s-4 too but another thread started it; s-5 is archived;
  // s-6 in Main finished its turn (Active's, not Needs you's).
  const ask = { status: "attention", statusReason: "permission: Bash ls" } as const;
  setThreads(
    thread("s-1", ask),
    thread("s-2", ask),
    thread("s-3", { status: "attention", statusReason: "question: Which?" }),
    thread("s-4", { ...ask, createdBy: "s-1" }),
    thread("s-5", { ...ask, archivedAtMs: 1 }),
    thread("s-6", { status: "attention", statusReason: "finished" }),
  );
  await seedLayout(LAYOUT);
});

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
  unboundViewActions.on = false;
  resetLayout();
});

const tabs = () => screen.getAllByTestId("space-tab");
const tabOf = (id: string) => tabs().find((t) => t.dataset.spaceId === id) ?? (() => {
  throw new Error(`no tab ${id}`);
})();

describe("the top bar", () => {
  it("shows the app name, the sidebar toggle, back and forward, the spaces in order and +", () => {
    render(<TopBar />);
    expect(screen.getByTestId("top-bar-app-name").textContent).toBe("Code Foundry");
    expect(screen.getByTestId("top-bar-sidebar-toggle")).toBeTruthy();
    expect(screen.getByTestId("top-bar-back")).toBeTruthy();
    expect(screen.getByTestId("top-bar-forward")).toBeTruthy();
    expect(tabs().map((t) => t.textContent)).toEqual(["Main", "Release 0.22", "Reviews"]);
    expect(tabOf("sp-a").getAttribute("aria-selected")).toBe("true");
    expect(screen.getByTestId("top-bar-new-space")).toBeTruthy();
  });

  it("names the sidebar toggle's key (cmd+b) after its name, and only the name with no key", () => {
    render(<TopBar />);
    expect(tooltipText(screen.getByTestId("top-bar-sidebar-toggle"))).toBe("Toggle sidebar ⌘B");
    cleanup();
    unboundViewActions.on = true;
    render(<TopBar />);
    expect(tooltipText(screen.getByTestId("top-bar-sidebar-toggle"))).toBe("Toggle sidebar");
    expect(screen.getByTestId("top-bar-sidebar-toggle").getAttribute("aria-label")).toBe("Toggle sidebar");
  });

  it("has no Needs you control with the sidebar collapsed to its rail; the tabs' counts follow the same rule", async () => {
    const { useUiStore } = await import("@/stores/ui");
    const before = useUiStore.getState().sidebarExpanded;
    try {
      useUiStore.setState({ sidebarExpanded: false });
      scope("space");
      render(<TopBar />);
      expect(screen.queryByTestId("needs-control")).toBeNull();
      expect(within(tabOf("sp-b")).getByTestId("space-tab-count").textContent).toBe("2");
      expect(within(tabOf("sp-a")).queryByTestId("space-tab-count")).toBeNull();
      act(() => {
        scope("all");
      });
      expect(screen.queryAllByTestId("space-tab-count")).toHaveLength(0);
    } finally {
      useUiStore.setState({ sidebarExpanded: before });
    }
  });

  // Main (current) has 1 thread that needs the user, Release 2, Reviews none.
  describe("a space tab's count", () => {
    it("is on no tab, current or other, with Needs you in every space (the sidebar lists them all)", () => {
      scope("all");
      render(<TopBar />);
      expect(within(tabOf("sp-a")).queryByTestId("space-tab-count")).toBeNull();
      expect(within(tabOf("sp-b")).queryByTestId("space-tab-count")).toBeNull();
    });

    it("is on no tab while the setting is unset: every space is the default scope", () => {
      render(<TopBar />);
      expect(screen.queryAllByTestId("space-tab-count")).toHaveLength(0);
    });

    it("is on every other tab with Needs you in this space only, counting what Needs you lists for that space", () => {
      scope("space");
      render(<TopBar />);
      expect(within(tabOf("sp-a")).queryByTestId("space-tab-count")).toBeNull();
      expect(within(tabOf("sp-b")).getByTestId("space-tab-count").textContent).toBe("2");
      expect(within(tabOf("sp-b")).getByTestId("space-tab-count").getAttribute("aria-label")).toBe("2 threads need you");
      expect(within(tabOf("sp-c")).queryByTestId("space-tab-count")).toBeNull();
    });

    it("moves with the current space: the space left shows its count, the one shown drops it", async () => {
      scope("space");
      render(<TopBar />);
      await act(async () => {
        await seedLayout({ ...LAYOUT, currentSpaceId: "sp-b", rev: 2 });
      });
      // Main counts s-1, not s-6 (a finished turn is Active's).
      expect(within(tabOf("sp-a")).getByTestId("space-tab-count").textContent).toBe("1");
      expect(within(tabOf("sp-a")).getByTestId("space-tab-count").getAttribute("aria-label")).toBe("1 thread needs you");
      expect(within(tabOf("sp-b")).queryByTestId("space-tab-count")).toBeNull();
    });
  });

  // The unread mark (lib/shellSections.ts isUnread): Main (current) has a finished turn too;
  // Release has blocked asks and a finished turn, Reviews only finished turns, Infra only a blocked
  // ask, Docs nothing.
  describe("a space tab's unread mark", () => {
    const FIVE = {
      ...layoutOf([
        space(pane("p-1", [tab("t-a", "thread", "u-main")]), "p-1", { id: "sp-a", name: "Main" }),
        space(null, "", { id: "sp-b", name: "Release" }),
        space(null, "", { id: "sp-c", name: "Reviews" }),
        space(null, "", { id: "sp-d", name: "Infra" }),
        space(null, "", { id: "sp-e", name: "Docs" }),
      ]),
      threads: [
        ["u-main", "sp-a"],
        ["ask-b", "sp-b"],
        ["done-b", "sp-b"],
        ["done-c", "sp-c"],
        ["woken-c", "sp-c"],
        ["ask-d", "sp-d"],
        ["archived-e", "sp-e"],
        ["snoozed-e", "sp-e"],
        ["gone-e", "sp-e"],
      ].map(([threadId = "", spaceId = ""]) => ({ threadId, spaceId, quick: null, remembered: [], rememberedPaneId: "", info: null })),
    };
    const done = { status: "attention", statusReason: "finished" } as const;
    beforeEach(async () => {
      setThreads(
        thread("u-main", done),
        thread("ask-b", { status: "attention", statusReason: "permission: Bash ls" }),
        thread("done-b", done),
        thread("done-c", done),
        thread("woken-c", { status: "attention", statusReason: "snooze ended" }),
        thread("ask-d", { status: "attention", statusReason: "question: Which?" }),
        thread("archived-e", { ...done, archivedAtMs: 1 }),
        thread("snoozed-e", { ...done, snoozedUntilMs: 9 }),
        thread("gone-e", { ...done, transcriptMissing: true }),
      );
      await seedLayout(FIVE);
    });

    const mark = (id: string) => {
      const el = tabOf(id);
      return {
        count: within(el).queryByTestId("space-tab-count")?.textContent ?? null,
        dot: within(el).queryByTestId("space-tab-unread") !== null,
        // The name's colour and weight are the tab's (the name inherits them).
        bright: el.classList.contains("text-cf-text") && el.classList.contains("font-medium") && el.dataset.unread === "true",
      };
    };

    it.each<["all" | "space", Record<string, { count: string | null; dot: boolean; bright: boolean }>]>([
      [
        "all",
        {
          "sp-a": { count: null, dot: false, bright: false },
          "sp-b": { count: null, dot: true, bright: true },
          "sp-c": { count: null, dot: true, bright: true },
          "sp-d": { count: null, dot: false, bright: false },
          "sp-e": { count: null, dot: false, bright: false },
        },
      ],
      [
        "space",
        {
          "sp-a": { count: null, dot: false, bright: false },
          "sp-b": { count: "1", dot: false, bright: true },
          "sp-c": { count: null, dot: true, bright: true },
          "sp-d": { count: "1", dot: false, bright: false },
          "sp-e": { count: null, dot: false, bright: false },
        },
      ],
    ])("with Needs you scope %s: the dot and a brighter name for unread threads, a count in its place", (v, want) => {
      scope(v);
      render(<TopBar />);
      for (const [id, w] of Object.entries(want)) expect({ id, ...mark(id) }).toEqual({ id, ...w });
    });

    it("names the dot and gives it no tooltip", () => {
      render(<TopBar />);
      const dot = within(tabOf("sp-c")).getByTestId("space-tab-unread");
      expect(dot.getAttribute("aria-label")).toBe("Finished threads you have not seen");
      expect(dot.className.split(" ")).toEqual(expect.arrayContaining(["size-1.5", "rounded-full", "bg-cf-success-text"]));
      expect(dot.closest("[data-slot=tooltip-trigger]")).toBeNull();
    });

    it("follows the status: opening the space drops its mark, the space left gets its own, a thread seen clears it", async () => {
      render(<TopBar />);
      await act(async () => {
        await seedLayout({ ...FIVE, currentSpaceId: "sp-c", rev: 2 });
      });
      expect(mark("sp-c")).toEqual({ count: null, dot: false, bright: false });
      expect(mark("sp-a")).toEqual({ count: null, dot: true, bright: true });
      // The daemon clears a finished turn once it is seen: Main has nothing unread left.
      act(() => {
        useThreadsStore.setState((s) => ({ byId: { ...s.byId, "u-main": thread("u-main", { statusReason: "at prompt" }) } }));
      });
      expect(mark("sp-a")).toEqual({ count: null, dot: false, bright: false });
    });
  });

  it("switches space on a click, and not to the one it shows", async () => {
    render(<TopBar />);
    fireEvent.click(tabOf("sp-b"));
    fireEvent.click(tabOf("sp-a"));
    await settle();
    expect(runs).toEqual([{ name: "space.focus", args: { space: "sp-b", focus: "true" } }]);
  });

  it("+ makes a space, shown at once, its name ready to type", async () => {
    render(<TopBar />);
    fireEvent.click(screen.getByTestId("top-bar-new-space"));
    await settle();
    expect(runs).toEqual([{ name: "space.new", args: { focus: "true" } }]);
  });

  it("renames on a double click: Enter renames with space.rename, Escape keeps the name", async () => {
    render(<TopBar />);
    fireEvent.doubleClick(tabOf("sp-b"));
    const field = screen.getByTestId<HTMLInputElement>("space-name-field");
    fireEvent.change(field, { target: { value: "Release 0.23" } });
    fireEvent.keyDown(field, { key: "Enter" });
    await settle();
    expect(runs).toEqual([{ name: "space.rename", args: { name: "Release 0.23", space: "sp-b" } }]);
    fireEvent.doubleClick(tabOf("sp-c"));
    const again = screen.getByTestId<HTMLInputElement>("space-name-field");
    fireEvent.change(again, { target: { value: "Nope" } });
    fireEvent.keyDown(again, { key: "Escape" });
    await settle();
    expect(runs).toHaveLength(1);
    expect(screen.queryByTestId("space-name-field")).toBeNull();
  });

  it("its menu renames and removes; the last space cannot be removed", async () => {
    render(<TopBar />);
    fireEvent.contextMenu(tabOf("sp-b"));
    const menu = await screen.findByTestId("space-tab-menu");
    expect([...menu.querySelectorAll('[role="menuitem"]')].map((e) => e.textContent)).toEqual(["Rename…", "Remove space…"]);
    fireEvent.click(within(menu).getByTestId("space-tab-rename"));
    await act(() => new Promise((r) => setTimeout(r, 10)));
    expect(screen.getByTestId("space-name-field")).toBeTruthy();

    cleanup();
    await seedLayout({ ...layoutOf([space(null, "", { id: "sp-a", name: "Main" })]), rev: 5 });
    render(<TopBar />);
    fireEvent.contextMenu(tabOf("sp-a"));
    const only = await screen.findByTestId("space-tab-menu");
    expect(within(only).getByTestId("space-tab-remove").getAttribute("aria-disabled")).toBe("true");
    expect(within(only).getByTestId("space-tab-remove").textContent).toBe("The last space stays");
  });

  it("marks the space tab a dragged tab or pane is over", () => {
    render(<TopBar />);
    act(() => {
      useShellDragStore.setState({ source: { kind: "tab", tab: "t-d", pane: "p-2" }, space: "sp-b" });
    });
    expect(tabOf("sp-b").dataset.dropTarget).toBe("true");
    expect(tabOf("sp-c").dataset.dropTarget).toBeUndefined();
  });

  it("dims back and forward while the focus history has nowhere to go", () => {
    render(<TopBar />);
    expect(screen.getByTestId<HTMLButtonElement>("top-bar-back").disabled).toBe(true);
    act(() => {
      // An earlier focus in another space: back goes there.
      useFocusHistoryStore.setState({ entries: [{ space: "sp-b", pane: "p-9", tab: "t-x" }, { space: "sp-a", pane: "p-1", tab: "t-a" }], index: 1 });
    });
    expect(screen.getByTestId<HTMLButtonElement>("top-bar-back").disabled).toBe(false);
    expect(screen.getByTestId<HTMLButtonElement>("top-bar-forward").disabled).toBe(true);
  });
});

describe("the remove space dialog", () => {
  async function openFor(spaceId: string) {
    render(
      <>
        <TopBar />
        <AppDialogOutlet />
      </>,
    );
    fireEvent.contextMenu(tabOf(spaceId));
    const menu = await screen.findByTestId("space-tab-menu");
    fireEvent.click(within(menu).getByTestId("space-tab-remove"));
    return screen.findByTestId("remove-space-dialog");
  }

  it("says what closes and how many threads it holds, and moves them to the space on its left by default", async () => {
    const dialog = await openFor("sp-b");
    expect(within(dialog).getByText("Remove the space “Release 0.22”?")).toBeTruthy();
    // s-2 and s-3 are the user's; s-4 was started by a thread.
    expect(within(dialog).getByTestId("remove-space-summary").textContent).toBe("Its tab closes. 2 threads live in it:");
    expect(within(dialog).getByText("Move the threads to")).toBeTruthy();
    expect(within(dialog).getByText("Archive the threads")).toBeTruthy();
    expect(within(dialog).getByTestId("remove-space-target").textContent).toBe("Main");
    fireEvent.click(within(dialog).getByTestId("remove-space-submit"));
    await settle();
    expect(runs).toEqual([{ name: "space.remove", args: { space: "sp-b", to: "sp-a" } }]);
    // The daemon's own question is answered by the dialog, so no second dialog asks.
    expect(asked).toEqual(["space.remove"]);
    expect(screen.queryByTestId("remove-space-dialog")).toBeNull();
  });

  it("archives them all instead when asked", async () => {
    const dialog = await openFor("sp-b");
    fireEvent.click(within(dialog).getByTestId("remove-space-archive"));
    fireEvent.click(within(dialog).getByTestId("remove-space-submit"));
    await settle();
    expect(runs).toEqual([{ name: "space.remove", args: { space: "sp-b", archive: "true" } }]);
  });

  it("Cancel gives the keyboard back to what had it when the dialog opened (it has no trigger)", async () => {
    render(<AppDialogOutlet />);
    const field = document.createElement("input");
    document.body.append(field);
    field.focus();
    act(() => {
      openRemoveSpaceDialog("sp-c");
    });
    const dialog = await screen.findByTestId("remove-space-dialog");
    expect(document.activeElement).not.toBe(field);
    fireEvent.click(within(dialog).getByRole("button", { name: "Cancel" }));
    await vi.waitFor(() => {
      expect(document.activeElement).toBe(field);
    });
    expect(runs).toEqual([]);
    field.remove();
  });

  // space.remove with ask (presentAskedRemoveSpace): the dialog starts on what the call gave, its
  // own space.remove answers the caller, and closing it is the user's no.
  it("for a caller's ask: starts on what the call gave, and its Remove is the answer", async () => {
    render(<AppDialogOutlet />);
    act(() => {
      presentAskedRemoveSpace({ space: "sp-b", to: "sp-c", id: "d1", window: "w1" });
    });
    let dialog = await screen.findByTestId("remove-space-dialog");
    expect(within(dialog).getByTestId("remove-space-target").textContent).toBe("Reviews");
    fireEvent.click(within(dialog).getByTestId("remove-space-submit"));
    await settle();
    expect(runs).toEqual([{ name: "space.remove", args: { space: "sp-b", to: "sp-c", dialog: "d1", window: "w1" } }]);
    expect(screen.queryByTestId("remove-space-dialog")).toBeNull();
    runs.length = 0;
    act(() => {
      presentAskedRemoveSpace({ space: "sp-b", archive: "true", id: "d2", window: "w1" });
    });
    dialog = await screen.findByTestId("remove-space-dialog");
    expect(within(dialog).getByTestId<HTMLButtonElement>("remove-space-archive").getAttribute("aria-checked")).toBe("true");
    fireEvent.click(within(dialog).getByRole("button", { name: "Cancel" }));
    await settle();
    expect(runs).toEqual([{ name: "dialog.answered", args: { dialog: "d2", window: "w1", answer: "declined" } }]);
  });

  describe("a caller's remove that runs on", () => {
    const answers = () => runs.filter((r) => r.name === "dialog.answered").map((r) => r.args);
    /** The caller's ask opened, Remove pressed with space.remove held; `end` ends it (a throw: the daemon's refusal). */
    async function removeHeld(end: () => void) {
      notify.mockClear();
      let release!: () => void;
      const released = new Promise<void>((r) => {
        release = r;
      });
      invokeConfirmed.mockImplementationOnce(async (name: string, args: Record<string, string>) => {
        runs.push({ name, args });
        await released;
        end();
        return { message: "", resultJson: "" };
      });
      render(<AppDialogOutlet />);
      act(() => {
        presentAskedRemoveSpace({ space: "sp-b", to: "sp-c", id: "d1", window: "w1" });
      });
      const dialog = await screen.findByTestId("remove-space-dialog");
      fireEvent.click(within(dialog).getByTestId("remove-space-submit"));
      await settle();
      return release;
    }
    const closeIt = async () => {
      fireEvent.keyDown(document.activeElement ?? document.body, { key: "Escape" });
      await settle();
      expect(screen.queryByTestId("remove-space-dialog")).toBeNull();
      // Its run answers the caller, not the close.
      expect(answers()).toEqual([]);
    };
    const refuse = () => {
      throw new Error("space sp-b is the last one");
    };

    it("closed, then removed: the daemon's run was the caller's answer, and nothing more is said", async () => {
      const release = await removeHeld(() => undefined);
      await closeIt();
      release();
      await settle();
      expect(answers()).toEqual([]);
      expect(notify).not.toHaveBeenCalled();
    });

    it("closed, then refused: the caller hears the refusal, and a toast says it", async () => {
      const release = await removeHeld(refuse);
      await closeIt();
      release();
      await settle();
      expect(answers()).toEqual([{ dialog: "d1", window: "w1", answer: "refused", value: "space sp-b is the last one" }]);
      expect(notify).toHaveBeenCalledWith({ level: "error", title: "Could not remove the space", description: "space sp-b is the last one" });
    });

    it("refused while it shows, then closed: the refusal stays in it, with no toast, until the close answers with it", async () => {
      const release = await removeHeld(refuse);
      release();
      await settle();
      const dialog = screen.getByTestId("remove-space-dialog");
      expect(within(dialog).getByTestId("remove-space-error").textContent).toBe("space sp-b is the last one");
      expect(within(dialog).getByTestId<HTMLButtonElement>("remove-space-submit").disabled).toBe(false);
      expect(notify).not.toHaveBeenCalled();
      expect(answers()).toEqual([]);
      fireEvent.click(within(dialog).getByRole("button", { name: "Cancel" }));
      await settle();
      expect(answers()).toEqual([{ dialog: "d1", window: "w1", answer: "refused", value: "space sp-b is the last one" }]);
    });

    it("refused while it shows, then another choice picked: the refusal goes, and a close is the user's no", async () => {
      const release = await removeHeld(refuse);
      release();
      await settle();
      const dialog = screen.getByTestId("remove-space-dialog");
      expect(within(dialog).getByTestId("remove-space-error").textContent).toBe("space sp-b is the last one");
      fireEvent.click(within(dialog).getByTestId("remove-space-archive"));
      expect(within(dialog).queryByTestId("remove-space-error")).toBeNull();
      fireEvent.click(within(dialog).getByRole("button", { name: "Cancel" }));
      await settle();
      expect(answers()).toEqual([{ dialog: "d1", window: "w1", answer: "declined" }]);
    });
  });

  /** The space removed by something else (the CLI, a thread): the layout without it, one revision on. */
  const removedElsewhere = () =>
    act(async () => {
      await seedLayout({ ...LAYOUT, rev: LAYOUT.rev + 1, spaces: LAYOUT.spaces.filter((sp) => sp.id !== "sp-b"), threads: [] });
    });

  describe("its space removed by something else while it shows", () => {
    const answers = () => runs.filter((r) => r.name === "dialog.answered").map((r) => r.args);

    it("closes, and a caller's ask hears that the space went", async () => {
      render(<AppDialogOutlet />);
      act(() => {
        presentAskedRemoveSpace({ space: "sp-b", to: "sp-c", id: "d1", window: "w1" });
      });
      await screen.findByTestId("remove-space-dialog");
      await removedElsewhere();
      await settle();
      expect(screen.queryByTestId("remove-space-dialog")).toBeNull();
      expect(answers()).toEqual([{ dialog: "d1", window: "w1", answer: "declined", value: "the space was removed while its dialog was open" }]);
      expect(runs.filter((r) => r.name === "space.remove")).toEqual([]);
    });

    it("while its own removal runs: that run ends it, and answers once", async () => {
      let release!: () => void;
      const released = new Promise<void>((r) => {
        release = r;
      });
      invokeConfirmed.mockImplementationOnce(async (name: string, args: Record<string, string>) => {
        runs.push({ name, args });
        await released;
        return { message: "", resultJson: "" };
      });
      render(<AppDialogOutlet />);
      act(() => {
        presentAskedRemoveSpace({ space: "sp-b", to: "sp-c", id: "d1", window: "w1" });
      });
      fireEvent.click(within(await screen.findByTestId("remove-space-dialog")).getByTestId("remove-space-submit"));
      await settle();
      await removedElsewhere();
      await settle();
      expect(screen.getByTestId("remove-space-dialog")).toBeTruthy();
      release();
      await settle();
      expect(screen.queryByTestId("remove-space-dialog")).toBeNull();
      expect(answers()).toEqual([]);
    });
  });

  // Remove Space from the palette or a key (keys/bindings presentCommand): the dialog the tab's menu opens.
  it("opens from the palette or a key on the space the call names, else on the current one", async () => {
    render(<AppDialogOutlet />);
    act(() => {
      expect(presentCommand("space.remove", { space: "release 0.22", to: "Reviews" })).toBe(true);
    });
    const dialog = await screen.findByTestId("remove-space-dialog");
    expect(dialog.dataset.spaceId).toBe("sp-b");
    expect(within(dialog).getByTestId("remove-space-target").textContent).toBe("Reviews");
    fireEvent.click(within(dialog).getByRole("button", { name: "Cancel" }));
    await settle();
    act(() => {
      expect(presentCommand("space.remove")).toBe(true);
    });
    await vi.waitFor(() => {
      expect(screen.getByTestId("remove-space-dialog").dataset.spaceId).toBe("sp-a");
    });
    // A space the window does not have: the daemon refuses it as ever.
    expect(presentCommand("space.remove", { space: "nowhere" })).toBe(false);
    expect(runs).toEqual([]);
  });

  it("⌘Enter removes it; plain Enter does not", async () => {
    const dialog = await openFor("sp-b");
    fireEvent.keyDown(dialog, { key: "Enter" });
    await settle();
    expect(runs).toEqual([]);
    fireEvent.keyDown(dialog, { key: "Enter", metaKey: true });
    await settle();
    expect(runs).toEqual([{ name: "space.remove", args: { space: "sp-b", to: "sp-a" } }]);
  });

  it.each([
    [1, 1, "Its tab closes. One thread lives in it:"],
    [3, 2, "Its 3 tabs close. 2 threads live in it:"],
    [0, 1, "One thread lives in it:"],
    [2, 0, "Its 2 tabs close. No thread lives in it."],
  ])("%i tabs and %i threads: %s", (tabs, threads, words) => {
    expect(removeSpaceSummary(tabs, threads)).toBe(words);
  });

  it("asks nothing about threads for a space without any", async () => {
    const dialog = await openFor("sp-c");
    expect(within(dialog).getByTestId("remove-space-summary").textContent).toBe("No thread lives in it.");
    expect(within(dialog).queryByTestId("remove-space-choice")).toBeNull();
    fireEvent.click(within(dialog).getByTestId("remove-space-submit"));
    await settle();
    expect(runs).toEqual([{ name: "space.remove", args: { space: "sp-c", to: "sp-b" } }]);
  });
});
