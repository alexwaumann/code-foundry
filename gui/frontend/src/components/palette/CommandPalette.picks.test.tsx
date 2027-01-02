import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ArgSpecView, AvailabilityView, CommandView, UiContextView } from "@/api/command";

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

/**
 * The daemon's List and Available for a context: a project command is available where the context
 * names a project, a workspace command always (as workspace.rename is), and Available dims what the
 * test says.
 */
const daemonState = vi.hoisted(() => ({
  commands: [] as CommandView[],
  asked: [] as { name: string; contexts: UiContextView[] }[],
  availability: null as ((ctx: UiContextView) => AvailabilityView) | null,
  fail: false,
}));
vi.mock("@/api/command", async (orig) => ({
  ...(await orig<typeof import("@/api/command")>()),
  ...(await import("@/test/daemonFakes")).commandFakes,
  listCommands: (ctx: UiContextView) => Promise.resolve(daemonState.commands.map((c) => ({ ...c, available: c.category !== "Project" || ctx.activeProjectId !== "" }))),
  commandAvailability: (name: string, contexts: UiContextView[]) => {
    daemonState.asked.push({ name, contexts });
    if (daemonState.fail) return Promise.reject(new Error("daemon went"));
    return Promise.resolve(contexts.map((c) => daemonState.availability?.(c) ?? { available: true, reason: "" }));
  },
}));

const { CommandPalette } = await import("./CommandPalette");
const { invocationsOf, lastInvocation, resetDaemon } = await import("@/test/daemonFakes");
const { seedWorld } = await import("@/test/projectsWorld");
const { useCommandsStore } = await import("@/stores/commands");
const { useUiStore } = await import("@/stores/ui");
const { useWorkspacesStore } = await import("@/stores/workspaces");
const { useUndosStore } = await import("@/stores/undos");
const { AppDialogOutlet } = await import("@/components/dialog/AppDialogOutlet");
const { useActionsStore } = await import("@/stores/actions");
const { useThreadsStore } = await import("@/stores/threads");
const { useMovePickerStore } = await import("@/stores/movePicker");
const { FEAT, FIX } = await import("@/test/projectsWorld");

/**
 * The palette's "Title…" rows (palette/subjectPicks): a command that picks what it acts on where
 * nothing in front names it. Which commands have a pick, and the reasons a row is dimmed with, are
 * internal/command's (pick_test.go, palette_subject_test.go); e2e runs one with the Projects view
 * broken.
 */

const arg = (name: string, o: Partial<ArgSpecView> = {}): ArgSpecView => ({ name, type: "string", required: false, description: "", enumValues: [], defaultValue: "", ...o });
const cmd = (name: string, title: string, category: string, args: ArgSpecView[]): CommandView => ({ name, title, description: "", category, args, keybindings: [], available: true });

const COMMANDS: CommandView[] = [
  cmd("project.rename", "Rename Project", "Project", [arg("project", { pick: "project" }), arg("name", { required: true, description: "New name" })]),
  cmd("project.remove", "Remove Project", "Project", [arg("project", { pick: "project" })]),
  cmd("project.publish", "Publish to GitHub", "Project", [arg("project", { pick: "project" }), arg("owner")]),
  cmd("project.new", "New Project", "Project2", [arg("name", { required: true })]),
  cmd("workspace.rename", "Rename Workspace", "Workspace", [arg("workspace", { pick: "workspace" }), arg("name", { required: true, description: "New name" })]),
  cmd("workspace.edit", "Edit Workspace", "Workspace", [arg("workspace", { pick: "workspace" }), arg("name"), arg("add-project"), arg("remove-project"), arg("primary"), arg("root")]),
  cmd("thread.project.add", "Add Project to Thread", "Thread", [arg("thread", { pick: "thread" }), arg("project", { required: true })]),
  cmd("thread.move", "Move Thread to a Project or Workspace…", "Thread", [arg("thread", { pick: "thread" })]),
  cmd("worktree.delete", "Remove Worktree", "Worktree", [arg("worktree", { pick: "worktree" })]),
  cmd("action.run", "Run Action", "Action", [arg("action", { required: true }), arg("worktree", { pick: "checkout" }), arg("mode", { type: "enum", enumValues: ["terminal", "background"] })]),
  cmd("action.edit", "Edit Action", "Action", [arg("action", { required: true }), arg("icon", { type: "enum", enumValues: ["play", "test"] }), arg("project", { pick: "project" })]),
  cmd("undo.run", "Undo", "Undo", [arg("undo", { pick: "undo", required: true })]),
];

