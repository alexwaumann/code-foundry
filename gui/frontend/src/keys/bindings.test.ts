import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { CommandView } from "@/api/command";
import type { ThreadView } from "@/api/threads";
import { useCommandsStore } from "@/stores/commands";
import { contextKey, getUiContext } from "@/stores/context";
import { registerFileFindHost, useFileFindStore, type FileFindHost } from "@/stores/fileFind";
import { registerPageFindHost, usePageFindStore } from "@/stores/pageFind";
import { registerTerminalFindHost, useTerminalFindStore } from "@/stores/terminalFind";
import { useThreadFindStore } from "@/stores/threadFind";
import { useSubagentViewStore } from "@/stores/subagentView";
import { useShellSidebarStore } from "@/stores/shellSidebar";
import { useThreadsStore } from "@/stores/threads";
import { HOME, takePaletteRestore, useUiStore } from "@/stores/ui";
import { useViewsStore } from "@/stores/views";
import { openNeedsPopup, resetNeeds, useNeedsStore } from "@/stores/needs";
import { setShellMode } from "@/stores/shellView";
import { EMBER_THREAD, putEmberThread, setEmberEnabled } from "@/test/emberBoard";
import { chordFires, commandBindings, handleKeyDown, inPalette, installKeybindings, isGlobalChord, nextAttention, startCommandNamed } from "./bindings";
import { openRunInPicker } from "@/stores/movePicker";
import { MOVE_PICK, NEXT_BACK, NEXT_DONE, NEXT_WAITING, SEARCH_TEXT, STOP_WAITING, UNSNOOZE } from "@/api/rowCalls";

const runCommandForResult = vi.hoisted(() => vi.fn(() => Promise.resolve(null)));
// The re-list a chord on a stale list waits for: a test sets what it lists.
const relist = vi.hoisted(() => ({ run: (): void => undefined }));
vi.mock("@/stores/commands", async (orig) => ({
  ...(await orig<typeof import("@/stores/commands")>()),
  runCommandForResult,
  refreshCommands: vi.fn(() => {
    relist.run();
    return Promise.resolve();
  }),
  whenListed: vi.fn(() => Promise.resolve()),
}));

function cmd(over: Partial<CommandView>): CommandView {
  return { name: "c", title: "C", description: "", category: "X", args: [], keybindings: [], available: true, ...over };
}

function thread(id: string, over: Partial<ThreadView> = {}): ThreadView {
  return {
    id,
    claudeSessionId: "",
    projectId: "",
    worktreePath: "/src/app",
    name: id,
    autoNamed: false,
    nameProvisional: false,
    naming: false,
    model: "",
    effort: "",
    state: "connected",
    status: "idle",
    statusReason: "",
    statusChangedAtMs: null,
    createdAtMs: 1,
    lastActivityAtMs: null,
    parentId: "",
    permissionMode: "",
    baseRef: "",
    createdWorktree: false,
    branch: "",
    projectIds: [],
    checkoutPaths: [],
    workspaceId: "",
    pendingWorktreePath: "",
    pendingMove: null,
    setup: null,
    pinned: false,
    archivedAtMs: null,
    snoozedUntilMs: null,
    savedAtMs: null,
    effortPending: false,
    linkedPullRequests: [],
    usage: [],
    costUsd: 0,
    unpriced: false,
    agentRuns: [],
    contextTokens: 0,
    contextWindow: 0,
    cacheExpiresAtMs: null,
    contextRereadUsd: 0,
    agentsRunning: 0,
    backgroundAgentsRunning: 0,
    backgroundShellsRunning: 0,
    busyTool: "",
    backgroundShells: [],
    backgroundWakePending: false,
    retry: null,
    createdBy: "",
    createdByName: "",
    brief: "",
    labels: [],
    report: null,
    budgetUsd: 0,
    ...over,
  };
}

function press(target: Element, init: KeyboardEventInit): KeyboardEvent {
  const e = new KeyboardEvent("keydown", { bubbles: true, cancelable: true, ...init });
  target.dispatchEvent(e);
  return e;
}

/**
 * The File tab's editor as the document has it: a contenteditable in a shadow root, whose
 * host is all `e.target` shows a listener outside it.
 */
function codeEditor(): { host: HTMLElement; content: HTMLElement; find: HTMLInputElement } {
  const wrap = document.createElement("div");
  wrap.setAttribute("data-code-editor", "");
  const host = document.createElement("div");
  wrap.append(host);
  const root = host.attachShadow({ mode: "open" });
  const content = document.createElement("div");
  content.contentEditable = "true";
  content.setAttribute("contenteditable", "true");
  const find = document.createElement("input");
  root.append(content, find);
  document.body.append(wrap);
  return { host, content, find };
}

describe("keys in the File tab's code editor", () => {
  const presses = (el: Element, key: string, code: string, mods: KeyboardEventInit = {}) => press(el, { key, code, composed: true, ...mods });
  let installed: () => void;
  let editor: ReturnType<typeof codeEditor>;

  beforeEach(() => {
    installed = installKeybindings();
    editor = codeEditor();
    useCommandsStore.setState({
      commands: [
        cmd({ name: "thread.find", keybindings: ["cmd+f"] }),
        cmd({ name: "thread.find.next", keybindings: ["cmd+g"] }),
        cmd({ name: "view.back", keybindings: ["cmd+["] }),
        cmd({ name: "help.open", keybindings: ["cmd+/"] }),
        cmd({ name: "file.write", keybindings: ["cmd+s"] }),
        cmd({ name: "x.open", keybindings: ["cmd+j"] }),
        cmd({ name: "x.bare", keybindings: ["f"] }),
      ],
      contextKey: contextKey(getUiContext()),
    });
    runCommandForResult.mockClear();
  });

  afterEach(() => {
    installed();
    document.body.replaceChildren();
    useCommandsStore.setState({ commands: [] });
  });

  it.each([
    ["cmd+F, the editor's find", "f", "KeyF"],
    ["cmd+G, its find again", "g", "KeyG"],
    ["cmd+[, its outdent", "[", "BracketLeft"],
    ["cmd+/, its comment toggle", "/", "Slash"],
    ["cmd+A, its select all", "a", "KeyA"],
    ["cmd+Z, its undo", "z", "KeyZ"],
    ["cmd+V, its paste", "v", "KeyV"],
  ])("%s stays with it", (_name, key, code) => {
    const e = presses(editor.content, key, code, { metaKey: true });
    expect(e.defaultPrevented).toBe(false);
    expect(runCommandForResult).not.toHaveBeenCalled();
  });

  it("a bare key is text, even one a command binds", () => {
    const e = presses(editor.content, "f", "KeyF");
    expect(e.defaultPrevented).toBe(false);
    expect(runCommandForResult).not.toHaveBeenCalled();
  });

  it("F2 and Escape are the editor's too", () => {
    expect(presses(editor.content, "F2", "F2").defaultPrevented).toBe(false);
    expect(presses(editor.content, "Escape", "Escape").defaultPrevented).toBe(false);
  });

  it("a chord bound to a command goes through, as in a thread's prompt", () => {
    const e = presses(editor.content, "j", "KeyJ", { metaKey: true });
    expect(e.defaultPrevented).toBe(true);
    expect(runCommandForResult).toHaveBeenCalledWith("x.open", {}, expect.anything());
  });

  it("cmd+S is handled there, and never asks the daemon: the window saves", () => {
    const e = presses(editor.content, "s", "KeyS", { metaKey: true });
    expect(e.defaultPrevented).toBe(true);
    expect(runCommandForResult).not.toHaveBeenCalled();
  });

  it("cmd+S in a thread's prompt is the prompt's: its history picker's scope, not a save", () => {
    const prompt = document.createElement("div");
    prompt.setAttribute("data-chord-yield", "");
    prompt.setAttribute("contenteditable", "true");
    document.body.append(prompt);
    expect(press(prompt, { key: "s", code: "KeyS", metaKey: true }).defaultPrevented).toBe(false);
    expect(press(prompt, { key: "j", code: "KeyJ", metaKey: true }).defaultPrevented).toBe(true);
  });

  it("its find field is the same", () => {
    expect(presses(editor.find, "f", "KeyF", { metaKey: true }).defaultPrevented).toBe(false);
    expect(presses(editor.find, "s", "KeyS", { metaKey: true }).defaultPrevented).toBe(true);
  });

  it("outside the editor, cmd+F is still the app's", () => {
    expect(press(document.body, { key: "f", code: "KeyF", metaKey: true }).defaultPrevented).toBe(true);
  });
});

describe("file.write in the palette", () => {
  it("is listed only over a tab that is editing", () => {
    expect(inPalette(cmd({ name: "file.write" }))).toBe(false);
  });
});

describe("a command's rows", () => {
  const rows = [
    cmd({ name: "x.go", title: "Go", asks: [] }),
    cmd({ name: "x.go", call: "x.go left", given: { direction: "left" }, title: "Go Left", asks: [], keybindings: ["cmd+alt+l"] }),
    cmd({ name: "x.go", call: "x.go --edge right", given: { edge: "right" }, title: "Go to an Edge", asks: ["edge"], keybindings: ["cmd+alt+e"], args: [{ name: "edge", type: "enum", required: false, description: "", enumValues: ["left", "right"], defaultValue: "" }] }),
  ];
  const press = (key: string, code: string) => {
    window.dispatchEvent(new KeyboardEvent("keydown", { key, code, metaKey: true, altKey: true, bubbles: true, cancelable: true }));
  };
  beforeEach(() => {
    runCommandForResult.mockClear();
    useCommandsStore.setState({ commands: rows, contextKey: contextKey(getUiContext()) });
  });
  afterEach(() => {
    useUiStore.getState().closePalette();
  });

  it("each runs on its own chord with the args it gives", () => {
    const off = installKeybindings();
    press("l", "KeyL");
    off();
    expect(runCommandForResult.mock.calls.map((c: unknown[]) => c.slice(0, 2))).toEqual([["x.go", { direction: "left" }]]);
  });

  it("one that asks opens the palette on it", () => {
    const off = installKeybindings();
    press("e", "KeyE");
    off();
    expect(runCommandForResult).not.toHaveBeenCalled();
    expect(useUiStore.getState().palette).toMatchObject({ open: true, commandName: "x.go --edge right" });
  });

  it("starts by its call", () => {
    expect(startCommandNamed("x.go left")).toBe(true);
    expect(startCommandNamed("x.go up")).toBe(false);
    expect(runCommandForResult).toHaveBeenCalledTimes(1);
  });
});

