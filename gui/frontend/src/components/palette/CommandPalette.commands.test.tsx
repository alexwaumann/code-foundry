import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { dismissNotice } from "@/lib/notify";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ArgSpecView, CommandView, UiContextView } from "@/api/command";
import { dropToasterTimers } from "@/test/toaster";

/**
 * The daemon's List for a context: terminal commands are available with a terminal in it,
 * thread.new with a project; the rest always. Unavailable ones come too (the GUI asks for
 * them, for thread.new's picker); terminal.detach-companion is a NoPalette verb.
 */
const listed = vi.hoisted(() => ({ commands: [] as CommandView[], contexts: [] as UiContextView[], held: null as Promise<void> | null }));
vi.mock("@/api/command", async (orig) => ({
  ...(await orig<typeof import("@/api/command")>()),
  ...(await import("@/test/daemonFakes")).commandFakes,
  listCommands: async (ctx: UiContextView) => {
    listed.contexts.push(ctx);
    await listed.held;
    return listed.commands.map((c) => ({ ...c, available: c.name.startsWith("terminal.") ? ctx.activeTerminalId !== "" : c.name === "thread.new" ? ctx.activeProjectId !== "" : true }));
  },
}));

const { CommandPalette } = await import("./CommandPalette");
const { Toaster } = await import("@/components/ui/sonner");
const { invocationsOf, lastInvocation, resetDaemon } = await import("@/test/daemonFakes");
const { CF, FEAT, seedWorld } = await import("@/test/projectsWorld");
const { applyIntent } = await import("@/stores/intents");
const { useCommandsStore } = await import("@/stores/commands");
const { getUiContext } = await import("@/stores/context");
const { useTerminalsStore } = await import("@/stores/terminals");
const { HOME, useUiStore } = await import("@/stores/ui");
const { resetLayout } = await import("@/stores/layout");
const { layoutOf, pane, seedLayout, space, tab } = await import("@/test/shellLayout");
const { setUserThemes, themeById } = await import("@/themes");

/**
 * The command palette over a faked List (e2e/app.spec.ts): what it lists for the context it
 * opened in, the chords on its rows, a command's arg prompts and their values, and the
 * openPalette and notify intents. e2e keeps cmd+k reaching the app from a focused
 * xterm and the FocusProject reveal after worktree.create.
 */

const arg = (name: string, o: Partial<ArgSpecView> = {}): ArgSpecView => ({ name, type: "string", required: true, description: "", enumValues: [], defaultValue: "", ...o });
const cmd = (name: string, title: string, o: Partial<CommandView> = {}): CommandView => ({ name, title, description: "", category: "General", args: [], keybindings: [], available: true, ...o });

const COMMANDS: CommandView[] = [
  cmd("thread.new", "New Thread", { category: "Thread", keybindings: ["cmd+n"] }),
  cmd("terminal.new", "New Terminal", { category: "Terminal", keybindings: ["cmd+t"] }),
  cmd("terminal.remove", "Close Terminal", { category: "Terminal" }),
  cmd("terminal.detach-companion", "Detach Terminal from Plugin", { category: "Terminal", noPalette: true }),
  cmd("git.fetch", "Refresh Project Status", { category: "Git" }),
  cmd("worktree.create", "Create Worktree", { category: "Project", args: [arg("branch", { description: "Branch name" })] }),
  cmd("plugin.install", "Install Plugin", { category: "Plugin", noPalette: true, args: [arg("ref", { description: "name[@version], owner/repo[@vX.Y.Z], or /absolute/folder" }), arg("enable", { type: "bool", required: false })] }),
  cmd("plugin.install", "Develop Plugin", { call: "plugin.install --enable", given: { enable: "true" }, category: "Plugin", noPalette: true, args: [arg("ref", { description: "name[@version], owner/repo[@vX.Y.Z], or /absolute/folder" }), arg("enable", { type: "bool", required: false })] }),
  cmd("theme.set", "Set Theme", { category: "Appearance", args: [arg("theme", { type: "enum", enumValues: ["catppuccin-mocha", "github-dark", "nord"], defaultValue: "nord" })] }),
];