const action = (id: string, projectId: string, name: string, position: number) => ({ id, projectId, name, command: `make ${name.toLowerCase()}`, icon: "play", inTerminal: true, onWorktreeCreate: false, position });

/** Enter on what the pick page highlights, after a query. */
async function pickOn(query: string) {
  fireEvent.change(screen.getByTestId("goto-input"), { target: { value: query } });
  fireEvent.keyDown(screen.getByTestId("goto-input"), { key: "Enter" });
  await settle();
}

/** Enter on the prompt's highlighted choice, after a query. */
async function answer(query: string) {
  await waitFor(() => {
    expect(palette().dataset.mode).toBe("args");
  });
  type(query);
  fireEvent.keyDown(within(palette()).getByRole("combobox"), { key: "Enter" });
  await settle();
}

const palette = () => screen.getByTestId("palette");
/** A context with at least these fields (expect.objectContaining, typed). */
const ctxWith = (o: Partial<UiContextView>) => expect.objectContaining(o) as UiContextView;
const row = (call: string) => document.querySelector<HTMLElement>(`[cmdk-item][data-command="${call}"]`);
/** The pick's rows: a name, and after a colon why it is dimmed. */
const pickRows = () =>
  screen.queryAllByTestId("goto-row").map((r) => {
    const reason = within(r).queryByTestId("goto-row-reason")?.textContent.replace(/^\s*·\s*/, "");
    return within(r).getByTestId("goto-row-label").textContent + (reason ? `: ${reason}` : "");
  });

async function settle(n = 3) {
  for (let i = 0; i < n; i++) {
    await act(async () => {
      await new Promise((r) => setTimeout(r, 0));
    });
  }
}

async function openPalette() {
  render(<CommandPalette />);
  act(() => {
    useUiStore.getState().openPalette();
  });
  await waitFor(() => {
    expect(row("project.new")).not.toBeNull();
  });
}

function type(text: string) {
  fireEvent.change(within(palette()).getByRole("combobox"), { target: { value: text } });
}

beforeEach(() => {
  Element.prototype.scrollIntoView = () => undefined;
  resetDaemon();
  seedWorld();
  daemonState.commands = COMMANDS;
  daemonState.asked = [];
  daemonState.availability = null;
  daemonState.fail = false;
  useCommandsStore.setState({ commands: [], contextKey: "", loading: false, error: null });
  useActionsStore.setState({ byId: { "a-1": action("a-1", "repo-cf", "Check", 0), "a-2": action("a-2", "repo-cf", "Build", 1) } as never, byProject: { "repo-cf": ["a-1", "a-2"] } });
  useWorkspacesStore.setState({
    byId: { "w-1": { id: "w-1", name: "login", branch: "", members: [{ projectId: "repo-cf" }, { projectId: "repo-gp" }] } as never },
    order: ["w-1"],
    loaded: true,
  });
  useUndosStore.setState({ list: null });
});
afterEach(() => {
  act(() => {
    useUiStore.getState().closePalette();
  });
  cleanup();
});

