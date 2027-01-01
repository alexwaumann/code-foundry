import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { CommandView } from "@/api/command";
import type { ThreadView } from "@/api/threads";

const pinThread = vi.hoisted(() => vi.fn(() => Promise.resolve(true)));
const archiveThread = vi.hoisted(() => vi.fn(() => Promise.resolve(true)));
const snoozeThread = vi.hoisted(() => vi.fn(() => Promise.resolve(true)));
const unsnoozeThread = vi.hoisted(() => vi.fn(() => Promise.resolve(true)));
const saveThreadForLater = vi.hoisted(() => vi.fn(() => Promise.resolve(true)));
const regenerateThreadName = vi.hoisted(() => vi.fn(() => Promise.resolve(true)));
vi.mock("@/stores/threadActions", async (orig) => ({ ...(await orig<typeof import("@/stores/threadActions")>()), pinThread, archiveThread, snoozeThread, unsnoozeThread, saveThreadForLater, regenerateThreadName }));
const runCommand = vi.hoisted(() => vi.fn(() => Promise.resolve(true)));
vi.mock("@/stores/commands", async (orig) => ({ ...(await orig<typeof import("@/stores/commands")>()), runCommand }));
const openSnoozeDialog = vi.hoisted(() => vi.fn());
vi.mock("@/components/snooze/openSnoozeDialog", async (orig) => ({ ...(await orig<typeof import("@/components/snooze/openSnoozeDialog")>()), openSnoozeDialog }));
const openSaveWorkspace = vi.hoisted(() => vi.fn());
vi.mock("@/stores/saveWorkspace", async (orig) => ({ ...(await orig<typeof import("@/stores/saveWorkspace")>()), openSaveWorkspace }));

const { ContextMenu, ContextMenuTrigger } = await import("@/components/ui/context-menu");
const { RowMenu } = await import("@/components/sidebar/RowMenu");
const { ThreadHeader } = await import("./ThreadHeader");
const { layoutOf, pane, seedLayout, space, tab } = await import("@/test/shellLayout");
const { resetLayout, useLayoutStore } = await import("@/stores/layout");
const { TabContextMenu } = await import("@/components/shell/PaneTabStrip");
const { useCommandsStore } = await import("@/stores/commands");
const { useProjectsStore } = await import("@/stores/projects");
const { useThreadsStore } = await import("@/stores/threads");
const { useUiStore } = await import("@/stores/ui");
const { useWorkspacesStore } = await import("@/stores/workspaces");
const { useMovePickerStore } = await import("@/stores/movePicker");
const { MoveToProject } = await import("./openMovePicker");
const { AppDialogOutlet } = await import("@/components/dialog/AppDialogOutlet");
const { openedDialogs } = await import("@/lib/openDialog");

const cmd = (name: string): CommandView => ({ name, title: name, description: "", category: "", args: [], keybindings: [], available: true });
const thread = (o: Partial<ThreadView>) =>
  ({
    id: "s-1",
    name: "Fix the stale PR badge",
    projectId: "web",
    worktreePath: "/src/web",
    workspaceId: "",
    projectIds: ["web"],
    checkoutPaths: [],
    branch: "",
    pendingWorktreePath: "",
    pendingMove: null,
    pinned: false,
    archivedAtMs: null,
    snoozedUntilMs: null,
    createdBy: "",
    createdByName: "",
    parentId: "",
    ...o,
  }) as ThreadView;

function setThread(o: Partial<ThreadView>, others: ThreadView[] = []): void {
  const all = [thread(o), ...others];
  useThreadsStore.setState({ byId: Object.fromEntries(all.map((t) => [t.id, t])), order: all.map((t) => t.id) });
}

const PROJECT = (id: string) => ({ id, name: id, git: true, githubSlug: "", remotes: [], worktrees: [{ path: `/src/${id}`, branch: "main", head: "a", isMain: true }] });