const palette = () => screen.queryByTestId("palette");
const row = (name: string) => palette()?.querySelector<HTMLElement>(`[data-command="${name}"]`) ?? null;
const input = () => within(palette() as HTMLElement).getByRole("combobox");

async function settle(n = 3) {
  for (let i = 0; i < n; i++) {
    await act(async () => {
      await new Promise((r) => setTimeout(r, 0));
    });
  }
}

async function openPalette(query = "") {
  act(() => {
    useUiStore.getState().openPalette(query);
  });
  await settle();
}

async function type(text: string) {
  fireEvent.change(input(), { target: { value: text } });
  await settle();
}

async function enter() {
  fireEvent.keyDown(input(), { key: "Enter" });
  await settle();
}

dropToasterTimers(); // before the file's hooks: the Toaster mounts on fake timers

beforeEach(() => {
  resetDaemon();
  seedWorld();
  listed.commands = COMMANDS;
  listed.contexts.length = 0;
  listed.held = null;
  useCommandsStore.setState({ commands: [], contextKey: "", loading: false, error: null });
  act(() => {
    useUiStore.getState().closePalette();
    useUiStore.getState().select(HOME);
  });
  render(
    <>
      <CommandPalette />
      <Toaster />
    </>,
  );
});

afterEach(() => {
  act(() => {
    dismissNotice();
    useUiStore.getState().closePalette();
  });
  resetLayout();
  cleanup();
});

describe("what the palette lists", () => {
  it("only commands startable in its context: thread.new by its picker with nothing selected, no terminal ones without a shell; keybindings shown", async () => {
    await openPalette();
    expect(listed.contexts.at(-1)).toMatchObject({ activeThreadId: "", activeTerminalId: "" });
    expect(row("thread.new")).not.toBeNull();
    expect(row("terminal.new")).toBeNull();
    expect(row("terminal.remove")).toBeNull();
    // Keybindings are shown.
    expect(row("thread.new")?.textContent).toContain("⌘N");
    act(() => {
      useUiStore.getState().closePalette();
    });
    await settle();
    expect(palette()).toBeNull();
  });

  it("with the keyboard in a thread's shell, the shell is the context's terminal: its commands listed, never a NoPalette verb", async () => {
    // s-1's shell in a tab linked to it, the tab focused.
    await seedLayout(layoutOf([space(pane("p-1", [tab("t-th", "thread", "s-1"), tab("t-sh", "terminal", "s-1", { params: { terminal: "t-s1-shell" } })], "t-sh"), "p-1")]));
    useTerminalsStore.setState({
      byId: { "t-s1-shell": { id: "t-s1-shell", argv: ["/bin/zsh"], cwd: CF, cols: 80, rows: 24, title: "", state: "running", exitCode: 0, startedAtMs: null, exitedAtMs: null, altScreen: false, liveCwd: "", foreground: "", lastCommand: "", labels: { kind: "shell", thread: "s-1", project: "repo-cf", worktree: CF } } },
      order: ["t-s1-shell"],
      loaded: true,
    });
    act(() => {
      useUiStore.getState().select({ kind: "thread", id: "s-1" });
    });
    await openPalette();
    expect(listed.contexts.at(-1)).toMatchObject({ activeThreadId: "s-1", activeTerminalId: "t-s1-shell" });
    expect(row("terminal.remove")).not.toBeNull();
    expect(row("thread.new")).not.toBeNull();
    expect(row("terminal.detach-companion")).toBeNull();
  });
});