describe("commandBindings", () => {
  it("binds only available commands, first binding wins, chords normalized", () => {
    const map = commandBindings([
      cmd({ name: "a", keybindings: ["Shift+Cmd+N"] }),
      cmd({ name: "b", keybindings: ["cmd+shift+n", "cmd+j"] }),
      cmd({ name: "c", keybindings: ["cmd+x"], available: false }),
    ]);
    expect(map.get("cmd+shift+n")?.name).toBe("a");
    expect(map.get("cmd+j")?.name).toBe("b");
    expect(map.has("cmd+x")).toBe(false);
  });

  it("a subagent view unbinds the commands it disables at once, and leaving it binds them again (same command list)", () => {
    const commands = [cmd({ name: "thread.rename", keybindings: ["cmd+r"] })];
    expect(commandBindings(commands).get("cmd+r")?.name).toBe("thread.rename");
    useSubagentViewStore.setState({ viewing: { threadId: "s-1", runId: "r-1" } });
    try {
      expect(commandBindings(commands).has("cmd+r")).toBe(false);
    } finally {
      useSubagentViewStore.setState({ viewing: null });
    }
    expect(commandBindings(commands).get("cmd+r")?.name).toBe("thread.rename");
  });
});

describe("handleKeyDown precedence", () => {
  let terminal: HTMLElement;
  let outside: HTMLElement;
  let input: HTMLInputElement;

  beforeEach(() => {
    document.body.innerHTML = '<div data-terminal-host><textarea id="xt"></textarea></div><div id="out" tabindex="0"></div><input id="in" />';
    terminal = document.getElementById("xt") as HTMLElement;
    outside = document.getElementById("out") as HTMLElement;
    input = document.getElementById("in") as HTMLInputElement;
    window.addEventListener("keydown", handleKeyDown, { capture: true });
    useUiStore.setState({ palette: { open: false, query: "", commandName: null, page: "commands", returnTo: "content" }, sidebarExpanded: true });
    useCommandsStore.setState({
      commands: [
        cmd({ name: "terminal.new", keybindings: ["cmd+t"] }),
        cmd({ name: "terminal.clear", keybindings: ["ctrl+l"] }),
        cmd({ name: "edit.copy", keybindings: ["cmd+c"] }),
        cmd({ name: "thread.new", keybindings: ["cmd+n"], available: false, args: [{ name: "model", type: "enum", required: true, description: "", enumValues: ["opus"], defaultValue: "" }] }),
        cmd({ name: "worktree.create", keybindings: ["cmd+alt+n"], args: [{ name: "branch", type: "string", required: true, description: "", enumValues: [], defaultValue: "" }] }),
        cmd({ name: "thread.rename", keybindings: ["cmd+r"], args: [{ name: "name", type: "string", required: true, description: "", enumValues: [], defaultValue: "" }] }),
      ],
    });
    useThreadsStore.setState({ byId: {}, order: [] });
    useUiStore.setState({ selection: { kind: "none" }, renamingThreadId: null, workingCollapsed: false });
    // The list is for the current context.
    useCommandsStore.setState({ contextKey: contextKey(getUiContext()) });
    relist.run = () => undefined;
    runCommandForResult.mockClear();
    // The window draws its layout: the key table's verbs (cmd+t) are presented (shell/keyPresenters.ts).
    setShellMode("shell");
  });

  afterEach(() => {
    window.removeEventListener("keydown", handleKeyDown, { capture: true });
    setShellMode("waiting");
  });

  it("global chords win even inside the terminal", () => {
    const e = press(terminal, { key: "k", code: "KeyK", metaKey: true });
    expect(e.defaultPrevented).toBe(true);
    expect(useUiStore.getState().palette.open).toBe(true);
    expect(isGlobalChord("cmd+b")).toBe(true);
    // cmd+shift+a is no view action: it is thread.archive's chord, a command's.
    expect(isGlobalChord("cmd+shift+a")).toBe(false);
  });

  it("cmd+k closing the palette hands the keyboard back to what had it, as Escape does", () => {
    useUiStore.setState({ focus: "content" });
    outside.focus();
    press(outside, { key: "k", code: "KeyK", metaKey: true });
    expect(useUiStore.getState().palette.open).toBe(true);
    const seq = useUiStore.getState().contentFocusSeq;
    press(outside, { key: "k", code: "KeyK", metaKey: true });
    expect(useUiStore.getState().palette.open).toBe(false);
    expect(takePaletteRestore()).toBe(outside);
    expect(useUiStore.getState().contentFocusSeq).toBe(seq);
  });

  it("cmd+k closing the palette: when what had the keyboard is gone, its region takes it", () => {
    useUiStore.setState({ focus: "content" });
    const gone = document.createElement("button");
    document.body.append(gone);
    gone.focus();
    press(gone, { key: "k", code: "KeyK", metaKey: true });
    gone.remove();
    const seq = useUiStore.getState().contentFocusSeq;
    press(outside, { key: "k", code: "KeyK", metaKey: true });
    expect(useUiStore.getState().palette.open).toBe(false);
    expect(takePaletteRestore()).toBeNull();
    expect(useUiStore.getState().contentFocusSeq).toBe(seq + 1);
  });

  it("cmd+shift+p is no longer the palette's: cmd+k is its only chord", () => {
    expect(isGlobalChord("cmd+k")).toBe(true);
    expect(isGlobalChord("cmd+shift+p")).toBe(false);
    const e = press(terminal, { key: "p", code: "KeyP", metaKey: true, shiftKey: true });
    expect(useUiStore.getState().palette.open).toBe(false);
    // Nothing binds it in this list, so the terminal keeps it.
    expect(e.defaultPrevented).toBe(false);
  });

  it.each<[string, KeyboardEventInit & { key: string }, boolean]>([
    ["cmd chord bound to a command runs from the terminal", { key: "t", code: "KeyT", metaKey: true }, true],
    ["non-cmd command chord goes to the PTY", { key: "l", code: "KeyL", ctrlKey: true }, false],
    ["clipboard chord stays with the terminal even if bound", { key: "c", code: "KeyC", metaKey: true }, false],
    ["unbound cmd chord goes to the terminal", { key: "j", code: "KeyJ", metaKey: true }, false],
  ])("terminal focus: %s", (_name, init, runs) => {
    const e = press(terminal, init);
    expect(e.defaultPrevented).toBe(runs);
    expect(runCommandForResult).toHaveBeenCalledTimes(runs ? 1 : 0);
    expect(isGlobalChord(init.metaKey ? `cmd+${init.key}` : `ctrl+${init.key}`)).toBe(runs);
  });

  it.each<[string, KeyboardEventInit & { key: string }, boolean]>([
    ["a cmd chord bound to a command runs from the thread prompt", { key: "t", code: "KeyT", metaKey: true }, true],
    ["an editing chord stays with the prompt", { key: "c", code: "KeyC", metaKey: true }, false],
    ["a plain key stays with the prompt", { key: "t", code: "KeyT" }, false],
  ])("thread prompt focus ([data-chord-yield]): %s", (_name, init, runs) => {
    document.body.insertAdjacentHTML("beforeend", '<div data-chord-yield><div id="pr" contenteditable="true"></div></div>');
    const prompt = document.getElementById("pr") as HTMLElement;
    const e = press(prompt, init);
    expect(e.defaultPrevented).toBe(runs);
    expect(runCommandForResult).toHaveBeenCalledTimes(runs ? 1 : 0);
    // A text field outside a prompt keeps every chord.
    runCommandForResult.mockClear();
    expect(press(input, init).defaultPrevented).toBe(false);
    expect(runCommandForResult).not.toHaveBeenCalled();
  });

  it("thread prompt focus: an unbound cmd chord on a list for an older context stays with the prompt (cmd+backspace)", () => {
    document.body.insertAdjacentHTML("beforeend", '<div data-chord-yield><div id="pr" contenteditable="true"></div></div>');
    useCommandsStore.setState({ contextKey: "older" });
    const e = press(document.getElementById("pr") as HTMLElement, { key: "Backspace", code: "Backspace", metaKey: true });
    expect(e.defaultPrevented).toBe(false);
    expect(runCommandForResult).not.toHaveBeenCalled();
  });

  it("thread prompt focus: a declared cmd chord on a list for an older context waits for the re-list (cmd+t right after selecting a thread)", async () => {
    document.body.insertAdjacentHTML("beforeend", '<div data-chord-yield><div id="pr" contenteditable="true"></div></div>');
    const commands = useCommandsStore.getState().commands;
    useCommandsStore.setState({ commands: commands.map((c) => (c.name === "terminal.new" ? { ...c, available: false } : c)), contextKey: "older" });
    relist.run = () => {
      useCommandsStore.setState({ commands, contextKey: contextKey(getUiContext()) });
    };
    const e = press(document.getElementById("pr") as HTMLElement, { key: "t", code: "KeyT", metaKey: true });
    expect(e.defaultPrevented).toBe(true);
    await vi.waitFor(() => {
      expect(runCommandForResult).toHaveBeenCalledWith("terminal.new", { "no-thread": "true" }, expect.objectContaining({ quiet: true }));
    });
  });

  it.each<[string, string | null]>([
    ["before the first list", null],
    ["on a list for an older context", "older"],
  ])("%s a chord no command may bind goes on to what has it (a pull request's cmd+shift+c, cmd+c), and is not held for the list", (_name, key) => {
    useCommandsStore.setState({ commands: [], contextKey: key });
    document.body.insertAdjacentHTML("beforeend", '<button id="plain"></button>');
    const at = document.getElementById("plain") as HTMLElement;
    expect(press(at, { key: "C", code: "KeyC", metaKey: true, shiftKey: true }).defaultPrevented).toBe(false);
    expect(press(at, { key: "c", code: "KeyC", metaKey: true }).defaultPrevented).toBe(false);
    expect(press(at, { key: "t", code: "KeyT", metaKey: true }).defaultPrevented).toBe(true);
  });

  it("thread prompt focus before the first list: a cmd chord waits for it (cmd+t as the window opens on the composer); an editing chord does not", async () => {
    document.body.insertAdjacentHTML("beforeend", '<div data-chord-yield><div id="pr" contenteditable="true"></div></div>');
    const prompt = document.getElementById("pr") as HTMLElement;
    const commands = useCommandsStore.getState().commands;
    useCommandsStore.setState({ commands: [], contextKey: null });
    relist.run = () => {
      useCommandsStore.setState({ commands, contextKey: contextKey(getUiContext()) });
    };
    expect(press(prompt, { key: "Backspace", code: "Backspace", metaKey: true }).defaultPrevented).toBe(false);
    expect(useCommandsStore.getState().contextKey).toBeNull();
    const e = press(prompt, { key: "t", code: "KeyT", metaKey: true });
    expect(e.defaultPrevented).toBe(true);
    await vi.waitFor(() => {
      expect(runCommandForResult).toHaveBeenCalledWith("terminal.new", { "no-thread": "true" }, expect.objectContaining({ quiet: true }));
    });
  });

  it("terminal focus: a cmd chord on a list for an older context waits for the re-list (cmd+t right after focusing a shell)", async () => {
    const commands = useCommandsStore.getState().commands;
    useCommandsStore.setState({ commands: commands.map((c) => (c.name === "terminal.new" ? { ...c, available: false } : c)), contextKey: "older" });
    relist.run = () => {
      useCommandsStore.setState({ commands, contextKey: contextKey(getUiContext()) });
    };
    const e = press(terminal, { key: "t", code: "KeyT", metaKey: true });
    expect(e.defaultPrevented).toBe(true);
    await vi.waitFor(() => {
      expect(runCommandForResult).toHaveBeenCalledWith("terminal.new", { "no-thread": "true" }, expect.objectContaining({ quiet: true }));
    });
  });

  it("thread.rename's chord starts the inline rename instead of the palette", () => {
    useThreadsStore.setState({ byId: { s1: thread("s1") }, order: ["s1"] });
    useUiStore.setState({ selection: { kind: "thread", id: "s1" } });
    press(terminal, { key: "r", code: "KeyR", metaKey: true });
    expect(useUiStore.getState().renamingThreadId).toBe("s1");
    expect(useUiStore.getState().palette.open).toBe(false);
  });

  it("F2 renames the selected thread outside the sidebar's list", () => {
    useThreadsStore.setState({ byId: { s1: thread("s1") }, order: ["s1"] });
    useUiStore.setState({ selection: { kind: "thread", id: "s1" } });
    const e = press(outside, { key: "F2", code: "F2" });
    expect(e.defaultPrevented).toBe(true);
    expect(useUiStore.getState().renamingThreadId).toBe("s1");
  });

  it.each([
    ["the sidebar's list (the row under its cursor)", '<div role="listbox" tabindex="0" data-shell-list></div>'],
    ["a space tab", '<div role="tab" tabindex="0" data-testid="space-tab" data-space-id="sp-1"></div>'],
    ["an editable plugin row", '<div role="group" tabindex="0" aria-keyshortcuts="F2 Alt+ArrowUp Alt+ArrowDown"></div>'],
  ])("F2 on %s is that element's own: no rename of the selected thread", (_name, html) => {
    useThreadsStore.setState({ byId: { s1: thread("s1") }, order: ["s1"] });
    useUiStore.setState({ selection: { kind: "thread", id: "s1" } });
    document.body.insertAdjacentHTML("beforeend", html);
    const e = press(document.body.lastElementChild as HTMLElement, { key: "F2", code: "F2" });
    expect(e.defaultPrevented).toBe(false);
    expect(useUiStore.getState().renamingThreadId).toBeNull();
  });

  it("a command the user bound to f2 wins in the content pane; elsewhere the rename is the fallback", () => {
    useThreadsStore.setState({ byId: { s1: thread("s1") }, order: ["s1"] });
    useUiStore.setState({ selection: { kind: "thread", id: "s1" } });
    useCommandsStore.setState((s) => ({ commands: [...s.commands, cmd({ name: "user.thing", keybindings: ["f2"] })] }));
    document.body.insertAdjacentHTML("beforeend", '<div data-region="content"><div id="body" tabindex="0"></div></div>');
    press(document.getElementById("body") as HTMLElement, { key: "F2", code: "F2" });
    expect(runCommandForResult).toHaveBeenCalledWith("user.thing", {}, expect.anything());
    expect(useUiStore.getState().renamingThreadId).toBeNull();
    runCommandForResult.mockClear();
    press(outside, { key: "F2", code: "F2" });
    expect(runCommandForResult).not.toHaveBeenCalled();
    expect(useUiStore.getState().renamingThreadId).toBe("s1");
  });

  describe("cmd+shift+n (thread.next waiting) in the window shell: the popup of the next thread that needs the user", () => {
    beforeEach(() => {
      setShellMode("shell");
      resetNeeds();
      useCommandsStore.setState((s) => ({ commands: [...s.commands, cmd({ name: "thread.next", call: NEXT_WAITING, given: { among: "waiting" }, keybindings: ["cmd+shift+n"] })] }));
    });
    afterEach(() => {
      setShellMode("waiting");
      resetNeeds();
    });

    it("opens the popups in the Needs you order (most recent ask first), wrapping, and selects nothing", () => {
      useThreadsStore.setState({
        byId: {
          a: thread("a", { status: "attention", statusReason: "permission: Bash ls", statusChangedAtMs: 10 }),
          b: thread("b"),
          c: thread("c", { status: "attention", statusReason: "question: Which?", statusChangedAtMs: 20 }),
          d: thread("d", { status: "attention", statusReason: "finished", statusChangedAtMs: 30 }),
        },
        order: ["a", "b", "c", "d"],
      });
      const before = useUiStore.getState().selection;
      const jump = () => press(terminal, { key: "n", code: "KeyN", metaKey: true, shiftKey: true });
      const seen: (string | null)[] = [];
      for (let i = 0; i < 3; i++) {
        jump();
        seen.push(useNeedsStore.getState().popup);
      }
      // d finished a turn: Active's, not Needs you's.
      expect(seen).toEqual(["c", "a", "c"]);
      expect(useUiStore.getState().selection).toEqual(before);
    });

    it("from a popup opened on a line's request, goes on to the next thread's oldest", () => {
      useThreadsStore.setState({
        byId: {
          a: thread("a", { status: "attention", statusReason: "permission: Bash ls", statusChangedAtMs: 10 }),
          c: thread("c", { status: "attention", statusReason: "question: Which?", statusChangedAtMs: 20 }),
        },
        order: ["a", "c"],
      });
      openNeedsPopup("c", "sidebar:c#req-2", "req-2");
      press(terminal, { key: "n", code: "KeyN", metaKey: true, shiftKey: true });
      expect(useNeedsStore.getState()).toMatchObject({ popup: "a", popupRequest: null });
    });

    it("goes to Ember's chat first while Ember waits on the user, then the popups, and back to Ember", () => {
      setEmberEnabled(true);
      // A finished turn is Ember's "reply not seen yet": it counts for Ember (stores/ember.ts emberAttentionId).
      putEmberThread({ status: "attention", statusReason: "finished" }, [
        thread("a", { status: "attention", statusReason: "permission: Bash ls", statusChangedAtMs: 10 }),
        thread("c", { status: "attention", statusReason: "question: Which?", statusChangedAtMs: 20 }),
      ]);
      const jump = () => press(terminal, { key: "n", code: "KeyN", metaKey: true, shiftKey: true });
      jump();
      expect(useUiStore.getState().selection).toEqual({ kind: "thread", id: EMBER_THREAD });
      expect(useNeedsStore.getState().popup).toBeNull();
      jump();
      expect(useNeedsStore.getState().popup).toBe("c");
      jump();
      expect(useNeedsStore.getState().popup).toBe("a");
      jump();
      // Back to Ember: the popup closes and its chat is selected.
      expect(useNeedsStore.getState().popup).toBeNull();
      expect(useUiStore.getState().selection).toEqual({ kind: "thread", id: EMBER_THREAD });
      setEmberEnabled(false);
      jump();
      expect(useNeedsStore.getState().popup).toBe("c");
    });

    it("before the window's first draw it asks for the popup all the same", () => {
      setShellMode("waiting");
      useThreadsStore.setState({ byId: { a: thread("a", { status: "attention", statusReason: "permission: Bash ls", statusChangedAtMs: 10 }) }, order: ["a"] });
      press(terminal, { key: "n", code: "KeyN", metaKey: true, shiftKey: true });
      expect(useNeedsStore.getState().popup).toBe("a");
    });

    it("goes on from a focused text field (the popup's reason field), and not while the palette is open", () => {
      useThreadsStore.setState({
        byId: {
          a: thread("a", { status: "attention", statusReason: "permission: Bash ls", statusChangedAtMs: 10 }),
          c: thread("c", { status: "attention", statusReason: "question: Which?", statusChangedAtMs: 20 }),
        },
        order: ["a", "c"],
      });
      press(input, { key: "n", code: "KeyN", metaKey: true, shiftKey: true });
      expect(useNeedsStore.getState().popup).toBe("c");
      press(input, { key: "n", code: "KeyN", metaKey: true, shiftKey: true });
      expect(useNeedsStore.getState().popup).toBe("a");
      useUiStore.getState().openPalette();
      press(outside, { key: "n", code: "KeyN", metaKey: true, shiftKey: true });
      expect(useNeedsStore.getState().popup).toBe("a");
      useUiStore.getState().closePalette();
    });

    it("a rebound chord moves it: cmd+shift+n then does nothing", () => {
      useCommandsStore.setState((s) => ({ commands: s.commands.map((c) => (c.call === NEXT_WAITING ? { ...c, keybindings: ["cmd+alt+j"] } : c)) }));
      useThreadsStore.setState({ byId: { a: thread("a", { status: "attention", statusReason: "permission: Bash ls", statusChangedAtMs: 10 }) }, order: ["a"] });
      press(outside, { key: "n", code: "KeyN", metaKey: true, shiftKey: true });
      expect(useNeedsStore.getState().popup).toBeNull();
      press(outside, { key: "j", code: "KeyJ", metaKey: true, altKey: true });
      expect(useNeedsStore.getState().popup).toBe("a");
    });

    it("does nothing visible when no thread needs the user", () => {
      useThreadsStore.setState({ byId: { b: thread("b") }, order: ["b"] });
      const before = useUiStore.getState().selection;
      press(terminal, { key: "n", code: "KeyN", metaKey: true, shiftKey: true });
      expect(useNeedsStore.getState().popup).toBeNull();
      expect(useUiStore.getState().selection).toEqual(before);
      expect(nextAttention()).toBe(false);
    });
  });

  describe("cmd+shift+b (thread.next done) in the window shell: the unread thread that changed last", () => {
    beforeEach(() => {
      setShellMode("shell");
      useCommandsStore.setState((s) => ({ commands: [...s.commands, cmd({ name: "thread.next", call: NEXT_DONE, given: { among: "done" }, keybindings: ["cmd+shift+b"] })] }));
    });
    afterEach(() => {
      setShellMode("waiting");
    });

    it("opens it here, from a thread's prompt too, with no round trip; cmd+b still toggles the sidebar", () => {
      useThreadsStore.setState({
        byId: {
          a: thread("a", { status: "attention", statusReason: "finished", statusChangedAtMs: 10 }),
          b: thread("b", { status: "attention", statusReason: "permission: Bash ls", statusChangedAtMs: 30 }),
          c: thread("c", { status: "attention", statusReason: "finished", statusChangedAtMs: 20 }),
        },
        order: ["a", "b", "c"],
      });
      runCommandForResult.mockClear();
      press(terminal, { key: "b", code: "KeyB", metaKey: true, shiftKey: true });
      // c finished last; b is a blocked ask (Needs you's).
      expect(useUiStore.getState().selection).toEqual({ kind: "thread", id: "c" });
      expect(runCommandForResult).not.toHaveBeenCalledWith("thread.next", expect.anything(), expect.anything());
      const expanded = useUiStore.getState().sidebarExpanded;
      press(outside, { key: "b", code: "KeyB", metaKey: true });
      expect(useUiStore.getState().sidebarExpanded).toBe(!expanded);
      expect(useUiStore.getState().selection).toEqual({ kind: "thread", id: "c" });
    });

    it("does nothing when no thread is unread", () => {
      useThreadsStore.setState({ byId: { b: thread("b", { status: "attention", statusReason: "question: Which?" }) }, order: ["b"] });
      const before = useUiStore.getState().selection;
      press(outside, { key: "b", code: "KeyB", metaKey: true, shiftKey: true });
      expect(useUiStore.getState().selection).toEqual(before);
    });
  });

  describe("cmd+1..9 follow the sidebar's groups", () => {
    // Creation order a..f: the sidebar shows d (question) under Needs you, then f (pinned, busy),
    // b (interrupted), e (finished), c (idle), then under Working: a (busy) (lib/shellSections.ts).
    beforeEach(() => {
      useThreadsStore.setState({
        byId: {
          a: thread("a", { status: "busy" }),
          b: thread("b", { state: "disconnected", status: "error", statusReason: "interrupted" }),
          c: thread("c"),
          d: thread("d", { status: "attention", statusReason: "question: Which?" }),
          e: thread("e", { status: "attention", statusReason: "finished" }),
          f: thread("f", { status: "busy", pinned: true }),
        },
        order: ["a", "b", "c", "d", "e", "f"],
      });
    });
    const jumpTo = (n: number) => {
      press(outside, { key: String(n), code: `Digit${String(n)}`, metaKey: true });
      const sel = useUiStore.getState().selection;
      return sel.kind === "thread" ? sel.id : "";
    };

    it("expanded: Needs you, then pinned, errors, finished, idle, working", () => {
      expect([1, 2, 3, 4, 5, 6].map(jumpTo)).toEqual(["d", "f", "b", "e", "c", "a"]);
    });

    it("a stopped idle thread sorts with the idle ones; a starting one keeps a saved finished turn, or is Working once busy", () => {
      // An MCP check starts e without a message: it still waits on the user (never in Working).
      useThreadsStore.setState((s) => ({
        byId: { ...s.byId, c: thread("c", { state: "disconnected", status: "idle" }), e: thread("e", { state: "starting", status: "attention", statusReason: "finished" }) },
      }));
      expect([1, 2, 3, 4, 5, 6].map(jumpTo)).toEqual(["d", "f", "b", "e", "c", "a"]);
      // A message starts it: the daemon says busy at once.
      useThreadsStore.setState((s) => ({ byId: { ...s.byId, e: thread("e", { state: "starting", status: "busy", statusReason: "working" }) } }));
      expect([1, 2, 3, 4, 5, 6].map(jumpTo)).toEqual(["d", "f", "b", "c", "e", "a"]);
    });

    it("collapsed: the hidden Working rows are skipped (cmd+6 does nothing)", () => {
      useUiStore.setState({ workingCollapsed: true });
      expect([1, 2, 3, 4, 5].map(jumpTo)).toEqual(["d", "f", "b", "e", "c"]);
      expect(jumpTo(6)).toBe("c");
    });

    describe("Needs you and Active collapsed in the expanded list", () => {
      beforeEach(() => {
        useShellSidebarStore.setState({ needsCollapsed: true, activeCollapsed: true });
      });
      afterEach(() => {
        useShellSidebarStore.setState({ needsCollapsed: false, activeCollapsed: false });
        useUiStore.setState({ sidebarExpanded: true });
      });

      it("expanded: their rows are skipped, Working's is cmd+1", () => {
        expect(jumpTo(1)).toBe("a");
        expect(jumpTo(2)).toBe("a");
      });

      it("on the rail: every Needs you and Active icon counts (the rail opens every section), Working's card does not", () => {
        useUiStore.setState({ sidebarExpanded: false });
        expect([1, 2, 3, 4, 5].map(jumpTo)).toEqual(["d", "f", "b", "e", "c"]);
        expect(jumpTo(6)).toBe("c");
      });
    });

  });

  describe("cmd+shift+[ / cmd+shift+] step through the sidebar order", () => {
    // The same sidebar as cmd+1..9's: d, f, b, e, c, then under Working: a.
    beforeEach(() => {
      useCommandsStore.setState((s) => ({
        commands: [...s.commands, cmd({ name: "thread.next", call: NEXT_BACK, given: { back: "true" }, keybindings: ["cmd+shift+["] }), cmd({ name: "thread.next", keybindings: ["cmd+shift+]"] })],
      }));
      useThreadsStore.setState({
        byId: {
          a: thread("a", { status: "busy" }),
          b: thread("b", { state: "disconnected", status: "error", statusReason: "interrupted" }),
          c: thread("c"),
          d: thread("d", { status: "attention", statusReason: "question: Which?" }),
          e: thread("e", { status: "attention", statusReason: "finished" }),
          f: thread("f", { status: "busy", pinned: true }),
        },
        order: ["a", "b", "c", "d", "e", "f"],
      });
      useUiStore.setState({ selection: HOME });
    });
    const step = (by: 1 | -1, target: Element = outside) => {
      const e = by === 1 ? press(target, { key: "}", code: "BracketRight", metaKey: true, shiftKey: true }) : press(target, { key: "{", code: "BracketLeft", metaKey: true, shiftKey: true });
      expect(e.defaultPrevented).toBe(true);
      const sel = useUiStore.getState().selection;
      return sel.kind === "thread" ? sel.id : sel.kind;
    };

    it("next from HOME selects the first row, then walks down and wraps", () => {
      expect([1, 2, 3, 4, 5, 6, 7].map(() => step(1))).toEqual(["d", "f", "b", "e", "c", "a", "d"]);
      expect(runCommandForResult).not.toHaveBeenCalled();
    });

    it("previous from HOME selects the last row, then walks up and wraps", () => {
      expect([1, 2, 3, 4, 5, 6, 7].map(() => step(-1))).toEqual(["a", "c", "e", "b", "f", "d", "a"]);
    });

    it("rows of a collapsed section do not count; a thread in one starts like a page", () => {
      useUiStore.setState({ workingCollapsed: true, selection: { kind: "thread", id: "c" } });
      expect(step(1)).toBe("d");
      expect(step(-1)).toBe("c");
      useUiStore.setState({ selection: { kind: "thread", id: "a" } });
      expect(step(-1)).toBe("c");
    });

    it("a hidden thread selected starts from its creator's row, and is never a stop", () => {
      useThreadsStore.setState((s) => ({ byId: { ...s.byId, g: thread("g", { createdBy: "d" }) }, order: [...s.order, "g"] }));
      useUiStore.setState({ selection: { kind: "thread", id: "g" } });
      expect(step(1)).toBe("f");
      expect(step(-1)).toBe("d");
      expect(step(1)).toBe("f");
    });

    it("on the rail: its icons, every Needs you and Active one, and no Working row", () => {
      useShellSidebarStore.setState({ activeCollapsed: true });
      useUiStore.setState({ sidebarExpanded: false });
      try {
        expect([1, 2, 3, 4, 5, 6].map(() => step(1))).toEqual(["d", "f", "b", "e", "c", "d"]);
      } finally {
        useShellSidebarStore.setState({ activeCollapsed: false });
        useUiStore.setState({ sidebarExpanded: true });
      }
    });

    it("does nothing with no rows", () => {
      useThreadsStore.setState({ byId: {}, order: [] });
      expect(step(1)).toBe("compose");
      expect(step(-1)).toBe("compose");
    });

    it("works from a focused shell", () => {
      expect(step(1, terminal)).toBe("d");
      expect(step(1, terminal)).toBe("f");
    });

    it("a plain text field keeps them (only back and forward leave one)", () => {
      expect(press(input, { key: "}", code: "BracketRight", metaKey: true, shiftKey: true }).defaultPrevented).toBe(false);
      expect(useUiStore.getState().selection).toEqual(HOME);
    });
  });

  it("text fields consume command chords", () => {
    press(input, { key: "t", code: "KeyT", metaKey: true });
    expect(runCommandForResult).not.toHaveBeenCalled();
  });

  it.each<[string, string, KeyboardEventInit & { key: string }, boolean]>([
    ["view.back's cmd+[ leaves a text field (the settings search)", "cmd+[", { key: "[", code: "BracketLeft", metaKey: true }, true],
    ["view.forward's cmd+] leaves a text field", "cmd+]", { key: "]", code: "BracketRight", metaKey: true }, true],
    ["back rebound to cmd+arrowleft stays with the field (line start)", "cmd+arrowleft", { key: "ArrowLeft", code: "ArrowLeft", metaKey: true }, false],
    ["back rebound to alt+[ stays with the field (no cmd)", "alt+[", { key: "[", code: "BracketLeft", altKey: true }, false],
  ])("%s", (_name, chord, init, leaves) => {
    useCommandsStore.setState((s) => ({ commands: [...s.commands, cmd({ name: chord === "cmd+]" ? "view.forward" : "view.back", keybindings: [chord] })] }));
    useUiStore.setState({ selection: { kind: "view", name: "projects" } });
    const e = press(input, init);
    expect(e.defaultPrevented).toBe(leaves);
    expect(runCommandForResult).not.toHaveBeenCalled();
  });

  it("settings.open's cmd+, leaves a text field: the sheet's toggle closes it from its own search", () => {
    useCommandsStore.setState((s) => ({ commands: [...s.commands, cmd({ name: "settings.open", keybindings: ["cmd+,"] })] }));
    useViewsStore.setState({ settingsOpen: true, themesOpen: false, usageOpen: false });
    const e = press(input, { key: ",", code: "Comma", metaKey: true });
    expect(e.defaultPrevented).toBe(true);
    expect(useViewsStore.getState().settingsOpen).toBe(false);
    expect(runCommandForResult).not.toHaveBeenCalled();
  });

  it("thread.goto --text's cmd+shift+f leaves a text field (a find bar, a settings search) and opens the Find dialog", async () => {
    useCommandsStore.setState((s) => ({ commands: [...s.commands, cmd({ name: "thread.goto", call: SEARCH_TEXT, given: { text: "true" }, keybindings: ["cmd+shift+f"] })] }));
    input.focus();
    const e = press(input, { key: "f", code: "KeyF", metaKey: true, shiftKey: true });
    expect(e.defaultPrevented).toBe(true);
    await Promise.resolve();
    expect(useUiStore.getState().palette).toMatchObject({ open: true, page: "search" });
    expect(runCommandForResult).not.toHaveBeenCalled();
  });

  it("view.back's chord does not leave the palette's input", () => {
    useCommandsStore.setState((s) => ({ commands: [...s.commands, cmd({ name: "view.back", keybindings: ["cmd+["] })] }));
    useUiStore.setState({ palette: { open: true, query: "", commandName: null, page: "commands", returnTo: "content" }, selection: { kind: "view", name: "projects" } });
    expect(press(input, { key: "[", code: "BracketLeft", metaKey: true }).defaultPrevented).toBe(false);
    expect(useUiStore.getState().selection).toEqual({ kind: "view", name: "projects" });
  });

  it("command chords run outside the terminal", () => {
    const e = press(outside, { key: "t", code: "KeyT", metaKey: true });
    expect(e.defaultPrevented).toBe(true);
    // The key table's cmd+t (shell/keyPresenters.ts): with no thread, a free terminal. Quiet: the new tab is the feedback.
    expect(runCommandForResult).toHaveBeenCalledWith("terminal.new", { "no-thread": "true" }, expect.objectContaining({ quiet: true }));
  });

  it("cmd+t runs where the daemon lists terminal.new unavailable (no thread, no checkout): a free terminal", () => {
    useCommandsStore.setState((s) => ({ commands: s.commands.map((c) => (c.name === "terminal.new" ? { ...c, available: false } : c)) }));
    const e = press(outside, { key: "t", code: "KeyT", metaKey: true });
    expect(e.defaultPrevented).toBe(true);
    expect(runCommandForResult).toHaveBeenCalledWith("terminal.new", { "no-thread": "true" }, expect.objectContaining({ quiet: true }));
  });

  it("commands with required args open the palette prompt instead of running", () => {
    press(outside, { key: "n", code: "KeyN", metaKey: true, altKey: true });
    expect(runCommandForResult).not.toHaveBeenCalled();
    expect(useUiStore.getState().palette).toMatchObject({ open: true, commandName: "worktree.create", page: "commands" });
  });

  it("thread.new's chord opens the project picker, even where the daemon lists it unavailable", async () => {
    const e = press(terminal, { key: "n", code: "KeyN", metaKey: true });
    expect(e.defaultPrevented).toBe(true);
    await Promise.resolve();
    expect(runCommandForResult).not.toHaveBeenCalled();
    expect(useUiStore.getState().palette).toMatchObject({ open: true, page: "projects", commandName: null });
  });

  it("cmd+1..9 belong to the open project picker", () => {
    useUiStore.setState({ palette: { open: true, query: "", commandName: null, page: "projects", returnTo: "content" }, selection: { kind: "none" } });
    const e = press(outside, { key: "1", code: "Digit1", metaKey: true });
    expect(e.defaultPrevented).toBe(false);
    expect(useUiStore.getState().selection).toEqual({ kind: "none" });
  });

  it.each<[string, () => (() => void) | undefined]>([
    ["the command palette open", () => { useUiStore.setState({ palette: { open: true, query: "", commandName: null, page: "commands", returnTo: "content" } }); return undefined; }],
    ["a thread being renamed", () => { useUiStore.setState({ renamingThreadId: "s-1" }); return undefined; }],
    ["a dialog over the window", () => {
      const dialog = document.createElement("div");
      dialog.setAttribute("data-slot", "dialog-content");
      dialog.setAttribute("data-state", "open");
      document.body.append(dialog);
      return () => { dialog.remove(); };
    }],
  ])("cmd+1..9 do not jump with %s: their numbers are hidden there", (_name, arrange) => {
    useUiStore.setState({ selection: { kind: "none" } });
    const undo = arrange();
    try {
      const e = press(outside, { key: "1", code: "Digit1", metaKey: true });
      expect(e.defaultPrevented).toBe(false);
      expect(useUiStore.getState().selection).toEqual({ kind: "none" });
    } finally {
      undo?.();
      useUiStore.setState({ renamingThreadId: null });
    }
  });

  it("cmd+b toggles the sidebar", () => {
    press(outside, { key: "b", code: "KeyB", metaKey: true });
    expect(useUiStore.getState().sidebarExpanded).toBe(false);
    press(terminal, { key: "b", code: "KeyB", metaKey: true });
    expect(useUiStore.getState().sidebarExpanded).toBe(true);
  });

  describe("a modal dialog over the window: nothing behind it acts", () => {
    type Kind = "plain" | "sheet" | "help";
    let dialog: HTMLElement;

    function open(kind: Kind): void {
      dialog = document.createElement("div");
      dialog.setAttribute("data-slot", "dialog-content");
      dialog.setAttribute("data-state", "open");
      if (kind === "sheet") dialog.setAttribute("data-size", "sheet");
      if (kind === "help") dialog.setAttribute("data-testid", "help-overlay");
      dialog.innerHTML = '<button id="mb"></button><input id="mi" /><textarea id="mt"></textarea><div data-chord-yield><div id="mp" contenteditable="true"></div></div>';
      document.body.append(dialog);
    }
    const inDialog = (id: string) => dialog.querySelector(`#${id}`) as HTMLElement;

    beforeEach(() => {
      resetNeeds();
      useCommandsStore.setState((s) => ({
        commands: [
          ...s.commands,
          cmd({ name: "tab.close", keybindings: ["cmd+w"] }),
          cmd({ name: "pane.close", keybindings: ["cmd+shift+w"] }),
          cmd({ name: "thread.archive", keybindings: ["cmd+shift+a"] }),
          cmd({ name: "settings.open", keybindings: ["cmd+,"] }),
          cmd({ name: "help.open", keybindings: ["cmd+/"] }),
          cmd({ name: "thread.next", call: NEXT_WAITING, given: { among: "waiting" }, keybindings: ["cmd+shift+n"] }),
          cmd({ name: "dictation.toggle", keybindings: ["cmd+shift+d"] }),
        ],
      }));
      useThreadsStore.setState({ byId: { s1: thread("s1") }, order: ["s1"] });
      useUiStore.setState({ selection: { kind: "thread", id: "s1" } });
      useViewsStore.setState({ settingsOpen: false, helpOpen: false });
    });
    afterEach(() => {
      dialog.remove();
      resetNeeds();
      useViewsStore.setState({ settingsOpen: false, helpOpen: false });
    });

    const blocked: [string, KeyboardEventInit][] = [
      ["cmd+w", { key: "w", code: "KeyW", metaKey: true }],
      ["cmd+shift+w", { key: "W", code: "KeyW", metaKey: true, shiftKey: true }],
      ["cmd+shift+a", { key: "A", code: "KeyA", metaKey: true, shiftKey: true }],
      ["cmd+b", { key: "b", code: "KeyB", metaKey: true }],
      ["cmd+ctrl+2", { key: "2", code: "Digit2", metaKey: true, ctrlKey: true }],
      ["F2", { key: "F2", code: "F2" }],
    ];
    const kinds: Kind[] = ["plain", "sheet", "help"];
    it.each(kinds.flatMap((k) => blocked.map(([name, init]) => [k, name, init] as const)))("over a %s dialog, %s from a button does nothing", (kind, _name, init) => {
      open(kind);
      const e = press(inDialog("mb"), init);
      expect(e.defaultPrevented).toBe(false);
      expect(runCommandForResult).not.toHaveBeenCalled();
      expect(useUiStore.getState()).toMatchObject({ sidebarExpanded: true, renamingThreadId: null });
    });

    it.each<[Kind, boolean]>([
      ["plain", false],
      ["sheet", true],
      ["help", true],
    ])("cmd+k over a %s dialog opens the palette: %s", (kind, opens) => {
      open(kind);
      const e = press(inDialog("mb"), { key: "k", code: "KeyK", metaKey: true });
      expect(e.defaultPrevented).toBe(opens);
      expect(useUiStore.getState().palette.open).toBe(opens);
    });

    it.each<[Kind, boolean]>([
      ["plain", false],
      ["sheet", true],
    ])("cmd+shift+n over a %s dialog steps to the next Needs you popup: %s", (kind, runs) => {
      open(kind);
      expect(press(inDialog("mb"), { key: "N", code: "KeyN", metaKey: true, shiftKey: true }).defaultPrevented).toBe(runs);
    });

    it("cmd+, toggles Settings from the sheet's search field", () => {
      useViewsStore.setState({ settingsOpen: true });
      open("sheet");
      const e = press(inDialog("mi"), { key: ",", code: "Comma", metaKey: true });
      expect(e.defaultPrevented).toBe(true);
      expect(useViewsStore.getState().settingsOpen).toBe(false);
    });

    it("cmd+/ closes Help", () => {
      useViewsStore.setState({ helpOpen: true });
      open("help");
      press(inDialog("mb"), { key: "/", code: "Slash", metaKey: true });
      expect(useViewsStore.getState().helpOpen).toBe(false);
    });

    it("dictation's chord runs from a text box in a plain dialog (the review dialog's comment)", () => {
      open("plain");
      expect(press(inDialog("mt"), { key: "D", code: "KeyD", metaKey: true, shiftKey: true }).defaultPrevented).toBe(true);
    });

    it("a composer's prompt inside a sheet (a Needs you popup) does not close or archive the thread behind it", () => {
      open("sheet");
      const closeAndArchive: KeyboardEventInit[] = [
        { key: "w", code: "KeyW", metaKey: true },
        { key: "A", code: "KeyA", metaKey: true, shiftKey: true },
      ];
      for (const init of closeAndArchive) {
        expect(press(inDialog("mp"), init).defaultPrevented).toBe(false);
      }
      expect(runCommandForResult).not.toHaveBeenCalled();
    });

    it.each(kinds)("zoom runs over a %s dialog", (kind) => {
      open(kind);
      const before = useUiStore.getState().zoom;
      expect(press(inDialog("mb"), { key: "=", code: "Equal", metaKey: true }).defaultPrevented).toBe(true);
      expect(useUiStore.getState().zoom).not.toBe(before);
      press(inDialog("mb"), { key: "0", code: "Digit0", metaKey: true });
    });

    it.each(kinds)("cmd++ (shift+=) zooms in over a %s dialog too", (kind) => {
      open(kind);
      const before = useUiStore.getState().zoom;
      expect(press(inDialog("mb"), { key: "+", code: "Equal", metaKey: true, shiftKey: true }).defaultPrevented).toBe(true);
      expect(useUiStore.getState().zoom).toBeGreaterThan(before);
      press(inDialog("mb"), { key: "0", code: "Digit0", metaKey: true });
    });

    it("with the palette open, cmd+b and ctrl+cmd+1 do nothing behind it; cmd+k closes it", () => {
      useUiStore.setState({ palette: { open: true, query: "", commandName: null, page: "commands", returnTo: "content" } });
      dialog = document.createElement("div");
      dialog.setAttribute("data-slot", "dialog-content");
      dialog.setAttribute("data-state", "open");
      dialog.setAttribute("data-region", "palette");
      dialog.innerHTML = '<input id="pi" />';
      document.body.append(dialog);
      const field = inDialog("pi");
      expect(press(field, { key: "b", code: "KeyB", metaKey: true }).defaultPrevented).toBe(false);
      expect(useUiStore.getState().sidebarExpanded).toBe(true);
      expect(press(field, { key: "1", code: "Digit1", metaKey: true, ctrlKey: true }).defaultPrevented).toBe(false);
      expect(press(field, { key: "k", code: "KeyK", metaKey: true }).defaultPrevented).toBe(true);
      expect(useUiStore.getState().palette.open).toBe(false);
    });
  });
});

