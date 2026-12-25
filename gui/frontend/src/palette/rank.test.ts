import { describe, expect, it } from "vitest";
import type { CommandView } from "@/api/command";
import { rankCommands } from "./rank";

function cmd(name: string, title: string, category: string, keybindings: string[] = []): CommandView {
  return { name, title, description: "", category, args: [], keybindings, available: true };
}

// Category order (App, Plugin, Pull Request, View) is the order the palette used to list.
const commands = [
  { ...cmd("app.restart", "Relaunch App", "App"), call: "app.restart --window", given: { window: "true" } },
  cmd("app.echo_path", "Echo Path", "App"),
  cmd("plugin.secret.delete", "Delete Plugin Secret", "Plugin"),
  cmd("pr.get", "Refresh Pull Request", "Pull Request"),
  cmd("pr.fix", "Fix Pull Request Findings", "Pull Request"),
  { ...cmd("file.open-in", "Open Settings File in Finder", "Settings"), call: "file.open-in --app com.apple.finder --settings", given: { app: "com.apple.finder", settings: "true" } },
  cmd("help.open", "Keyboard Shortcuts and Help", "View", ["cmd+/"]),
  cmd("settings.open", "Settings", "View", ["cmd+,"]),
  cmd("view.panel.expand", "Expand Side Panel", "View"),
  cmd("view.panel.toggle", "Toggle Side Panel", "View", ["cmd+b"]),
  cmd("view.panel.split", "Split Side Panel", "View", ["cmd+\\"]),
];

describe("rankCommands", () => {
  it.each([
    ["help", "help.open"],
    ["split", "view.panel.split"],
    ["settings", "settings.open"],
    ["relaunch", "app.restart"],
    // Ties (every "… Panel" title) go to those with a keybinding, then by title.
    ["panel", "view.panel.split"],
    // The dotted name matches too.
    ["pr.fix", "pr.fix"],
  ])("%s ranks %s first", (query, want) => {
    expect(rankCommands(commands, query)[0]?.name).toBe(want);
  });

  it("matches no value that a row gives only as the choice it highlights when asked", () => {
    const model: CommandView = { ...cmd("thread.edit", "Set Thread Model", "Thread"), call: "thread.edit --model claude-opus-5-5[1m]", given: { model: "claude-opus-5-5[1m]" }, asks: ["model"] };
    const left: CommandView = { ...cmd("pane.focus", "Focus Pane Left", "Layout"), call: "pane.focus left", given: { direction: "left" }, asks: [] };
    expect(rankCommands([model, left], "1")).toEqual([]);
    expect(rankCommands([model, left], "--model")).toEqual([model]);
    expect(rankCommands([model, left], "pane.focus left")).toEqual([left]);
  });

  it("ranks bound panel commands above the unbound one", () => {
    expect(rankCommands(commands, "panel").map((c) => c.name)).toEqual(["view.panel.split", "view.panel.toggle", "view.panel.expand"]);
  });

  it("drops commands that do not match", () => {
    expect(rankCommands(commands, "zzz")).toEqual([]);
  });

  it("an empty query keeps every command in order", () => {
    expect(rankCommands(commands, "  ")).toEqual(commands);
  });
});
