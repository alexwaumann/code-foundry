// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { CommandView } from "@/api/command";
import type { ThreadView } from "@/api/threads";
import { useCommandsStore } from "@/stores/commands";
import { useUiStore } from "@/stores/ui";
import { useViewsStore } from "@/stores/views";
import { stubLayout, settle } from "@/test/composerWorld";
import { daemon, invocationsOf, resetDaemon } from "@/test/daemonFakes";
import { addThreads, seedWorld, thread } from "@/test/projectsWorld";
import { CommandPalette } from "./CommandPalette";

vi.mock("@/api/command", async (orig) => ({ ...(await orig<typeof import("@/api/command")>()), ...(await import("@/test/daemonFakes")).commandFakes }));

function cmd(name: string, title: string, category: string, keybindings: string[] = []): CommandView {
  return { name, title, description: "", category, args: [], keybindings, available: true };
}

// The ranking cases of src/palette/rank.test.ts, in the category order the palette used to list.
const COMMANDS = [
  { ...cmd("app.restart", "Relaunch App", "App"), call: "app.restart --window", given: { window: "true" } },
  cmd("app.echo_path", "Echo Path", "App"),
  cmd("pr.get", "Refresh Pull Request", "Pull Request"),
  cmd("thread.new", "New Thread", "Thread", ["cmd+n"]),
  cmd("help.open", "Keyboard Shortcuts and Help", "View", ["cmd+/"]),
  cmd("settings.open", "Settings", "View", ["cmd+,"]),
  cmd("pane.fullscreen", "Full Screen Pane", "View"),
  cmd("pane.close", "Close Pane", "View"),
  { ...cmd("tab.move", "Split Pane", "View", ["cmd+\\"]), call: "tab.move --edge right", given: { edge: "right" } },
];

beforeEach(() => {
  stubLayout();
  resetDaemon();
  seedWorld();
  daemon.commands = COMMANDS;
  useCommandsStore.setState({ commands: [], loading: false, error: null, contextKey: "" });
  useViewsStore.setState({ helpOpen: false });
});

afterEach(() => {
  cleanup();
  act(() => {
    useUiStore.getState().closePalette();
  });
});

async function openPalette(): Promise<void> {
  render(<CommandPalette />);
  act(() => {
    useUiStore.getState().openPalette();
  });
  await settle(10);
}

const input = () => screen.getByRole("combobox");
const typeQuery = (q: string) => {
  fireEvent.change(input(), { target: { value: q } });
};
const first = () => document.querySelector<HTMLElement>("[cmdk-item]");
const highlighted = () => document.querySelector<HTMLElement>('[cmdk-item][data-selected="true"]');
const headings = () => Array.from(document.querySelectorAll("[cmdk-group-heading]")).map((h) => h.textContent);
const mode = () => screen.getByTestId("palette").getAttribute("data-mode");

describe("the command palette's ranking (palette-rank.spec.ts)", () => {
  it.each([
    ["help", "help.open"],
    ["split", "tab.move --edge right"],
    ["settings", "settings.open"],
  ])("%s: %s first and highlighted, in one Results group", async (query, want) => {
    await openPalette();
    typeQuery(query);
    expect(first()?.dataset.command).toBe(want);
    expect(highlighted()?.dataset.command).toBe(want);
    expect(headings()).toEqual(["Results"]);
  });

  it("pane: a pane command first, not an early category's loose match", async () => {
    await openPalette();
    typeQuery("pane");
    expect(first()?.textContent).toContain("Pane");
    expect(headings()).toEqual(["Results"]);
  });

  it("Enter on help opens help; it does not relaunch the app", async () => {
    await openPalette();
    typeQuery("help");
    fireEvent.keyDown(input(), { key: "Enter" });
    await settle();
    expect(useUiStore.getState().palette.open).toBe(false);
    expect(useViewsStore.getState().helpOpen).toBe(true);
    expect(invocationsOf("app.restart")).toEqual([]);
  });

  it("the empty query keeps the category groups", async () => {
    await openPalette();
    expect(headings()[0]).not.toBe("Results");
    expect(headings()).toEqual(["App", "Pull Request", "Thread", "View"]);
  });
});

