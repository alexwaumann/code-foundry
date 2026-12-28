import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { callName, type CommandView } from "@/api/command";
import { useCommandsStore } from "@/stores/commands";
import { resetLayout } from "@/stores/layout";
import { layoutOf, pane, row, seedLayout, space, tab } from "@/test/shellLayout";
import { frameChordAllowed, frameChordOf, frameChordRuns } from "./frameKeys";
import { takeOwnChord } from "./ownChords";

function cmd(call: string, ...keybindings: string[]): CommandView {
  return { name: callName(call), call, title: call, description: "", category: "X", args: [], keybindings, available: true };
}

/** The defaults (internal/command), and a few the user could add. */
const DEFAULTS: CommandView[] = [
  cmd("tab.close", "cmd+w"),
  cmd("view.back", "cmd+["),
  cmd("view.forward", "cmd+]"),
  cmd("pane.focus left", "cmd+ctrl+h", "cmd+ctrl+arrowleft"),
  cmd("pane.move left", "cmd+ctrl+shift+h"),
  cmd("pane.fullscreen", "cmd+shift+enter"),
  cmd("pane.close", "cmd+shift+w"),
  cmd("thread.archive", "cmd+shift+a"),
  cmd("thread.snooze --snoozed", "cmd+shift+s"),
  cmd("terminal.new", "cmd+t"),
  cmd("file.write", "cmd+s"),
  cmd("tab.reopen", "cmd+shift+t"),
  cmd("thread.diff", "cmd+shift+d"),
  cmd("thread.new", "cmd+n"),
  cmd("thread.agent.up", "escape"),
];

/** Space sp-1 with pane p-1 (its tab of `kind`) and p-2, `focus` focused; `current` the space in front. */
async function layout(kind: string, focus = "p-1", current = "sp-1") {
  const one = space(row("r", [pane("p-1", [tab("t-1", kind)]), pane("p-2", [tab("t-2", "file")])]), focus, { id: "sp-1" });
  const two = space(pane("p-3", [tab("t-3", "file")]), "p-3", { id: "sp-2" });
  await seedLayout({ ...layoutOf([one, two]), currentSpaceId: current });
}

beforeEach(async () => {
  useCommandsStore.setState({ commands: DEFAULTS });
  await layout("file");
});
afterEach(() => {
  useCommandsStore.setState({ commands: [] });
  resetLayout();
});

describe("frameChordOf", () => {
  const ok = { type: "cf:chord", key: "k", code: "KeyK", meta: true, ctrl: false, alt: false, shift: false };
  it.each<[string, unknown, KeyboardEventInit | null]>([
    ["a well-formed chord", ok, { key: "k", code: "KeyK", metaKey: true, ctrlKey: false, altKey: false, shiftKey: false }],
    ["another type", { ...ok, type: "cf:key" }, null],
    ["no object", "cf:chord", null],
    ["null", null, null],
    ["a key that is no string", { ...ok, key: 1 }, null],
    ["an empty key", { ...ok, key: "" }, null],
    ["a code that is no string", { ...ok, code: null }, null],
    ["a key too long", { ...ok, key: "k".repeat(33) }, null],
    ["a code too long", { ...ok, code: "K".repeat(33) }, null],
    ["a modifier that is no boolean", { ...ok, meta: "true" }, null],
    ["a modifier missing", { type: "cf:chord", key: "k", code: "KeyK", meta: true, ctrl: false, alt: false }, null],
  ])("%s", (_, data, want) => {
    expect(frameChordOf(data)).toEqual(want);
  });
});