describe("a command's rows", () => {
  const args = [arg("edge", { type: "enum", required: false, enumValues: ["left", "right"] })];
  const row0 = (title: string, given: Record<string, string>, asks: string[] = [], keybindings: string[] = []) =>
    cmd("x.go", title, { call: `x.go ${Object.values(given).join(" ")}`, given, asks, args, keybindings });

  it("list by title, chord and call; one runs with what it gives, one that asks starts from its own", async () => {
    listed.commands = [cmd("x.go", "Go", { args, asks: [], noPalette: true }), row0("Go Left", { edge: "left" }, [], ["cmd+alt+l"]), row0("Go to an Edge", { edge: "right" }, ["edge"])];
    await openPalette();
    expect(row("x.go")).toBeNull();
    expect(row("x.go left")?.textContent).toBe("Go Leftx.go left⌥⌘L");
    await type("go left");
    await enter();
    expect(invocationsOf("x.go").map((i) => i.args)).toEqual([{ edge: "left" }]);

    await openPalette();
    await type("go to an edge");
    await enter();
    const options = within(palette() as HTMLElement).getAllByRole("option");
    expect(options.find((o) => o.getAttribute("aria-selected") === "true")?.textContent).toBe("rightdefault");
    fireEvent.click(options[0] as HTMLElement);
    await settle();
    expect(invocationsOf("x.go").at(-1)?.args).toEqual({ edge: "left" });
  });
});

describe("arg prompts", () => {
  it("required args are asked inline, then the command runs in the context the palette opened in; enum args list their values, the default highlighted", async () => {
    act(() => {
      useUiStore.getState().select({ kind: "thread", id: "s-4" });
    });
    await openPalette();
    await type("create worktree");
    await enter();
    expect(palette()?.dataset.mode).toBe("args");
    await type("feat/palette");
    await enter();
    expect(palette()).toBeNull();
    const made = lastInvocation("worktree.create");
    expect(made?.args).toEqual({ branch: "feat/palette" });
    expect(made?.context.activeWorktreePath).toBe(FEAT);

    await openPalette();
    await type("set theme");
    await enter();
    const options = within(palette() as HTMLElement).getAllByRole("option");
    expect(options.map((o) => o.textContent)).toEqual(["catppuccin-mocha", "github-dark", "norddefault"]);
    expect(options.find((o) => o.getAttribute("aria-selected") === "true")?.textContent).toBe("norddefault");
    fireEvent.click(options[0] as HTMLElement);
    await settle();
    expect(palette()).toBeNull();
    expect(invocationsOf("theme.set").map((i) => i.args)).toEqual([{ theme: "catppuccin-mocha" }]);
  });
});