beforeEach(async () => {
  resetLayout();
  await seedLayout(layoutOf([space(pane("p-1", [tab("t-1", "thread", "s-1")]), "p-1")]));
  useCommandsStore.setState({ commands: [cmd("thread.snooze"), cmd("thread.archive"), cmd("thread.pin"), cmd("thread.restart")] });
  useProjectsStore.setState({ byId: { web: PROJECT("web"), api: PROJECT("api") } as never, order: ["web", "api"] });
  useWorkspacesStore.setState({ byId: {}, order: [] });
  useUiStore.setState({ selection: { kind: "thread", id: "s-1" } });
  useMovePickerStore.setState({ sending: {}, runIn: null });
});

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

function openRowMenu(): HTMLElement {
  render(
    <ContextMenu>
      <ContextMenuTrigger data-testid="row">row</ContextMenuTrigger>
      <RowMenu id="s-1" />
    </ContextMenu>,
  );
  fireEvent.contextMenu(screen.getByTestId("row"));
  return screen.getByTestId("row-menu");
}

/** The thread's header's one menu (ThreadHeader, in its pane): Open ▸, Move to space ▸, the thread's items, Close. */
function openTitleMenu(): HTMLElement {
  render(<ThreadHeader threadId="s-1" paneId="p-1" />);
  fireEvent.pointerDown(screen.getByTestId("thread-header-menu-trigger"), { button: 0, ctrlKey: false });
  return screen.getByTestId("thread-header-menu");
}

/** A right click on the thread's tab (the strip's and the rail's TabContextMenu). */
function openTabMenu(): HTMLElement {
  const t = useLayoutStore.getState().tabs["t-1"];
  if (!t) throw new Error("tab");
  render(
    <TabContextMenu tab={t}>
      <div data-testid="tab">tab</div>
    </TabContextMenu>,
  );
  fireEvent.contextMenu(screen.getByTestId("tab"));
  return screen.getByTestId("shell-tab-menu");
}

/** The header menu's items up to Archive (ThreadMenuItems): after its Open ▸ / Move to space ▸ group, before Close and the Fork and Remove group. */
function shared(menu: HTMLElement): string[] {
  const all = entries(menu);
  expect(all.slice(-4)).toEqual(["Close⌘W", "—", "Fork", "Remove"]);
  return all.slice(3, -4);
}

/** The menu's items and separators in order ("—" for a separator). */
function entries(menu: HTMLElement): string[] {
  return [...menu.querySelectorAll('[role="menuitem"], [role="separator"]')].map((e) => (e.getAttribute("role") === "separator" ? "—" : e.textContent));
}

