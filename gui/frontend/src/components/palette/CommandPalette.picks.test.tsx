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
const { AppDialogOutlet } = await import("@/components/dialog/AppDialogOutlet");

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
];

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
  useWorkspacesStore.setState({
    byId: { "w-1": { id: "w-1", name: "login", branch: "", members: [{ projectId: "repo-cf" }, { projectId: "repo-gp" }] } as never },
    order: ["w-1"],
    loaded: true,
  });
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
});
