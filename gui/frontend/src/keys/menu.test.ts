import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { CommandView } from "@/api/command";

import { layoutOf, pane, seedLayout, space, tab } from "@/test/shellLayout";
import { thread } from "@/test/projectsWorld";

const host = vi.hoisted(() => ({
  names: ["thread.archive", "thread.snooze", "file.write", "terminal.new", "terminal.quick", "view.zoom.in", "view.zoom.reset"],
  update: vi.fn(() => Promise.resolve()),
  newTerminal: vi.fn(),
}));
vi.mock("@/shell/terminalActions", async (orig) => ({
  ...(await orig<typeof import("@/shell/terminalActions")>()),
  newTerminalTab: host.newTerminal,
}));
const notify = vi.hoisted(() => vi.fn());
const runCommandForResult = vi.hoisted(() => vi.fn(() => Promise.resolve(null)));
vi.mock("@/stores/commands", async (orig) => ({
  ...(await orig<typeof import("@/stores/commands")>()),
  runCommandForResult,
}));
vi.mock("@/lib/notify", () => ({ notify, notifyProgress: vi.fn(), dismissNotice: vi.fn() }));
const menu = vi.hoisted(() => ({ fn: null as ((name: string) => void) | null }));
vi.mock("@/api/app", async (orig) => ({
  ...(await orig<typeof import("@/api/app")>()),
  appInfo: () => Promise.resolve({ version: "test", menuCommands: host.names }),
  setMenuState: host.update,
  onRunCommandMenu: (fn: (name: string) => void) => {
    menu.fn = fn;
    return () => {
      menu.fn = null;
    };
  },
}));

const { runMenuCommand, startMenuCommands } = await import("./menu");
const { useCommandsStore } = await import("@/stores/commands");
const { useThreadsStore } = await import("@/stores/threads");
const { HOME, useUiStore } = await import("@/stores/ui");
const { contextKey, getUiContext } = await import("@/stores/context");
const { resetLayout } = await import("@/stores/layout");
const { setShellMode, resetShellView } = await import("@/stores/shellView");
const { useViewsStore } = await import("@/stores/views");

function cmd(over: Partial<CommandView>): CommandView {
  return { name: "c", title: "C", description: "", category: "X", args: [], keybindings: [], available: true, ...over };
}

beforeEach(() => {
  vi.clearAllMocks();
  useCommandsStore.setState({
    contextKey: null,
    commands: [cmd({ name: "palette.open", title: "Open Command Palette" }), cmd({ name: "thread.rename", title: "Rename Thread", available: false })],
  });
  useThreadsStore.setState({ byId: {}, order: [] });
  useUiStore.setState({ selection: HOME, zoom: 100 });
  useUiStore.getState().closePalette();
});

describe("runMenuCommand", () => {
  it("starts an available command the way the palette does (its presenter)", async () => {
    runMenuCommand("palette.open");
    await vi.waitFor(() => {
      expect(useUiStore.getState().palette.open).toBe(true);
    });
    expect(notify).not.toHaveBeenCalled();
  });

  it("says when the command is not available here, by its title", () => {
    runMenuCommand("thread.rename");
    expect(notify).toHaveBeenCalledWith({ level: "info", title: "Rename Thread is not available here" });
  });

  it("falls back to the name for a command the daemon does not list", () => {
    runMenuCommand("no.such.command");
    expect(notify).toHaveBeenCalledWith({ level: "info", title: "no.such.command is not available here" });
  });

  it("runs the Needs you jump, a registry command, by its name", () => {
    useCommandsStore.setState((s) => ({ commands: [...s.commands, cmd({ name: "thread.next", call: "thread.next waiting", given: { among: "waiting" }, title: "Next Thread Needing You", keybindings: ["cmd+shift+n"] })] }));
    // The daemon chooses (internal/sidebar), as for its key.
    runCommandForResult.mockClear();
    runMenuCommand("thread.next waiting");
    expect(runCommandForResult).toHaveBeenCalledWith("thread.next", { among: "waiting" }, expect.anything());
    expect(notify).not.toHaveBeenCalled();
  });

  it.each([
    ["help.guide", "guide"],
    ["help.shortcuts", "shortcuts"],
  ] as const)("%s opens the help overlay on its tab, and switches an open one", (name, tab) => {
    useViewsStore.setState({ helpOpen: true, helpTab: tab === "guide" ? "shortcuts" : "guide" });
    runMenuCommand(name);
    expect(useViewsStore.getState()).toMatchObject({ helpOpen: true, helpTab: tab });
    expect(notify).not.toHaveBeenCalled();
  });
});