describe("Run in… presentation (thread.move --pick)", () => {
  beforeEach(() => {
    useUiStore.setState({ palette: { open: false, query: "", commandName: null, page: "commands", returnTo: "content" } });
  });

  it("opens the member picker for a workspace thread", async () => {
    useThreadsStore.setState({ byId: { s1: thread("s1", { projectId: "web", projectIds: ["web"], workspaceId: "w-1" }) }, order: ["s1"] });
    expect(openRunInPicker("s1")).toBe(true);
    await Promise.resolve();
    expect(useUiStore.getState().palette).toMatchObject({ open: true, page: "runin", threadId: "s1" });
  });

  it("is not offered in a workspace without projects: its folder is the only place", async () => {
    useThreadsStore.setState({ byId: { s1: thread("s1", { projectIds: [], workspaceId: "w-1" }) }, order: ["s1"] });
    expect(openRunInPicker("s1")).toBe(false);
    await Promise.resolve();
    expect(useUiStore.getState().palette.open).toBe(false);
  });

  it("is not offered for a project thread or an unknown one", async () => {
    useThreadsStore.setState({ byId: { s1: thread("s1") }, order: ["s1"] });
    expect(openRunInPicker("s1")).toBe(false);
    expect(openRunInPicker("nope")).toBe(false);
    expect(openRunInPicker("")).toBe(false);
    await Promise.resolve();
    expect(useUiStore.getState().palette.open).toBe(false);
  });
});