describe("a command that picks what it acts on", () => {
  it("is offered as Title… where nothing in front names one, and its own row is not", async () => {
    await openPalette();
    expect(row("project.rename …")?.textContent).toContain("Rename Project…");
    expect(row("project.remove …")).not.toBeNull();
    expect(row("project.rename")).toBeNull();
    // Rename Workspace is available everywhere, but with no workspace in front it could only fail.
    expect(row("workspace.rename")).toBeNull();
    expect(row("workspace.rename …")).not.toBeNull();
    // Nothing is asked of the daemon until a pick opens.
    expect(daemonState.asked).toEqual([]);
  });

  it("with a project in front, lists its own row, and the Title… row only for a query", async () => {
    act(() => {
      useUiStore.getState().select({ kind: "view", name: "projects", projectId: "repo-sk" });
    });
    await openPalette();
    expect(row("project.rename")).not.toBeNull();
    expect(row("project.rename …")).toBeNull();
    type("rename project");
    await settle();
    expect(row("project.rename …")).not.toBeNull();
    expect(row("project.rename")).not.toBeNull();
  });

  it("is not offered with nothing of its kind to pick", async () => {
    useWorkspacesStore.setState({ byId: {}, order: [], loaded: true });
    await openPalette();
    expect(row("workspace.rename …")).toBeNull();
  });

  it("picks one, dimmed where the command says why not, then asks the rest with that one in the context", async () => {
    daemonState.availability = (c) => (c.activeProjectId === "repo-wr" ? { available: false, reason: "project is not a git repository" } : { available: true, reason: "" });
    await openPalette();
    fireEvent.click(row("project.rename …") as HTMLElement);
    await settle();
    expect(screen.getByTestId("goto-pick").textContent).toBe("Rename Project");
    expect(pickRows()).toEqual(["code-foundry", "dotfiles", "ghostty-playground", "sketches", "writing: Project is not a git repository"]);
    expect(daemonState.asked).toEqual([{ name: "project.rename", contexts: ["repo-cf", "repo-dot", "repo-gp", "repo-sk", "repo-wr"].map((id) => ctxWith({ activeProjectId: id, activeView: "projects" })) }]);

    fireEvent.change(screen.getByTestId("goto-input"), { target: { value: "sket" } });
    fireEvent.keyDown(screen.getByTestId("goto-input"), { key: "Enter" });
    await settle();
    // The palette stays open on the command's next prompt, in the picked one's context.
    expect(useUiStore.getState().palette).toMatchObject({ open: true, page: "commands", commandName: "project.rename", context: ctxWith({ activeProjectId: "repo-sk" }) });
    await waitFor(() => {
      expect(palette().dataset.mode).toBe("args");
    });
    type("sk");
    fireEvent.keyDown(within(palette()).getByRole("combobox"), { key: "Enter" });
    await settle();
    expect(lastInvocation("project.rename")).toMatchObject({ args: { name: "sk" }, context: ctxWith({ activeProjectId: "repo-sk" }) });
  });

  it("runs a command that asks nothing more on the one picked, and a failed read dims nothing", async () => {
    daemonState.fail = true;
    await openPalette();
    fireEvent.click(row("project.remove …") as HTMLElement);
    await settle();
    expect(pickRows()).toEqual(["code-foundry", "dotfiles", "ghostty-playground", "sketches", "writing"]);
    fireEvent.change(screen.getByTestId("goto-input"), { target: { value: "dot" } });
    fireEvent.keyDown(screen.getByTestId("goto-input"), { key: "Enter" });
    await settle();
    expect(useUiStore.getState().palette.open).toBe(false);
    expect(invocationsOf("project.remove")).toEqual([expect.objectContaining({ args: { project: "repo-dot" }, context: ctxWith({ activeProjectId: "repo-dot" }) })]);
  });

  it("does not run a dimmed one", async () => {
    daemonState.availability = () => ({ available: false, reason: "" });
    await openPalette();
    fireEvent.click(row("project.remove …") as HTMLElement);
    await settle();
    expect(pickRows()[0]).toBe("code-foundry: Not available");
    fireEvent.keyDown(screen.getByTestId("goto-input"), { key: "Enter" });
    await settle();
    expect(invocationsOf("project.remove")).toEqual([]);
  });

  it("picks a workspace for a workspace command", async () => {
    await openPalette();
    fireEvent.click(row("workspace.rename …") as HTMLElement);
    await settle();
    expect(pickRows()).toEqual(["login"]);
    fireEvent.keyDown(screen.getByTestId("goto-input"), { key: "Enter" });
    await settle();
    expect(useUiStore.getState().palette).toMatchObject({ commandName: "workspace.rename", context: ctxWith({ activeWorkspaceId: "w-1", activeProjectId: "" }) });
  });

  it("opens a command's own dialog for the one picked", async () => {
    await openPalette();
    render(<AppDialogOutlet />);
    fireEvent.click(row("project.publish …") as HTMLElement);
    await settle();
    fireEvent.change(screen.getByTestId("goto-input"), { target: { value: "sket" } });
    fireEvent.keyDown(screen.getByTestId("goto-input"), { key: "Enter" });
    await settle();
    expect(screen.getByTestId("publish-dialog").dataset.project).toBe("repo-sk");
    expect(invocationsOf("project.publish")).toEqual([]);
  });

  it("opens Edit Workspace for the workspace picked, asking nothing in the palette", async () => {
    await openPalette();
    render(<AppDialogOutlet />);
    fireEvent.click(row("workspace.edit …") as HTMLElement);
    await settle();
    await pickOn("login");
    expect(screen.getByTestId<HTMLInputElement>("edit-workspace-name").value).toBe("login");
    expect(invocationsOf("workspace.edit")).toEqual([]);
  });
});