describe("startMenuCommands", () => {
  it("runs the menu's event in this window until stopped", async () => {
    const stop = startMenuCommands();
    menu.fn?.("palette.open");
    await vi.waitFor(() => {
      expect(useUiStore.getState().palette.open).toBe(true);
    });
    stop();
    expect(menu.fn).toBeNull();
  });
});


afterEach(() => {
  resetLayout();
  resetShellView();
  document.body.replaceChildren();
});

it("uses the cmd+t presenter even with no thread and no available terminal.new", () => {
  setShellMode("shell");
  useCommandsStore.setState({ commands: [cmd({ name: "terminal.new", available: false })] });
  runMenuCommand("terminal.new");
  expect(host.newTerminal).toHaveBeenCalledOnce();
  expect(notify).not.toHaveBeenCalled();
});

it("keeps zoom and the palette toggle over the palette, blocking other window commands", () => {
  const { sidebarExpanded } = useUiStore.getState();
  runMenuCommand("palette.open");
  runMenuCommand("view.sidebar");
  runMenuCommand("view.zoom.in");
  expect(useUiStore.getState()).toMatchObject({ sidebarExpanded, zoom: 110 });
  runMenuCommand("view.zoom.out");
  expect(useUiStore.getState().zoom).toBe(100);
  runMenuCommand("palette.open");
  runMenuCommand("view.sidebar");
  expect(useUiStore.getState()).toMatchObject({ sidebarExpanded: !sidebarExpanded, palette: { open: false } });
});

it("mirrors the focused tab, dialog, and thread state and rechecks stale clicks", async () => {
  setShellMode("shell");
  const commands = host.names.map((name) => cmd({ name }));
  const list = () => { useCommandsStore.setState({ commands, contextKey: contextKey(getUiContext()) }); };
  list();
  const stop = startMenuCommands();
  try {
    const free = ["terminal.new", "view.zoom.in"];
    await vi.waitFor(() => { expect(host.update).toHaveBeenLastCalledWith(free, false, false); });
    await seedLayout(layoutOf([space(pane("p", [tab("t", "thread", "a")]), "p")]));
    useThreadsStore.setState({ byId: { a: thread("a", { savedAtMs: 1 }) }, order: ["a"] });
    useUiStore.setState({ selection: { kind: "thread", id: "a" } });
    runMenuCommand("thread.snooze"); // previous command list
    expect(notify).toHaveBeenCalledOnce();
    list();
    const linked = ["thread.archive", "thread.snooze", "terminal.new", "terminal.quick", "view.zoom.in"];
    await vi.waitFor(() => { expect(host.update).toHaveBeenLastCalledWith(linked, false, true); });
    const dialog = document.createElement("div");
    dialog.dataset.slot = "dialog-content";
    dialog.dataset.state = "open";
    document.body.append(dialog);
    runMenuCommand("terminal.new"); // the native menu has not redrawn yet
    expect(host.newTerminal).not.toHaveBeenCalled();
    await vi.waitFor(() => { expect(host.update).toHaveBeenLastCalledWith(["view.zoom.in"], false, true); });
    dialog.dataset.state = "closed";
    await vi.waitFor(() => { expect(host.update).toHaveBeenLastCalledWith(linked, false, true); });
    useThreadsStore.setState({ byId: { a: thread("a", { archivedAtMs: 1 }) } });
    await vi.waitFor(() => { expect(host.update).toHaveBeenLastCalledWith(linked, true, false); });
  } finally {
    stop();
  }
});