describe("a bare-key command chord", () => {
  let pane: HTMLElement;
  let prompt: HTMLElement;
  let sidebar: HTMLElement;

  beforeEach(() => {
    document.body.innerHTML =
      '<nav id="side" tabindex="0"></nav><section id="pane" data-region="content" tabindex="-1"><div id="prompt" data-keys-local tabindex="-1"></div></section>';
    pane = document.getElementById("pane") as HTMLElement;
    prompt = document.getElementById("prompt") as HTMLElement;
    sidebar = document.getElementById("side") as HTMLElement;
    window.addEventListener("keydown", handleKeyDown, { capture: true });
    useUiStore.setState({ palette: { open: false, query: "", commandName: null, page: "commands", returnTo: "content" }, selection: { kind: "thread", id: "s-r" } });
    // No shipped command binds a bare key (thread.interrupt dropped Escape); a stand-in
    // exercises the rule.
    useCommandsStore.setState({ commands: [cmd({ name: "demo.bare", keybindings: ["escape"] }), cmd({ name: "thread.interrupt" })] });
    useThreadsStore.setState({ byId: { "s-r": thread("s-r", { status: "busy" }) }, order: ["s-r"] });
    useCommandsStore.setState({ contextKey: contextKey(getUiContext()) });
    runCommandForResult.mockClear();
  });

  afterEach(() => {
    window.removeEventListener("keydown", handleKeyDown, { capture: true });
  });

  const escape = { key: "Escape", code: "Escape" };

  it("fires in the content pane", () => {
    expect(press(pane, escape).defaultPrevented).toBe(true);
    expect(runCommandForResult).toHaveBeenCalledWith("demo.bare", {}, expect.anything());
  });

  it.each<[string, () => HTMLElement]>([
    ["outside the content pane (lists, dialogs)", () => sidebar],
    ["inside an element with its own keys (a docked prompt)", () => prompt],
  ])("leaves the key alone %s", (_name, target) => {
    expect(press(target(), escape).defaultPrevented).toBe(false);
    expect(runCommandForResult).not.toHaveBeenCalled();
  });

  it("fires from a composer button (not the prompt's text)", () => {
    pane.insertAdjacentHTML("beforeend", '<div data-chord-yield><button id="picker" type="button"></button></div>');
    expect(press(document.getElementById("picker") as HTMLElement, escape).defaultPrevented).toBe(true);
    expect(runCommandForResult).toHaveBeenCalledWith("demo.bare", {}, expect.anything());
  });

  it("modified chords keep firing anywhere", () => {
    expect(chordFires("cmd+t", sidebar)).toBe(true);
    expect(chordFires("escape", sidebar)).toBe(false);
    expect(chordFires("shift+escape", pane)).toBe(true);
  });
});