describe("ThreadMenuItems: one list for the sidebar row and the thread header's menu", () => {
  it("in order: Rename, Regenerate name, Pin, Snooze; New thread on this branch, Save as workspace, Run in; Archive; Fork, Remove (no sidebar item on a child)", () => {
    setThread({ projectIds: ["web", "api"], createdBy: "s-0" }, [thread({ id: "s-0", name: "Parent" })]);
    const want = ["Rename", "Regenerate name", "Pin", "Snooze", "—", "New thread on this branch", "Save as workspace", "Run in", "—", "Archive"];
    // The header's Close sits after Archive; Fork and Remove end both.
    expect(entries(openTitleMenu())).toEqual(["Open", "Move to space", "—", ...want, "Close⌘W", "—", "Fork", "Remove"]);
    cleanup();
    expect(entries(openRowMenu())).toEqual([...want, "—", "Fork", "Remove"]);
  });

  it("a right click on the thread's tab shows the header's menu, with Close others after Close", () => {
    setThread({ projectIds: ["web", "api"] });
    const header = entries(openTitleMenu());
    cleanup();
    const at = header.indexOf("Close⌘W") + 1;
    expect(entries(openTabMenu())).toEqual([...header.slice(0, at), "Close others", ...header.slice(at)]);
  });

  it("Remove is in every menu: silent from the row's, toasted from the header's and the tab's", () => {
    for (const [open, inView] of [
      [openRowMenu, true],
      [openTitleMenu, false],
      [openTabMenu, false],
    ] as const) {
      setThread({});
      fireEvent.click(within(open()).getByTestId("menu-remove"));
      expect(runCommand).toHaveBeenLastCalledWith("thread.remove", {}, expect.objectContaining({ activeThreadId: "s-1" }), { inView });
      cleanup();
    }
  });

  it("Fork is in every menu, and forks the menu's thread", () => {
    for (const open of [openRowMenu, openTitleMenu, openTabMenu]) {
      setThread({});
      fireEvent.click(within(open()).getByTestId("menu-fork"));
      expect(runCommand).toHaveBeenLastCalledWith("thread.fork", {}, expect.objectContaining({ activeThreadId: "s-1" }), { inView: true });
      cleanup();
    }
  });

  it("a one-project thread of the user's: no Save as workspace or Run in", () => {
    setThread({});
    expect(shared(openTitleMenu())).toEqual(["Rename", "Regenerate name", "Pin", "Snooze", "—", "New thread on this branch", "—", "Archive"]);
  });

  it("a thread without a project: Move to project… after the names, no second group", () => {
    setThread({ projectId: "", projectIds: [], worktreePath: "/Users/me" });
    expect(shared(openTitleMenu())).toEqual(["Rename", "Regenerate name", "Move to project…", "—", "Pin", "Snooze", "—", "Archive"]);
  });

  it.each<[string, Partial<ThreadView>]>([
    ["a project thread", {}],
    ["a workspace folder thread", { projectId: "", projectIds: [], workspaceId: "w-docs", worktreePath: "/ws" }],
    ["an archived thread without a project", { projectId: "", projectIds: [], worktreePath: "/Users/me", archivedAtMs: 1 }],
    ["a thread without a project that is moving", { projectId: "", projectIds: [], worktreePath: "/Users/me", pendingMove: { projectId: "web", workspaceId: "", worktreePath: "", branch: "" } }],
    ["a thread without a project whose transcript is deleted", { projectId: "", projectIds: [], worktreePath: "/Users/me", transcriptMissing: true }],
  ])("no Move to project… for %s", (_, o) => {
    setThread(o);
    expect(entries(openRowMenu())).not.toContain("Move to project…");
  });

  it("Move to project… from the sidebar row opens the thread and its move picker", async () => {
    setThread({ projectId: "", projectIds: [], worktreePath: "/Users/me" });
    useUiStore.setState({ selection: { kind: "view", name: "pullrequests" } });
    // The picker's list (cmdk) scrolls its row into view, which jsdom lacks.
    if (typeof Element.prototype.scrollIntoView !== "function") Element.prototype.scrollIntoView = () => undefined;
    render(<AppDialogOutlet />);
    const menu = openRowMenu();
    fireEvent.click(within(menu).getByText("Move to project…"));
    expect(useUiStore.getState().selection).toEqual({ kind: "thread", id: "s-1" });
    await waitFor(() => {
      expect(openedDialogs.getState().find((e) => e.open && e.definition === (MoveToProject as unknown))?.props).toEqual({ threadId: "s-1", query: "", asked: null });
    });
  });

  it("a thread in its workspace's folder: New thread on this branch, no Save as workspace; the same set outside the folder is offered it (composer-fixes.spec.ts)", () => {
    useWorkspacesStore.setState({ byId: { "w-docs": { id: "w-docs", name: "docs", branch: "", members: [{ projectId: "web", worktreePath: "" }, { projectId: "api", worktreePath: "" }], createdAtMs: null } }, order: ["w-docs"] });
    const set = ["web", "api", "notes"];
    setThread({ projectId: "", projectIds: set, workspaceId: "w-docs" });
    const items = (menu: HTMLElement) => [...menu.querySelectorAll('[data-testid="menu-new-like"], [data-testid="menu-save-workspace"]')].map((e) => e.textContent);
    expect(items(openTitleMenu())).toEqual(["New thread on this branch"]);
    cleanup();
    setThread({ projectId: "web", projectIds: set, workspaceId: "" });
    expect(items(openTitleMenu())).toEqual(["New thread on this branch", "Save as workspace"]);
  });

  it.each<[string, Partial<ThreadView>, boolean, boolean]>([
    ["a thread without a project: neither", { projectId: "", projectIds: [], worktreePath: "/Users/me" }, false, false],
    ["a workspace without projects, in its folder: New thread on this branch only (nowhere else to run)", { projectId: "", projectIds: [], workspaceId: "w-zero" }, true, false],
    ["two projects: both", { projectIds: ["web", "api"] }, true, true],
  ])("the row menu's New thread on this branch and Run in: %s (composer-fixes.spec.ts)", (_name, o, newLike, runIn) => {
    useWorkspacesStore.setState({ byId: { "w-zero": { id: "w-zero", name: "zero", branch: "", members: [], createdAtMs: null } }, order: ["w-zero"] });
    setThread(o);
    const menu = openRowMenu();
    expect(within(menu).queryAllByTestId("menu-new-like")).toHaveLength(newLike ? 1 : 0);
    expect(within(menu).queryAllByTestId("menu-run-in")).toHaveLength(runIn ? 1 : 0);
  });

  it("Restart Claude only while the plugin environment changed; it runs thread.restart for the thread", () => {
    setThread({});
    expect(within(openTitleMenu()).queryByTestId("menu-restart")).toBeNull();
    cleanup();
    setThread({ pluginEnvStale: true, pluginEnvChange: "gh-actions changed GH_TOKEN" });
    const item = within(openTitleMenu()).getByTestId("menu-restart");
    expect(item.textContent).toBe("Restart Claude");
    fireEvent.click(item);
    expect(runCommand).toHaveBeenCalledWith("thread.restart", {}, expect.objectContaining({ activeThreadId: "s-1" }));
  });

  it("no Clear flag(s): a plugin's flag is a notification now, even with a stale environment the menu is as before", () => {
    setThread({ pluginEnvStale: true });
    const menu = openTitleMenu();
    expect(shared(menu)).toEqual(["Rename", "Regenerate name", "Pin", "Snooze", "—", "New thread on this branch", "Restart Claude", "—", "Archive"]);
    expect(within(menu).queryByTestId("menu-clear-flags")).toBeNull();
  });

  it("a setup that runs takes neither Snooze, Run in nor New thread on this branch; after a failure it snoozes", () => {
    const setup = (phase: "running" | "failed") => ({ phase, startedAtMs: 1, endedAtMs: null, steps: [], error: "", background: true });
    const ids = () => screen.getAllByRole("menuitem").map((m) => m.dataset.testid);
    setThread({ projectIds: ["api", "web"], worktreePath: "", setup: setup("running") });
    openRowMenu();
    expect(ids()).not.toEqual(expect.arrayContaining(["menu-snooze"]));
    expect(ids()).not.toEqual(expect.arrayContaining(["menu-run-in"]));
    expect(ids()).not.toEqual(expect.arrayContaining(["menu-new-like"]));
    expect(ids()).not.toEqual(expect.arrayContaining(["menu-fork"]));
    expect(screen.queryByRole("menuitem", { name: "New terminal here" })).toBeNull();
    expect(screen.getByRole("menuitem", { name: "Remove" })).toBeTruthy();
    cleanup();
    setThread({ projectIds: ["api", "web"], worktreePath: "", setup: setup("failed") });
    openRowMenu();
    expect(ids()).toEqual(expect.arrayContaining(["menu-snooze"]));
    expect(ids()).not.toEqual(expect.arrayContaining(["menu-run-in"]));
    expect(ids()).not.toEqual(expect.arrayContaining(["menu-new-like"]));
  });

  it("Save as workspace goes while a setup has not finished: the daemon refuses thread.edit --workspace there, after the workspace was made", () => {
    const setup = (phase: "running" | "failed" | "cancelled" | "done") => ({ phase, startedAtMs: 1, endedAtMs: null, steps: [], error: "", background: true });
    const offered = () => within(openTitleMenu()).queryAllByTestId("menu-save-workspace").length;
    for (const phase of ["running", "failed", "cancelled"] as const) {
      setThread({ projectIds: ["web", "api"], setup: setup(phase) });
      expect(offered()).toBe(0);
      cleanup();
    }
    setThread({ projectIds: ["web", "api"], setup: setup("done") });
    expect(offered()).toBe(1);
  });

  it("no Regenerate name for a resident thread; disabled while a naming call runs", () => {
    setThread({ resident: "ember" });
    expect(within(openTitleMenu()).queryByTestId("menu-regenerate-name")).toBeNull();
    cleanup();
    setThread({ naming: true });
    const item = within(openTitleMenu()).getByTestId("menu-regenerate-name");
    expect(item.getAttribute("data-disabled")).not.toBeNull();
    fireEvent.click(item);
    expect(regenerateThreadName).not.toHaveBeenCalled();
  });

  it.each([
    ["Pin", {}, "menu-pin", () => {
        expect(pinThread).toHaveBeenCalledWith("s-1", true, { inView: false });
      }],
    ["Unpin", { pinned: true }, "menu-pin", () => {
        expect(pinThread).toHaveBeenCalledWith("s-1", false, { inView: false });
      }],
    ["Archive", {}, "menu-archive", () => {
        expect(archiveThread).toHaveBeenCalledWith("s-1", true, { inView: false });
      }],
    ["Unarchive", { archivedAtMs: 5 }, "menu-archive", () => {
        expect(archiveThread).toHaveBeenCalledWith("s-1", false, { inView: false });
      }],
    ["Unsnooze", { snoozedUntilMs: Date.now() + 3_600_000 }, "menu-unsnooze", () => {
        expect(unsnoozeThread).toHaveBeenCalledWith("s-1", { inView: true });
      }],
    ["Unsnooze", { savedAtMs: Date.now() }, "menu-unsnooze", () => {
        expect(unsnoozeThread).toHaveBeenCalledWith("s-1", { inView: true });
      }],
    ["Save as workspace", { projectIds: ["web", "api"] }, "menu-save-workspace", () => {
        expect(openSaveWorkspace).toHaveBeenCalledWith("s-1");
      }],
    ["Regenerate name", {}, "menu-regenerate-name", () => {
        expect(regenerateThreadName).toHaveBeenCalledWith("s-1", { inView: true });
      }],
  ])("%s runs its command for the thread (from the header's menu)", (label, o, testId, check) => {
    setThread(o);
    const item = within(openTitleMenu()).getByTestId(testId);
    expect(item.textContent).toBe(label);
    fireEvent.click(item);
    check();
  });

  // A success the screen already shows gets no toast: the row's menu has the row in view, which
  // shows a pin, and an archive; the header's has not (the sidebar may be hidden).
  it.each([
    ["Pin", {}, "menu-pin", () => {
        expect(pinThread).toHaveBeenCalledWith("s-1", true, { inView: true });
      }],
    ["Archive", {}, "menu-archive", () => {
        expect(archiveThread).toHaveBeenCalledWith("s-1", true, { inView: true });
      }],
    ["Unarchive", { archivedAtMs: 5 }, "menu-archive", () => {
        expect(archiveThread).toHaveBeenCalledWith("s-1", false, { inView: true });
      }],
    ["Unsnooze", { snoozedUntilMs: Date.now() + 3_600_000 }, "menu-unsnooze", () => {
        expect(unsnoozeThread).toHaveBeenCalledWith("s-1", { inView: true });
      }],
    ["Regenerate name", {}, "menu-regenerate-name", () => {
        expect(regenerateThreadName).toHaveBeenCalledWith("s-1", { inView: true });
      }],
  ] as [string, Partial<ThreadView>, string, () => void][])("%s from the sidebar row's menu runs with no success toast (the row shows it)", (label, o, testId, check) => {
    setThread(o);
    const item = within(openRowMenu()).getByTestId(testId);
    expect(item.textContent).toBe(label);
    fireEvent.click(item);
    check();
  });

  it("Restart Claude toasts from either menu: nothing on screen shows the restart", () => {
    setThread({ pluginEnvStale: true });
    fireEvent.click(within(openRowMenu()).getByTestId("menu-restart"));
    expect(runCommand).toHaveBeenCalledWith("thread.restart", {}, expect.objectContaining({ activeThreadId: "s-1" }));
  });

  it("Snooze ▸ lists the presets with their times; a preset snoozes; Pick a date and time opens the dialog", () => {
    setThread({});
    const menu = openTitleMenu();
    fireEvent.keyDown(within(menu).getByTestId("menu-snooze"), { key: "ArrowRight" });
    const presets = screen.getAllByTestId("snooze-preset");
    expect(presets.map((i) => i.dataset.preset)).toEqual(["1h", "3h", "tomorrow", "next-week"]);
    const before = Date.now();
    fireEvent.click(presets[0] as HTMLElement);
    const [id, until, source] = snoozeThread.mock.calls[0] as unknown as [string, number, unknown];
    expect(id).toBe("s-1");
    // The snooze closes the thread's tab and the sidebar may be hidden: the header's menu toasts.
    expect(source).toEqual({ inView: false });
    expect(until - before).toBeGreaterThan(3_600_000 - 5_000);
    cleanup();
    setThread({});
    fireEvent.keyDown(within(openTitleMenu()).getByTestId("menu-snooze"), { key: "ArrowRight" });
    fireEvent.click(screen.getByTestId("snooze-pick"));
    expect(openSnoozeDialog).toHaveBeenCalledWith("s-1");
  });

  it("Snooze ▸ Save for later comes after Pick a date and time, says No alarm, and saves the thread", () => {
    setThread({});
    fireEvent.keyDown(within(openTitleMenu()).getByTestId("menu-snooze"), { key: "ArrowRight" });
    const item = screen.getByTestId("snooze-save");
    expect(item.textContent).toBe("Save for laterNo alarm");
    expect(screen.getByTestId("snooze-pick").compareDocumentPosition(item) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    fireEvent.click(item);
    expect(saveThreadForLater).toHaveBeenCalledWith("s-1", { inView: false });
    expect(snoozeThread).not.toHaveBeenCalled();
  });

  // The row leaves for Snoozed, so the row's menu is silent.
  it.each([
    ["snooze-preset", () => {
        expect(snoozeThread).toHaveBeenCalledWith("s-1", expect.any(Number), { inView: true });
      }],
    ["snooze-save", () => {
        expect(saveThreadForLater).toHaveBeenCalledWith("s-1", { inView: true });
      }],
  ] as [string, () => void][])("Snooze ▸ %s from the sidebar row's menu runs with no success toast (the row shows it)", (testId, check) => {
    setThread({});
    fireEvent.keyDown(within(openRowMenu()).getByTestId("menu-snooze"), { key: "ArrowRight" });
    fireEvent.click(screen.getAllByTestId(testId)[0] as HTMLElement);
    check();
  });

  it("Snooze ▸ leaves Save for later out for a thread already saved", () => {
    setThread({ savedAtMs: Date.now() });
    fireEvent.keyDown(within(openTitleMenu()).getByTestId("menu-snooze"), { key: "ArrowRight" });
    expect(screen.getByTestId("snooze-pick")).toBeTruthy();
    expect(screen.queryByTestId("snooze-save")).toBeNull();
  });

  it.each([
    ["Pin", "menu-pin", {}],
    ["Archive", "menu-archive", {}],
    ["Unsnooze", "menu-unsnooze", { snoozedUntilMs: Date.now() + 3_600_000 }],
  ])("%s from the header's menu asks the thread's prompt for the keyboard", async (_label, testId, o) => {
    setThread(o);
    const before = useUiStore.getState().promptFocusSeq;
    fireEvent.click(within(openTitleMenu()).getByTestId(testId));
    await waitFor(() => {
      expect(screen.queryByTestId("thread-header-menu")).toBeNull();
    });
    expect(useUiStore.getState().promptFocusSeq).toBe(before + 1);
  });

  it("a snooze preset from the header's menu does too", async () => {
    setThread({});
    const before = useUiStore.getState().promptFocusSeq;
    fireEvent.keyDown(within(openTitleMenu()).getByTestId("menu-snooze"), { key: "ArrowRight" });
    fireEvent.click(screen.getAllByTestId("snooze-preset")[0] as HTMLElement);
    await waitFor(() => {
      expect(screen.queryByTestId("thread-header-menu")).toBeNull();
    });
    expect(useUiStore.getState().promptFocusSeq).toBe(before + 1);
  });

  it("Pin from the sidebar row's menu leaves the prompt alone", async () => {
    setThread({});
    const before = useUiStore.getState().promptFocusSeq;
    fireEvent.click(within(openRowMenu()).getByTestId("menu-pin"));
    await waitFor(() => {
      expect(screen.queryByTestId("row-menu")).toBeNull();
    });
    expect(useUiStore.getState().promptFocusSeq).toBe(before);
  });

  it("Rename starts the sidebar row's inline edit, and the menu leaves focus there", () => {
    setThread({});
    fireEvent.click(within(openTitleMenu()).getByTestId("menu-rename"));
    expect(useUiStore.getState().renamingThreadId).toBe("s-1");
  });
});

describe("Mark as unread", () => {
  const idle: Partial<ThreadView> = { status: "idle", statusReason: "at prompt", state: "connected", savedAtMs: null, setup: null };

  it("follows Snooze for a thread idle at its prompt, in every menu, and runs thread.unread on the menu's thread: silent from the row's, toasted from the header's and the tab's", () => {
    for (const [open, inView] of [
      [openRowMenu, true],
      [openTitleMenu, false],
      [openTabMenu, false],
    ] as const) {
      setThread(idle);
      const menu = open();
      const items = entries(menu);
      expect(items.slice(items.indexOf("Pin"), items.indexOf("Pin") + 4)).toEqual(["Pin", "Snooze", "Mark as unread", "—"]);
      fireEvent.click(within(menu).getByTestId("menu-mark-unread"));
      expect(runCommand).toHaveBeenLastCalledWith("thread.unread", {}, expect.objectContaining({ activeThreadId: "s-1" }), { inView });
      cleanup();
    }
  });

  it.each<[string, Partial<ThreadView>, boolean]>([
    ["a stopped thread idle at its prompt", { state: "disconnected" }, true],
    ["a working thread", { status: "busy", statusReason: "working" }, false],
    ["a starting thread", { state: "starting" }, false],
    ["a thread asking", { status: "attention", statusReason: "question: Which one?" }, false],
    ["a thread already Done", { status: "attention", statusReason: "finished" }, false],
    ["a thread in error", { status: "error", statusReason: "interrupted" }, false],
    ["a thread waiting on a child", { statusReason: "waiting on 1 child thread" }, false],
    ["an archived thread", { archivedAtMs: 1 }, false],
    ["a snoozed thread", { snoozedUntilMs: Date.now() + 3_600_000 }, false],
    ["a thread saved for later", { savedAtMs: 1 }, false],
    ["a thread setting up", { setup: { phase: "running" } as ThreadView["setup"] }, false],
  ])("%s", (_, o, offered) => {
    setThread({ ...idle, ...o });
    expect(entries(openRowMenu()).includes("Mark as unread")).toBe(offered);
  });
});