describe("a thread, worktree or action to pick", () => {
  it("picks a thread in Go to Thread, dims one the window has nothing for, then asks the rest for the one picked", async () => {
    // Port renderer (repo-gp) has every project but its own removed from the world: it could add none.
    act(() => {
      useThreadsStore.setState((st) => ({
        byId: { ...st.byId, "s-2": { ...st.byId["s-2"], projectIds: ["repo-gp", "repo-cf", "repo-dot", "repo-sk", "repo-wr"] } as never, "s-6": { ...st.byId["s-6"], projectId: "", projectIds: [] } as never },
      }));
    });
    await openPalette();
    fireEvent.click(row("thread.project.add …") as HTMLElement);
    await settle();
    expect(useUiStore.getState().palette.page).toBe("threads");
    expect(screen.getByTestId("goto-pick").textContent).toBe("Add Project to Thread");
    expect(pickRows()).toContain("Port renderer: Has every project");
    // The daemon would refuse it: a thread with no project is moved to one, not given another.
    expect(pickRows()).toContain("Tidy zshrc: No project");
    expect(daemonState.asked[0]?.contexts).toContainEqual(ctxWith({ activeThreadId: "s-1", activeProjectId: "repo-cf" }));

    // Enter passes a refused thread by.
    await pickOn("Port renderer");
    expect(useUiStore.getState().palette.page).toBe("threads");

    await pickOn("Refactor sidebar");
    expect(useUiStore.getState().palette).toMatchObject({ page: "commands", commandName: "thread.project.add", context: ctxWith({ activeThreadId: "s-1" }) });
    await answer("dotf");
    expect(lastInvocation("thread.project.add")).toMatchObject({ args: { project: "repo-dot" }, context: ctxWith({ activeThreadId: "s-1" }) });
  });

  it("keeps a thread that cannot move dimmed, with the daemon's reasons joined", async () => {
    daemonState.availability = (c) => (c.activeThreadId === "s-3" ? { available: false, reason: "the thread is busy" } : { available: true, reason: "" });
    await openPalette();
    // The title says it asks already: one ellipsis.
    expect(row("thread.move …")?.textContent).toContain("Move Thread to a Project or Workspace…");
    expect(row("thread.move …")?.textContent).not.toContain("……");
    fireEvent.click(row("thread.move …") as HTMLElement);
    await settle();
    expect(pickRows()).toContain("Refactor sidebar tree: Nowhere else to run");
    expect(pickRows()).toContain("Fix resize race: The thread is busy");
  });

  it("opens Run In for the thread picked, not for the one in front", async () => {
    act(() => {
      useThreadsStore.setState((st) => ({ byId: { ...st.byId, "s-4": { ...st.byId["s-4"], projectIds: ["repo-cf", "repo-dot"] } as never } }));
    });
    await openPalette();
    fireEvent.click(row("thread.move …") as HTMLElement);
    await settle();
    await pickOn("flaky");
    expect(useUiStore.getState().palette.page).toBe("runin");
    expect(useMovePickerStore.getState().runIn?.threadId).toBe("s-4");
  });

  it("lists no twin of a thread's own Move row, whose title asks for more already", async () => {
    act(() => {
      useThreadsStore.setState((st) => ({ byId: { ...st.byId, "s-1": { ...st.byId["s-1"], projectIds: ["repo-cf", "repo-dot"] } as never } }));
      useUiStore.getState().select({ kind: "thread", id: "s-1" });
    });
    await openPalette();
    type("move thread");
    await settle();
    expect(row("thread.move")).not.toBeNull();
    expect(row("thread.move …")).toBeNull();
  });

  it("picks a worktree, never a project's own folder, for Remove Worktree", async () => {
    await openPalette();
    fireEvent.click(row("worktree.delete …") as HTMLElement);
    await settle();
    expect(pickRows()).toEqual(["feat/sidebar", "fix/resize"]);
    await pickOn("fix");
    expect(invocationsOf("worktree.delete")).toEqual([expect.objectContaining({ args: { worktree: FIX }, context: ctxWith({ activeProjectId: "repo-cf", activeWorktreePath: FIX }) })]);
  });

  it("picks a checkout for Run Action, dims those with no action, and runs the one picked from its list without asking its mode", async () => {
    await openPalette();
    fireEvent.click(row("action.run …") as HTMLElement);
    await settle();
    expect(pickRows().slice(0, 4)).toEqual(["Project folder", "feat/sidebar", "fix/resize", "Project folder: No actions"]);
    await pickOn("feat");
    await answer("build");
    expect(lastInvocation("action.run")).toMatchObject({ args: { action: "a-2" }, context: ctxWith({ activeWorktreePath: FEAT }) });
  });

  it("opens the action editor for Edit Action once its list gave the action", async () => {
    await openPalette();
    render(<AppDialogOutlet />);
    fireEvent.click(row("action.edit …") as HTMLElement);
    await settle();
    expect(pickRows()).toEqual(["code-foundry", "dotfiles: No actions", "ghostty-playground: No actions", "sketches: No actions", "writing: No actions"]);
    await pickOn("code");
    await answer("check");
    await waitFor(() => {
      expect(screen.getByTestId<HTMLInputElement>("action-name").value).toBe("Check");
    });
    expect(invocationsOf("action.edit")).toEqual([]);
  });
});