describe("inPalette", () => {
  it("leaves out a command the daemon marks NoPalette", () => {
    expect(inPalette(cmd({ name: "thread.new" }))).toBe(true);
    expect(inPalette(cmd({ name: "thread.list", noPalette: true }))).toBe(false);
    expect(inPalette(cmd({ name: "ember.status", noPalette: true }))).toBe(false);
  });

  it("leaves out a command that is not startable here", () => {
    expect(inPalette(cmd({ name: "git.push", available: false }))).toBe(false);
  });

  it("thread.move --pick for a thread the move picker takes (not archived or moving)", () => {
    useUiStore.setState({ selection: { kind: "thread", id: "s1" } });
    const home = { projectId: "", worktreePath: "/Users/me" };
    for (const [over, want] of [
      [{}, true],
      [{ archivedAtMs: 1 }, false],
      [{ pendingMove: { projectId: "web", workspaceId: "", worktreePath: "", branch: "" } }, false],
    ] as const) {
      useThreadsStore.setState({ byId: { s1: thread("s1", { ...home, ...over }) }, order: ["s1"] });
      expect(inPalette(cmd({ name: "thread.move", call: MOVE_PICK }))).toBe(want);
    }
  });

  it("thread.snooze --snoozed=false for a snoozed, saved or woken thread, thread.snooze for one not snoozed, whatever the list fetched before said", () => {
    useUiStore.setState({ selection: { kind: "thread", id: "s1" } });
    for (const [over, snooze, unsnooze] of [
      [{ snoozedUntilMs: 9 }, false, true],
      [{ savedAtMs: 1 }, false, true],
      [{ state: "disconnected", status: "attention", statusReason: "snooze ended" }, true, true],
      [{ state: "disconnected", status: "idle", statusReason: "at prompt" }, true, false],
      [{ status: "attention", statusReason: "finished" }, true, false],
    ] as const) {
      useThreadsStore.setState({ byId: { s1: thread("s1", over) }, order: ["s1"] });
      expect(inPalette(cmd({ name: "thread.snooze" }))).toBe(snooze);
      expect(inPalette(cmd({ name: "thread.snooze", call: UNSNOOZE }))).toBe(unsnooze);
    }
  });

  it("thread.unread only for a thread idle at its prompt, whatever the list fetched before said", () => {
    useUiStore.setState({ selection: { kind: "thread", id: "s1" } });
    for (const [over, want] of [
      [{ status: "idle", statusReason: "at prompt" }, true],
      [{ state: "disconnected", status: "idle", statusReason: "at prompt" }, true],
      [{ status: "attention", statusReason: "finished" }, false],
      [{ status: "busy", statusReason: "working" }, false],
      [{ status: "idle", statusReason: "at prompt", archivedAtMs: 1 }, false],
    ] as const) {
      useThreadsStore.setState({ byId: { s1: thread("s1", over) }, order: ["s1"] });
      expect(inPalette(cmd({ name: "thread.unread" }))).toBe(want);
    }
  });

  it("thread.unsubscribe --all --shells not in Ember's chat, whatever the list fetched before said", () => {
    useUiStore.setState({ selection: { kind: "thread", id: "s1" } });
    for (const [over, want] of [
      [{}, true],
      [{ resident: "ember" }, false],
    ] as const) {
      useThreadsStore.setState({ byId: { s1: thread("s1", over) }, order: ["s1"] });
      expect(inPalette(cmd({ name: "thread.unsubscribe", call: STOP_WAITING }))).toBe(want);
    }
  });
});