describe("commands that need something to act on", () => {
  const optional = (name: string, o: Partial<ArgSpecView> = {}) => arg(name, { required: false, ...o });
  const LAYOUT = [
    cmd("space.focus", "Switch Space", { category: "Layout", args: [optional("space"), optional("index", { type: "int" }), optional("focus", { type: "bool" })] }),
    cmd("space.remove", "Remove Space", { category: "Layout", args: [optional("space"), optional("to"), optional("archive", { type: "bool" })] }),
    {
      ...cmd("tab.move", "Split Pane", { category: "Layout", args: [optional("tab"), optional("edge", { type: "enum", enumValues: ["left", "right", "top", "bottom"] })] }),
      call: "tab.move --edge right",
      given: { edge: "right" },
      asks: ["edge"],
    },
    cmd("theme.delete", "Delete Theme", { category: "Appearance", args: [optional("theme"), optional("file")] }),
  ];
  const ocean = () => {
    const src = themeById.get("catppuccin-mocha");
    if (!src) throw new Error("catppuccin-mocha");
    return { id: "ocean-dusk", name: "Ocean Dusk", scheme: src.scheme, source: "", base: src.base, from: "catppuccin-mocha", createdBy: "", path: "/h/themes/ocean-dusk.json" };
  };
  /** Spaces Main (current, one pane with `tabs` tabs), Work and Work again (one name, two spaces). */
  const threeSpaces = (tabs = 1) =>
    layoutOf([
      space(pane("p-1", Array.from({ length: tabs }, (_, i) => tab(`t-${String(i)}`, "projects"))), "p-1"),
      space(null, "", { id: "sp-b", name: "Work" }),
      space(null, "", { id: "sp-c", name: "Work" }),
    ]);

  beforeEach(() => {
    listed.commands = [...COMMANDS, ...LAYOUT];
  });

  afterEach(() => {
    setUserThemes([], false);
  });

  it("Switch Space asks which space: the others by name with their bar place; typing filters; Enter sends the space's id", async () => {
    await seedLayout(threeSpaces());
    await openPalette();
    expect(row("space.focus")?.querySelector('[aria-label="asks for input"]')).not.toBeNull();
    await type("switch space");
    await enter();
    expect(palette()?.dataset.mode).toBe("args");
    const options = within(palette() as HTMLElement).getAllByRole("option");
    expect(options.map((o) => o.textContent)).toEqual(["Work2", "Work3"]);
    await type("wor");
    expect(within(palette() as HTMLElement).getAllByRole("option")).toHaveLength(2);
    fireEvent.keyDown(input(), { key: "ArrowDown" });
    await enter();
    expect(palette()).toBeNull();
    expect(invocationsOf("space.focus").map((i) => i.args)).toEqual([{ space: "sp-c" }]);
  });

  it("with one space, neither Switch Space nor Remove Space is listed; with more, Remove Space is", async () => {
    await seedLayout(layoutOf([space(pane("p-1", [tab("t-0", "projects"), tab("t-1", "prs")]), "p-1")]));
    await openPalette();
    expect(row("space.focus")).toBeNull();
    expect(row("space.remove")).toBeNull();
    expect(row("tab.move --edge right")).not.toBeNull();
    act(() => {
      useUiStore.getState().closePalette();
    });
    await settle();
    await seedLayout(threeSpaces(2));
    await openPalette();
    expect(row("space.focus")).not.toBeNull();
    expect(row("space.remove")).not.toBeNull();
  });

  it("Split Pane only when the focused pane has a tab to split off", async () => {
    await seedLayout(threeSpaces(1));
    await openPalette();
    expect(row("tab.move --edge right")).toBeNull();
    act(() => {
      useUiStore.getState().closePalette();
    });
    await settle();
    await seedLayout(threeSpaces(2));
    await openPalette();
    expect(row("tab.move --edge right")).not.toBeNull();
  });

  it("Delete Theme asks which of the user's themes and sends its id; not listed with none", async () => {
    await openPalette();
    expect(row("theme.delete")).toBeNull();
    act(() => {
      useUiStore.getState().closePalette();
    });
    await settle();
    setUserThemes([ocean()], false);
    await openPalette();
    await type("delete theme");
    await enter();
    const options = within(palette() as HTMLElement).getAllByRole("option");
    expect(options.map((o) => o.textContent)).toEqual(["Ocean Duskdark"]);
    await enter();
    expect(invocationsOf("theme.delete").map((i) => i.args)).toEqual([{ theme: "ocean-dusk" }]);
  });
});

describe("a pick while the palette closes (its exit animation keeps it on screen)", () => {
  /** Two Enters before React draws the close: the second lands on the closing palette. */
  function doubleEnter(): void {
    const field = input();
    act(() => {
      fireEvent.keyDown(field, { key: "Enter" });
      fireEvent.keyDown(field, { key: "Enter" });
    });
  }

  it("a double Enter on a command runs it once", async () => {
    await openPalette();
    await type("refresh project");
    doubleEnter();
    await settle();
    expect(invocationsOf("git.fetch")).toHaveLength(1);
  });

  it("a double Enter on an arg prompt's choice runs the command once", async () => {
    await openPalette();
    await type("set theme");
    await enter();
    expect(palette()?.dataset.mode).toBe("args");
    doubleEnter();
    await settle();
    expect(invocationsOf("theme.set").map((i) => i.args)).toEqual([{ theme: "nord" }]);
  });

  it("a double click on a choice runs the command once", async () => {
    await openPalette();
    await type("set theme");
    await enter();
    const option = within(palette() as HTMLElement).getAllByRole("option")[0] as HTMLElement;
    act(() => {
      fireEvent.click(option);
      fireEvent.click(option);
    });
    await settle();
    expect(invocationsOf("theme.set")).toHaveLength(1);
  });

  it("a pick that reopens the palette (palette.open) leaves the new opening free to pick", async () => {
    listed.commands = [...COMMANDS, cmd("palette.open", "Command Palette")];
    await openPalette();
    await type("command palette");
    await enter();
    expect(palette()).not.toBeNull();
    expect(useUiStore.getState().palette.open).toBe(true);
    await type("refresh project");
    await enter();
    expect(invocationsOf("git.fetch")).toHaveLength(1);
  });

  it("a command with an arg prompt still takes the second Enter: the prompt's", async () => {
    await openPalette();
    await type("create worktree");
    await enter();
    expect(palette()?.dataset.mode).toBe("args");
    await type("feat/twice");
    await enter();
    expect(invocationsOf("worktree.create").map((i) => i.args)).toEqual([{ branch: "feat/twice" }]);
  });
});