describe("Undo…", () => {
  it("is offered while there is a change to take back, and takes the one picked back where the palette is", async () => {
    await openPalette();
    expect(row("undo.run …")).toBeNull();
    expect(row("undo.run")).toBeNull();
    act(() => {
      useUiStore.getState().closePalette();
    });
    cleanup();

    const until = new Date(2027, 0, 2, 14, 12).getTime();
    useUndosStore.setState({
      list: [
        { id: "u-2", label: "Renamed workspace login to signup", action: "Undo", expiresAtMs: until },
        { id: "u-1", label: "Archived 2 threads", action: "Undo" },
      ],
    });
    act(() => {
      useUiStore.getState().select({ kind: "view", name: "projects", projectId: "repo-sk" });
    });
    await openPalette();
    expect(row("undo.run …")?.textContent).toContain("Undo…");
    // A change is in front of nothing, so the command's own row, which would ask for an id, stays out.
    expect(row("undo.run")).toBeNull();
    fireEvent.click(row("undo.run …") as HTMLElement);
    await settle();
    expect(screen.getByTestId("goto-pick").textContent).toBe("Undo");
    expect(pickRows()).toEqual(["Renamed workspace login to signup", "Archived 2 threads"]);
    expect(screen.getAllByTestId("goto-row").map((r) => within(r).queryByTestId("goto-row-meta")?.textContent ?? "")).toEqual(["until 2:12 PM", ""]);
    // There is no page of a change to ask about: nothing is dimmed, and the daemon decides when it runs.
    expect(daemonState.asked).toEqual([]);

    fireEvent.change(screen.getByTestId("goto-input"), { target: { value: "archived" } });
    fireEvent.keyDown(screen.getByTestId("goto-input"), { key: "Enter" });
    await settle();
    expect(useUiStore.getState().palette.open).toBe(false);
    expect(invocationsOf("undo.run")).toEqual([expect.objectContaining({ args: { undo: "u-1" }, context: ctxWith({ activeProjectId: "repo-sk", activeView: "projects" }) })]);
  });

  it("offers only what can be taken back now, and is not offered when nothing can", async () => {
    useUndosStore.setState({
      list: [
        { id: "u-4", label: "Made Lead's the dark theme", action: "Undo", stands: "moved", why: "the dark theme is Nord now" },
        { id: "u-3", label: "New colors for Tide Pool", action: "Undo", stands: "as-left" },
        { id: "u-2", label: "Made Ocean the light theme", action: "Undo", stands: "as-before", why: "the light theme is Dawn again" },
        { id: "u-1", label: "Made Nord the dark theme", action: "Undo", stands: "gone", why: "Dawn was deleted" },
      ],
    });
    await openPalette();
    fireEvent.click(row("undo.run …") as HTMLElement);
    await settle();
    expect(pickRows()).toEqual(["New colors for Tide Pool"]);
    act(() => {
      useUiStore.getState().closePalette();
    });
    cleanup();

    useUndosStore.setState({ list: (useUndosStore.getState().list ?? []).filter((u) => u.stands !== "as-left") });
    await openPalette();
    expect(row("undo.run …")).toBeNull();
  });
});