describe("the find chords, by where the keyboard is", () => {
  const FIND = [cmd({ name: "thread.find", keybindings: ["cmd+f"] }), cmd({ name: "thread.find.next", keybindings: ["cmd+g"] }), cmd({ name: "thread.find.previous", keybindings: ["cmd+shift+g"] })];
  // Unavailable, as the list says until the debounced re-list catches a focus change up.
  const TERMINAL = [cmd({ name: "view.find", call: "view.find terminal", keybindings: ["cmd+f"], available: false }), cmd({ name: "view.find", call: "view.find terminal next", keybindings: ["cmd+g"], available: false }), cmd({ name: "view.find", call: "view.find terminal previous", keybindings: ["cmd+shift+g"], available: false })];
  let installed: () => void;
  let release: () => void;
  let step: ReturnType<typeof vi.fn<(dir: 1 | -1) => void>>;

  const list = (...commands: CommandView[]) => {
    useCommandsStore.setState({ commands, contextKey: contextKey(getUiContext()) });
  };
  const terminalOpen = () => "t1" in useTerminalFindStore.getState().byTerminal;
  const threadOpen = () => "s-1" in useThreadFindStore.getState().byThread;

  /** A terminal's box with xterm's textarea, which has the keyboard. */
  function shell(): HTMLTextAreaElement {
    const box = document.createElement("div");
    box.dataset.terminalBox = "t1";
    const host = document.createElement("div");
    host.dataset.terminalHost = "";
    const textarea = document.createElement("textarea");
    host.append(textarea);
    box.append(host);
    document.body.append(box);
    textarea.focus();
    return textarea;
  }

  function prompt(): HTMLElement {
    const el = document.createElement("div");
    el.dataset.chordYield = "";
    el.setAttribute("contenteditable", "true");
    document.body.append(el);
    el.focus();
    return el;
  }

  beforeEach(() => {
    installed = installKeybindings();
    step = vi.fn<(dir: 1 | -1) => void>();
    release = registerTerminalFindHost("t1", { step });
    useThreadsStore.setState({ byId: { "s-1": thread("s-1") }, order: ["s-1"] });
    useUiStore.getState().select({ kind: "thread", id: "s-1" });
    list(...FIND, ...TERMINAL);
  });

  afterEach(() => {
    installed();
    release();
    document.body.replaceChildren();
    useTerminalFindStore.setState({ byTerminal: {} });
    useThreadFindStore.setState({ byThread: {} });
    useThreadsStore.setState({ byId: {}, order: [] });
    useUiStore.getState().select(HOME);
  });

  it("cmd+f in a terminal opens its bar, not the thread's", () => {
    const e = press(shell(), { key: "f", code: "KeyF", metaKey: true });
    expect(e.defaultPrevented).toBe(true);
    expect(terminalOpen()).toBe(true);
    expect(threadOpen()).toBe(false);
  });

  it("cmd+f in the thread's prompt stays the thread's, with a terminal on screen", () => {
    shell();
    press(prompt(), { key: "f", code: "KeyF", metaKey: true });
    expect(threadOpen()).toBe(true);
    expect(terminalOpen()).toBe(false);
  });

  it("cmd+g and cmd+shift+g step the terminal's open bar, and open a closed one", () => {
    const textarea = shell();
    press(textarea, { key: "g", code: "KeyG", metaKey: true });
    expect(terminalOpen()).toBe(true);
    expect(step).not.toHaveBeenCalled();
    press(textarea, { key: "g", code: "KeyG", metaKey: true });
    press(textarea, { key: "g", code: "KeyG", metaKey: true, shiftKey: true });
    expect(step.mock.calls).toEqual([[1], [-1]]);
  });

  it("xterm leaves the chords to the app", () => {
    expect(isGlobalChord("cmd+f")).toBe(true);
    expect(isGlobalChord("cmd+shift+g")).toBe(true);
  });

  it("the keymap does not give a shared chord to the terminal's command", () => {
    const bindings = commandBindings(useCommandsStore.getState().commands);
    expect(bindings.get("cmd+f")?.name).toBe("thread.find");
    list(...FIND, ...TERMINAL.map((c) => ({ ...c, available: true })), cmd({ name: "thread.find.first" }));
    expect(commandBindings(useCommandsStore.getState().commands).get("cmd+f")?.name).toBe("thread.find");
  });

  it("a rebound view.find terminal moves with the user, and cmd+f in a terminal falls back to the thread's", () => {
    list(...FIND, cmd({ name: "view.find", call: "view.find terminal", keybindings: ["cmd+shift+y"] }));
    const textarea = shell();
    press(textarea, { key: "f", code: "KeyF", metaKey: true });
    expect(threadOpen()).toBe(true);
    expect(terminalOpen()).toBe(false);
    press(textarea, { key: "y", code: "KeyY", metaKey: true, shiftKey: true });
    expect(terminalOpen()).toBe(true);
  });

  it("a rebound thread.find leaves cmd+f to the terminal, and to nothing outside it", () => {
    list(cmd({ name: "thread.find", keybindings: ["cmd+shift+y"] }), ...TERMINAL);
    press(prompt(), { key: "f", code: "KeyF", metaKey: true });
    expect(threadOpen()).toBe(false);
    expect(terminalOpen()).toBe(false);
    press(shell(), { key: "f", code: "KeyF", metaKey: true });
    expect(terminalOpen()).toBe(true);
  });

  it("a user's ctrl chord for it beats the program; a bare key never does", () => {
    list(...FIND, cmd({ name: "view.find", call: "view.find terminal", keybindings: ["ctrl+f"] }), cmd({ name: "view.find", call: "view.find terminal next", keybindings: ["n"] }));
    expect(isGlobalChord("ctrl+f")).toBe(true);
    expect(isGlobalChord("n")).toBe(false);
    const textarea = shell();
    expect(press(textarea, { key: "n", code: "KeyN" }).defaultPrevented).toBe(false);
    expect(terminalOpen()).toBe(false);
    press(textarea, { key: "f", code: "KeyF", ctrlKey: true });
    expect(terminalOpen()).toBe(true);
  });

  it("the palette open keeps the chord from a terminal", () => {
    useUiStore.getState().openPalette();
    press(shell(), { key: "f", code: "KeyF", metaKey: true });
    expect(terminalOpen()).toBe(false);
    useUiStore.getState().closePalette();
  });
});