describe("thread.new in the palette (compose.spec.ts)", () => {
  it("picking New Thread shows the project picker, not model and effort prompts; Backspace goes back to the commands", async () => {
    await openPalette();
    typeQuery("new thread");
    fireEvent.keyDown(input(), { key: "Enter" });
    await settle();
    expect(mode()).toBe("projects");
    // No project is highlighted, not the project last composed in.
    expect(screen.getByTestId("picker-no-project").getAttribute("data-selected")).toBe("true");
    expect(document.querySelector('[data-project="repo-cf"]')?.getAttribute("data-selected")).toBe("false");
    fireEvent.keyDown(input(), { key: "Backspace" });
    await settle();
    expect(mode()).toBe("commands");
  });
});

describe("New thread on this branch and Run in, only where they apply (composer-fixes.spec.ts)", () => {
  it.each<[string, Partial<ThreadView>, boolean, boolean]>([
    ["a thread without a project: no New thread on this branch", { projectId: "", projectIds: [], worktreePath: "/Users/dev" }, false, false],
    ["a workspace without projects, in its folder: no Run in", { projectId: "", projectIds: [], workspaceId: "w-zero" }, true, false],
    ["two projects: Run in", { projectIds: ["repo-cf", "repo-gp"] }, true, true],
  ])("%s", async (_name, o, newLike, runIn) => {
    daemon.commands = [...COMMANDS, { ...cmd("thread.new", "New Thread on This Branch", "Thread"), call: "thread.new --like active", given: { like: "active" } }, { ...cmd("thread.move", "Run Thread In", "Thread"), call: "thread.move --pick", given: { pick: "true" } }];
    addThreads(thread("s-x", { name: "X", ...o }));
    act(() => {
      useUiStore.getState().select({ kind: "thread", id: "s-x" });
    });
    await openPalette();
    typeQuery("thread");
    const listed = Array.from(document.querySelectorAll<HTMLElement>("[cmdk-item]")).map((i) => i.dataset.command);
    expect(listed.includes("thread.new --like active")).toBe(newLike);
    expect(listed.includes("thread.move --pick")).toBe(runIn);
  });
});

describe("where the keyboard goes as the palette closes", () => {
  let outside: HTMLButtonElement;
  beforeEach(() => {
    // What had the keyboard: a diff, a terminal tab, the quick terminal.
    outside = document.createElement("button");
    document.body.append(outside);
    outside.focus();
  });
  afterEach(() => {
    outside.remove();
  });

  it("Escape hands it back to the element that had it; nothing asks a thread's prompt for it", async () => {
    const seq = useUiStore.getState().contentFocusSeq;
    await openPalette();
    expect(document.activeElement).not.toBe(outside);
    fireEvent.keyDown(input(), { key: "Escape" });
    await settle(5);
    expect(useUiStore.getState().palette.open).toBe(false);
    expect(document.activeElement).toBe(outside);
    expect(useUiStore.getState().contentFocusSeq).toBe(seq);
  });

  it("a command that ran: the content's focus request, as before (the command may have moved its target)", async () => {
    const seq = useUiStore.getState().contentFocusSeq;
    await openPalette();
    act(() => {
      useUiStore.getState().closePalette();
    });
    await settle(5);
    expect(useUiStore.getState().contentFocusSeq).toBe(seq + 1);
    expect(document.activeElement).not.toBe(outside);
  });

  it("Escape with the element gone: the content's focus request", async () => {
    const seq = useUiStore.getState().contentFocusSeq;
    await openPalette();
    outside.remove();
    fireEvent.keyDown(input(), { key: "Escape" });
    await settle(5);
    expect(useUiStore.getState().contentFocusSeq).toBe(seq + 1);
  });
});