describe("opened on a command", () => {
  it("a NoPalette row a button names is asked for its args and runs, though the list never shows it", async () => {
    await openPalette();
    expect(row("plugin.install")).toBeNull();
    act(() => {
      useUiStore.getState().closePalette();
    });
    await settle();

    // The Plugins page's "Add a dev plugin".
    act(() => {
      useUiStore.getState().openPalette("", "plugin.install --enable");
    });
    await settle();
    expect(palette()?.dataset.mode).toBe("args");
    // The folder is asked for as a path, though the command's ref also takes a registry's name.
    expect(input().getAttribute("placeholder")).toBe("The plugin's folder");
    await type("~/src/my-plugin");
    await enter();
    expect(palette()).toBeNull();
    expect(invocationsOf("plugin.install").map((i) => i.args)).toEqual([{ ref: "~/src/my-plugin", enable: "true" }]);
  });

  it("a command that cannot start in the context is not opened into: the list shows instead", async () => {
    // No terminal in the context: a terminal command is unavailable.
    listed.commands = [...COMMANDS, cmd("terminal.resize", "Resize Terminal", { category: "Terminal", noPalette: true, args: [arg("cols")] })];
    act(() => {
      useUiStore.getState().openPalette("", "terminal.resize");
    });
    await settle();
    expect(palette()?.dataset.mode).not.toBe("args");
    expect(row("thread.new")).not.toBeNull();
  });
});

// A child thread's Rename opens the palette on thread.rename, whose prompt comes with the
// daemon's list for that thread: the keyboard is in the palette before it.
describe("typing before a named command's prompt is there", () => {
  const openHeld = async () => {
    let release = () => {};
    listed.held = new Promise((done) => {
      release = done;
    });
    act(() => {
      useUiStore.getState().openPalette("", "worktree.create", getUiContext());
    });
    await settle();
    expect(palette()?.dataset.mode).toBe("commands");
    return async () => {
      release();
      await settle();
    };
  };

  it("what was typed stays, as the start of the answer", async () => {
    const release = await openHeld();
    await type("Chi");
    await release();
    expect(palette()?.dataset.mode).toBe("args");
    expect(input()).toHaveProperty("value", "Chi");
    expect(document.activeElement).toBe(input());
    await type("Child renamed");
    await enter();
    expect(invocationsOf("worktree.create").map((i) => i.args)).toEqual([{ branch: "Child renamed" }]);
  });

  it("an answer typed and entered whole is sent once the prompt is there; its first digit is no pull request number", async () => {
    const release = await openHeld();
    await type("3");
    expect(useUiStore.getState().palette.page).toBe("commands");
    await type("3 fixes");
    await enter();
    expect(invocationsOf("worktree.create")).toEqual([]);
    await release();
    await waitFor(() => {
      expect(invocationsOf("worktree.create").map((i) => i.args)).toEqual([{ branch: "3 fixes" }]);
    });
    expect(palette()).toBeNull();
  });
});

describe("the openPalette and notify intents", () => {
  it("notify toasts its title and body; openPalette opens the palette on its query", async () => {
    act(() => {
      applyIntent({ kind: "notify", level: "warning", title: "Disk almost full", body: "3% left" });
    });
    await waitFor(() => {
      expect(screen.getByText("Disk almost full")).toBeTruthy();
    });
    expect(screen.getByText("3% left")).toBeTruthy();
    act(() => {
      applyIntent({ kind: "openPalette", query: "refresh" });
    });
    await settle();
    expect((input() as HTMLInputElement).value).toBe("refresh");
    expect(row("git.fetch")).not.toBeNull();
  });
});