describe("the find chords in a File tab", () => {
  const FIND = [cmd({ name: "thread.find", keybindings: ["cmd+f"] }), cmd({ name: "thread.find.next", keybindings: ["cmd+g"] }), cmd({ name: "thread.find.previous", keybindings: ["cmd+shift+g"] })];
  const FILE = [cmd({ name: "view.find", call: "view.find file", keybindings: ["cmd+f"] }), cmd({ name: "view.find", call: "view.find file next", keybindings: ["cmd+g"] }), cmd({ name: "view.find", call: "view.find file previous", keybindings: ["cmd+shift+g"] })];
  let installed: () => void;
  let release: () => void;
  let step: ReturnType<typeof vi.fn<(dir: 1 | -1) => void>>;
  let handOff: ReturnType<typeof vi.fn<(query: string) => void>>;
  let host: FileFindHost;
  let tab: HTMLElement;

  const list = (...commands: CommandView[]) => {
    useCommandsStore.setState({ commands, contextKey: contextKey(getUiContext()) });
  };
  const fileOpen = () => "k1" in useFileFindStore.getState().byTab;
  const threadOpen = () => "s-1" in useThreadFindStore.getState().byThread;

  /** The tab's code box, which takes the keyboard on a click (view mode). */
  function code(): HTMLElement {
    const el = document.createElement("div");
    el.tabIndex = -1;
    tab.append(el);
    el.focus();
    return el;
  }

  /** The tab's editor (edit mode): a contenteditable in a shadow root, and the library's find and replace panel. */
  function editor(): { host: HTMLElement; content: HTMLElement; panelField: HTMLInputElement } {
    const wrap = document.createElement("div");
    wrap.setAttribute("data-code-editor", "k");
    const h = document.createElement("div");
    wrap.append(h);
    const root = h.attachShadow({ mode: "open" });
    const content = document.createElement("div");
    content.setAttribute("contenteditable", "true");
    const panel = document.createElement("div");
    panel.setAttribute("data-search-panel", "");
    const panelField = document.createElement("input");
    panel.append(panelField);
    root.append(content, panel);
    tab.append(wrap);
    return { host: h, content, panelField };
  }

  beforeEach(() => {
    installed = installKeybindings();
    tab = document.createElement("div");
    tab.setAttribute("data-file-find-box", "");
    document.body.append(tab);
    step = vi.fn<(dir: 1 | -1) => void>();
    handOff = vi.fn<(query: string) => void>();
    host = { root: tab, step, opened: vi.fn(), finish: vi.fn(), handOff, place: () => null };
    release = registerFileFindHost("k1", host);
    useThreadsStore.setState({ byId: { "s-1": thread("s-1") }, order: ["s-1"] });
    useUiStore.getState().select({ kind: "thread", id: "s-1" });
    list(...FIND, ...FILE);
  });

  afterEach(() => {
    installed();
    release();
    document.body.replaceChildren();
    useFileFindStore.setState({ byTab: {} });
    useThreadFindStore.setState({ byThread: {} });
    useThreadsStore.setState({ byId: {}, order: [] });
    useUiStore.getState().select(HOME);
  });

  it("cmd+f on the tab's code opens its bar, not the thread's", () => {
    const e = press(code(), { key: "f", code: "KeyF", metaKey: true });
    expect(e.defaultPrevented).toBe(true);
    expect(fileOpen()).toBe(true);
    expect(threadOpen()).toBe(false);
  });

  it("cmd+f in the thread's prompt stays the thread's, with the tab on screen", () => {
    const el = document.createElement("div");
    el.dataset.chordYield = "";
    el.setAttribute("contenteditable", "true");
    document.body.append(el);
    press(el, { key: "f", code: "KeyF", metaKey: true });
    expect(threadOpen()).toBe(true);
    expect(fileOpen()).toBe(false);
  });

  it("cmd+g and cmd+shift+g step the tab's open bar, and open a closed one", () => {
    const el = code();
    press(el, { key: "g", code: "KeyG", metaKey: true });
    expect(fileOpen()).toBe(true);
    expect(step).not.toHaveBeenCalled();
    press(el, { key: "g", code: "KeyG", metaKey: true });
    press(el, { key: "g", code: "KeyG", metaKey: true, shiftKey: true });
    expect(step.mock.calls).toEqual([[1], [-1]]);
  });

  it("in the editor, cmd+f is the tab's bar and never reaches the library's own find", () => {
    const { content } = editor();
    const e = press(content, { key: "f", code: "KeyF", metaKey: true, composed: true });
    expect(e.defaultPrevented).toBe(true);
    expect(fileOpen()).toBe(true);
  });

  it("in the library's find and replace panel its chords stay its own", () => {
    const { panelField } = editor();
    const e = press(panelField, { key: "f", code: "KeyF", metaKey: true, composed: true });
    expect(e.defaultPrevented).toBe(false);
    expect(fileOpen()).toBe(false);
  });

  it("cmd+alt+f in the editor is the library's replace, which takes the bar's query", () => {
    const { content } = editor();
    useFileFindStore.setState({ byTab: { k1: { query: "value", focusSeq: 1, focusedSeq: 1, current: null, revealSeq: 0, index: -1, total: 0, capped: false } } });
    const e = press(content, { key: "f", code: "KeyF", metaKey: true, altKey: true, composed: true });
    expect(e.defaultPrevented).toBe(false);
    expect(handOff).toHaveBeenCalledWith("value");
    expect(fileOpen()).toBe(false);
  });

  it("a text field of the tab's own keeps its keys (the bar handles its chords itself)", () => {
    const field = document.createElement("input");
    tab.append(field);
    field.focus();
    press(field, { key: "f", code: "KeyF", metaKey: true });
    expect(fileOpen()).toBe(false);
    expect(threadOpen()).toBe(false);
  });

  it("a File tab that cannot search (an HTML page, an image) leaves cmd+f to the thread", () => {
    release();
    const el = code();
    press(el, { key: "f", code: "KeyF", metaKey: true });
    expect(fileOpen()).toBe(false);
    expect(threadOpen()).toBe(true);
    release = registerFileFindHost("k1", host);
  });

  it("the keymap does not give the shared chord to the file's command", () => {
    expect(commandBindings(useCommandsStore.getState().commands).get("cmd+f")?.name).toBe("thread.find");
  });

  it("a rebound view.find file moves with the user: cmd+f in the tab is the thread's again", () => {
    list(...FIND, cmd({ name: "view.find", call: "view.find file", keybindings: ["cmd+shift+y"] }));
    const el = code();
    press(el, { key: "f", code: "KeyF", metaKey: true });
    expect(threadOpen()).toBe(true);
    expect(fileOpen()).toBe(false);
    press(el, { key: "y", code: "KeyY", metaKey: true, shiftKey: true });
    expect(fileOpen()).toBe(true);
  });

  it("the palette lists the file's verbs only with a tab that can search on screen", () => {
    expect(inPalette(FILE[0] as CommandView)).toBe(true);
    release();
    expect(inPalette(FILE[0] as CommandView)).toBe(false);
    release = registerFileFindHost("k1", host);
  });

  it("the palette open keeps the chord from the tab", () => {
    useUiStore.getState().openPalette();
    press(code(), { key: "f", code: "KeyF", metaKey: true });
    expect(fileOpen()).toBe(false);
    useUiStore.getState().closePalette();
  });
});