describe("frameChordAllowed", () => {
  it.each<[string, string, boolean]>([
    ["the palette", "cmd+k", true],
    ["the sidebar", "cmd+b", true],
    ["a thread jump", "cmd+3", true],
    ["a space switch", "cmd+ctrl+2", true],
    ["Escape (back out of a subagent's view)", "escape", true],
    ["tab.close on the page's file tab", "cmd+w", true],
    ["view.back", "cmd+[", true],
    ["pane.focus left", "cmd+ctrl+h", true],
    ["pane.focus left by its arrow", "cmd+ctrl+arrowleft", true],
    ["pane.fullscreen", "cmd+shift+enter", true],
    ["thread.archive", "cmd+shift+a", false],
    ["pane.close", "cmd+shift+w", false],
    ["pane.move left", "cmd+ctrl+shift+h", false],
    ["terminal.new", "cmd+t", false],
    ["file.write", "cmd+s", false],
    ["a snooze", "cmd+shift+s", false],
    ["tab.reopen (the undo of cmd+w)", "cmd+shift+t", true],
    ["thread.diff (the thread's diff, and back)", "cmd+shift+d", true],
    ["thread.new (the project picker)", "cmd+n", true],
    ["an unbound chord", "cmd+e", false],
    ["zoom in", "cmd+=", false],
    ["zoom out", "cmd+-", false],
    ["zoom reset", "cmd+0", false],
    ["the floating composer (cmd+l)", "cmd+l", false],
  ])("%s (%s): %s", (_, chord, want) => {
    expect(frameChordAllowed(chord, "p-1")).toBe(want);
  });

  it.each<[string, boolean]>([
    ["file", true],
    ["thread", true],
    ["diff", true],
    ["prdiff", true],
    ["prs", true],
    ["pullrequest", true],
    ["gallery", true],
    ["projects", true],
    ["plugin.acme.board", true],
    ["terminal", false],
  ])("cmd+w in the front tab of kind %s: %s", async (kind, want) => {
    await layout(kind);
    expect(frameChordAllowed("cmd+w", "p-1")).toBe(want);
  });

  it("closes no tab of a pane without the focus or in another space", async () => {
    await layout("file", "p-2");
    expect(frameChordAllowed("cmd+w", "p-1")).toBe(false);
    await layout("file", "p-1", "sp-2");
    expect(frameChordAllowed("cmd+w", "p-1")).toBe(false);
    expect(frameChordAllowed("cmd+w", "p-9")).toBe(false);
  });

  it("follows the user's bindings: a destructive command on an allowed chord is refused, a moved allowed one goes with it", () => {
    useCommandsStore.setState({ commands: [cmd("thread.archive", "cmd+w"), cmd("tab.close", "cmd+e"), cmd("thread.interrupt", "cmd+[")] });
    expect(frameChordAllowed("cmd+w", "p-1")).toBe(false);
    expect(frameChordAllowed("cmd+[", "p-1")).toBe(false);
    expect(frameChordAllowed("cmd+e", "p-1")).toBe(true);
  });

  it("refuses Escape when the user bound it to a command a frame may not run", () => {
    useCommandsStore.setState({ commands: [cmd("thread.interrupt", "escape")] });
    expect(frameChordAllowed("escape", "p-1")).toBe(false);
    expect(frameChordAllowed("escape", null)).toBe(false);
    useCommandsStore.setState({ commands: [] });
    expect(frameChordAllowed("escape", "p-1")).toBe(true);
  });

  it("gives a frame in no pane (the lightbox, a popup) Escape only", () => {
    expect(frameChordAllowed("escape", null)).toBe(true);
    expect(frameChordAllowed("cmd+k", null)).toBe(false);
    expect(frameChordAllowed("cmd+[", null)).toBe(false);
    expect(frameChordAllowed("cmd+w", null)).toBe(false);
  });
});

describe("frameChordAllowed for a chord the host saw pressed", () => {
  it.each<[string, string]>([
    ["terminal.new", "cmd+t"],
    ["thread.archive", "cmd+shift+a"],
    ["pane.close", "cmd+shift+w"],
    ["pane.move left", "cmd+ctrl+shift+h"],
    ["file.write", "cmd+s"],
    ["zoom in", "cmd+="],
    ["zoom reset", "cmd+0"],
    ["zoom out", "cmd+-"],
    ["the floating composer (cmd+l: its own listener, no command)", "cmd+l"],
  ])("runs %s (%s), as in the shell", (_, chord) => {
    expect(frameChordAllowed(chord, "p-1")).toBe(false);
    expect(frameChordAllowed(chord, "p-1", true)).toBe(true);
  });

  it("closes the front tab as in the shell, a terminal's too", async () => {
    await layout("terminal");
    expect(frameChordAllowed("cmd+w", "p-1", true)).toBe(true);
  });

  it("never runs a command that answers for the user, on any chord", () => {
    const answers = (call: string, ...keys: string[]): CommandView => ({ ...cmd(call, ...keys), answersForUser: true });
    useCommandsStore.setState({ commands: [answers("thread.send", "cmd+enter"), answers("request.answer --decision allow", "cmd+y"), answers("thread.edit --permission auto", "cmd+e"), answers("thread.respond", "escape")] });
    for (const chord of ["cmd+enter", "cmd+y", "cmd+e", "escape"]) {
      expect(frameChordAllowed(chord, "p-1", true), chord).toBe(false);
      expect(frameChordAllowed(chord, "p-1"), chord).toBe(false);
    }
  });

  it("gives a frame in no pane Escape only, as a chord no one saw", () => {
    expect(frameChordAllowed("escape", null, true)).toBe(true);
    expect(frameChordAllowed("cmd+k", null, true)).toBe(false);
    expect(frameChordAllowed("cmd+t", null, true)).toBe(false);
  });

});

describe("frameChordRuns", () => {
  const press = (key: string, code: string, mods: Partial<KeyboardEventInit> = {}): KeyboardEventInit =>
    ({ key, code, metaKey: true, ctrlKey: false, altKey: false, shiftKey: false, ...mods });
  it.each<[string, KeyboardEventInit, boolean, boolean]>([
    ["a view action", press("k", "KeyK"), false, true],
    ["a command the page may start", press("w", "KeyW"), false, true],
    ["a command it may not", press("a", "KeyA", { shiftKey: true }), false, false],
    ["that command, pressed in the page as the host saw", press("a", "KeyA", { shiftKey: true }), true, true],
    ["a chord the app has nothing for", press("j", "KeyJ"), true, false],
    ["Escape, which a page's full screen takes first", { key: "Escape", code: "Escape" }, true, false],
  ])("%s", (_, chord, vouched, runs) => {
    expect(frameChordRuns(chord, "p-1", vouched)).toBe(runs);
  });

  it("counts a chord that a listener of the shell's own takes, while any of them takes it", () => {
    const l = press("l", "KeyL");
    expect(frameChordRuns(l, "p-1", true)).toBe(false);
    const one = takeOwnChord("cmd+l");
    const two = takeOwnChord("Cmd+L");
    expect(frameChordRuns(l, "p-1", true)).toBe(true);
    one();
    one();
    expect(frameChordRuns(l, "p-1", true)).toBe(true);
    two();
    expect(frameChordRuns(l, "p-1", true)).toBe(false);
  });
});