describe("the find chords on a plugin's page", () => {
  const list = [cmd({ name: "thread.find", keybindings: ["cmd+f"] }), cmd({ name: "page.find", keybindings: ["cmd+f"] }), cmd({ name: "page.find.next", keybindings: ["cmd+g"] })];
  let ends: (() => void)[] = [];
  let tab: HTMLElement;
  const open = () => Object.keys(usePageFindStore.getState().byPage);
  const threadOpen = () => "s-1" in useThreadFindStore.getState().byThread;
  const on = (parent: HTMLElement, tag: string) => {
    const el = document.createElement(tag);
    el.tabIndex = -1;
    parent.append(el);
    el.focus();
    return el;
  };

  beforeEach(() => {
    tab = document.createElement("div");
    document.body.append(tab);
    ends = [installKeybindings(), registerPageFindHost("p1", { root: tab, paneId: null, step: vi.fn(), opened: vi.fn(), finish: vi.fn() })];
    useThreadsStore.setState({ byId: { "s-1": thread("s-1") }, order: ["s-1"] });
    useUiStore.getState().select({ kind: "thread", id: "s-1" });
    useCommandsStore.setState({ commands: list, contextKey: contextKey(getUiContext()) });
  });
  afterEach(() => {
    for (const end of ends) end();
    document.body.replaceChildren();
    usePageFindStore.setState({ byPage: {} });
    useThreadFindStore.setState({ byThread: {} });
    useThreadsStore.setState({ byId: {}, order: [] });
    useUiStore.getState().select(HOME);
  });

  it("are the page's on its tab, and the thread's elsewhere or in a field there", () => {
    press(on(tab, "div"), { key: "f", code: "KeyF", metaKey: true });
    expect([open(), threadOpen()]).toEqual([["p1"], false]);
    usePageFindStore.setState({ byPage: {} });
    press(on(tab, "input"), { key: "f", code: "KeyF", metaKey: true });
    expect(open()).toEqual([]);
    press(on(document.body, "div"), { key: "f", code: "KeyF", metaKey: true });
    expect([open(), threadOpen()]).toEqual([[], true]);
  });

  it("are in the palette only while there is such a page on screen", () => {
    const listed = () => list.filter(inPalette).map((c) => c.name);
    expect(listed()).toContain("page.find.next");
    ends.pop()?.();
    expect(listed()).toEqual(["thread.find"]);
  });
});
