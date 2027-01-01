import { cleanup, render } from "@testing-library/react";
import { createElement } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { ActionEditor } from "@/components/actions/openActionDialog";
import { AppDialogOutlet } from "@/components/dialog/AppDialogOutlet";
import { AddProject } from "@/components/addproject/openAddProject";
import { NewWorkspace } from "@/components/workspaces/openNewWorkspace";
import { openedDialogs, type DialogDefinition } from "@/lib/openDialog";
import { useUiStore } from "./ui";
import { closeUsage, setSettingsPage, showView, startViewSync, toggleView, useViewsStore } from "./views";
import { requestPaneFocus, requestPaneFocusOverSheets } from "./shellView";

// This window's events stream, which a ShowView may name.
vi.mock("@/api/events", async (orig) => ({ ...(await orig<typeof import("@/api/events")>()), currentClientId: () => "w1" }));
vi.mock("@/api/command", async (orig) => ({ ...(await orig<typeof import("@/api/command")>()), ...(await import("@/test/daemonFakes")).commandFakes }));
const { invocationsOf, resetDaemon } = await import("@/test/daemonFakes");

// jsdom has no scrollIntoView, which the Add Project dialog's folder list (cmdk) calls as it draws.
if (typeof Element.prototype.scrollIntoView !== "function") Element.prototype.scrollIntoView = () => undefined;

/** The props of the dialog of `definition` that shows, as a call opened it (lib/openDialog.ts); undefined for none. */
const shownWith = (definition: DialogDefinition<never, void>) => openedDialogs.getState().find((e) => e.open && e.definition === (definition as unknown))?.props;

const closedPalette = { open: false, query: "", commandName: null, page: "commands" as const, returnTo: "content" as const };

describe("showView", () => {
  // pr.dashboard.open and project.open open their tab in the layout and send no ShowView; neither
  // do the item verbs, whose old names were panel.*.
  it.each(["pullrequests", "projects", "panel.file", "panel.diff", "panel.pr", "panel.mcp", "panel.gallery"])("%s is no view: ignored", (name) => {
    useUiStore.setState({ selection: { kind: "thread", id: "a" } });
    useViewsStore.setState({ settingsOpen: true, helpOpen: false });
    expect(showView(name, { project: "r1" })).toBe(false);
    expect(useUiStore.getState().selection).toEqual({ kind: "thread", id: "a" });
    expect(useViewsStore.getState().settingsOpen).toBe(true);
  });

  it("\"dashboard\" (removed) is an unknown name: ignored", () => {
    useUiStore.setState({ selection: { kind: "thread", id: "a" } });
    useViewsStore.setState({ settingsOpen: true, helpOpen: false });
    expect(showView("dashboard")).toBe(false);
    expect(useUiStore.getState().selection).toEqual({ kind: "thread", id: "a" });
    expect(useViewsStore.getState().settingsOpen).toBe(true);
  });

  it("\"settings.<page>\" opens settings on that page, and moves an open one there (settings.open --page)", () => {
    useViewsStore.setState({ settingsOpen: false, usageOpen: true, themesOpen: false, helpOpen: false });
    expect(showView("settings.memory")).toBe(true);
    expect(useViewsStore.getState()).toMatchObject({ settingsOpen: true, settingsPage: "memory", usageOpen: false });
    expect(showView("settings.skills")).toBe(true);
    expect(useViewsStore.getState()).toMatchObject({ settingsOpen: true, settingsPage: "skills" });
  });

  it("\"settings.<page>\" with a setting opens that page and brings the row into view, focusing its editor once drawn (settings.open --setting)", () => {
    const frames: FrameRequestCallback[] = [];
    vi.stubGlobal("requestAnimationFrame", (cb: FrameRequestCallback) => frames.push(cb));
    const scrolled = vi.fn();
    try {
      useViewsStore.setState({ settingsOpen: false, usageOpen: false, themesOpen: false, helpOpen: false });
      expect(showView("settings.layout", { setting: "layout.threads_open_as" })).toBe(true);
      expect(useViewsStore.getState()).toMatchObject({ settingsOpen: true, settingsPage: "layout" });
      // The page has not drawn the row yet: it tries again on the next frame.
      frames.shift()?.(0);
      expect(frames).toHaveLength(1);
      const row = document.createElement("div");
      row.dataset.setting = "layout.threads_open_as";
      row.scrollIntoView = scrolled;
      const editor = document.createElement("button");
      editor.setAttribute("role", "combobox");
      row.append(editor);
      document.body.append(row);
      frames.shift()?.(0);
      expect(scrolled).toHaveBeenCalledOnce();
      expect(document.activeElement).toBe(editor);
      expect(frames).toHaveLength(0);
      row.remove();
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it("\"project.add\" opens the Add Project dialog on On this Mac, to stay where the window is", async () => {
    render(createElement(AppDialogOutlet));
    expect(showView("project.add")).toBe(true);
    await vi.waitFor(() => {
      expect(shownWith(AddProject)).toMatchObject({ tab: "local", stay: true, asked: null });
    });
    cleanup();
  });

  it("\"project.add\" from a page's click opens on the tab asked, only in the window named, which answers the page", async () => {
    render(createElement(AppDialogOutlet));
    expect(showView("project.add", { tab: "github", id: "d1", window: "w2" })).toBe(true);
    await Promise.resolve();
    expect(shownWith(AddProject)).toBeUndefined();
    expect(showView("project.add", { tab: "github", id: "d1", window: "w1" })).toBe(true);
    await vi.waitFor(() => {
      expect(shownWith(AddProject)).toMatchObject({ tab: "github", stay: true, asked: { asked: { id: "d1", window: "w1" } } });
    });
    cleanup();
  });

  it("\"workspace.new\" opens its dialog", async () => {
    render(createElement(AppDialogOutlet));
    expect(showView("workspace.new", { name: "shop" })).toBe(true);
    await vi.waitFor(() => {
      expect(shownWith(NewWorkspace)).toMatchObject({ name: "shop", asked: null });
    });
    cleanup();
  });

  it.each([
    ["action.add", { project: "r1", name: "Lint", icon: "lint", "on-worktree-create": "true" }, { mode: "new", projectId: "r1", from: "projects", given: { name: "Lint", icon: "lint", onWorktreeCreate: true } }],
    ["action.edit", { action: "a-1", project: "r1" }, { mode: "edit", actionId: "a-1", projectId: "r1", from: "projects", given: {} }],
  ] as const)("\"%s\" opens the action editor on what the call gave", async (name, params, target) => {
    // The app's outlet: its going at the end takes down what it drew (owner-gone).
    render(createElement(AppDialogOutlet));
    expect(showView(name, params)).toBe(true);
    await vi.waitFor(() => {
      expect(openedDialogs.getState().find((e) => e.open && e.definition === (ActionEditor as unknown))?.props).toEqual({ target, asked: null });
    });
    cleanup();
  });

  // A dialog that the window cannot show for a caller's ask says why, which the daemon tells the
  // caller as unavailable: declined alone would say that the user closed it.
  it.each([
    ["thread.move", { thread: "s-nowhere" }, "the window does not list that thread yet"],
    ["thread.snooze", { thread: "" }, "the call named no thread to snooze"],
    ["space.remove", { space: "sp-nowhere" }, "the window does not have that space yet"],
    ["worktree.delete", { project: "r-nowhere", worktree: "/w/nowhere" }, "the window does not have that worktree yet"],
    ["worktree.cleanup", { project: "r-nowhere", worktree: "/w/nowhere" }, "the window does not have those worktrees yet"],
    ["project.publish", { project: "r-nowhere" }, "the window does not list that project yet"],
    ["action.edit", { project: "r1" }, "the call named no project or action for the editor"],
    ["pr.merge", { repo: "o/r" }, "the call named no pull request"],
    ["pr.review", { number: "7" }, "the call named no pull request"],
  ] as const)("%s that cannot show answers why", async (name, params, why) => {
    resetDaemon();
    expect(showView(name, { ...params, id: "d1", window: "w1" })).toBe(true);
    await vi.waitFor(() => {
      expect(invocationsOf("dialog.answered").map((i) => i.args)).toEqual([{ dialog: "d1", window: "w1", answer: "declined", value: why }]);
    });
  });
});

describe("the usage page", () => {
  beforeEach(() => {
    useViewsStore.setState({ settingsOpen: false, usageOpen: false, helpOpen: false });
    useUiStore.setState({ selection: { kind: "thread", id: "a" }, promptFocusSeq: 0, palette: closedPalette });
  });
  const views = () => {
    const { settingsOpen, usageOpen, helpOpen } = useViewsStore.getState();
    return { settingsOpen, usageOpen, helpOpen };
  };

  it.each(["usage", "settings"] as const)("a ShowView of %s only shows: the page stays open when it is open already", (name) => {
    const key = name === "usage" ? "usageOpen" : "settingsOpen";
    expect(showView(name)).toBe(true);
    expect(views()[key]).toBe(true);
    expect(showView(name)).toBe(true);
    expect(views()[key]).toBe(true);
    expect(useUiStore.getState().promptFocusSeq).toBe(0);
  });

  it("a second ShowView of settings keeps the page it shows", () => {
    showView("settings");
    setSettingsPage("appearance");
    showView("settings");
    expect(useViewsStore.getState().settingsPage).toBe("appearance");
  });

  it.each(["usage", "settings"] as const)("the window's own %s key toggles: opens, then closes and hands focus back to the terminal", (name) => {
    const key = name === "usage" ? "usageOpen" : "settingsOpen";
    expect(toggleView(name)).toBe(true);
    expect(views()).toEqual({ settingsOpen: name === "settings", usageOpen: name === "usage", helpOpen: false });
    expect(useUiStore.getState().promptFocusSeq).toBe(0);
    expect(toggleView(name)).toBe(true);
    expect(views()[key]).toBe(false);
    expect(useUiStore.getState().promptFocusSeq).toBe(1);
  });

  it.each([
    ["settings over help", { helpOpen: true }, "settings", { settingsOpen: true, usageOpen: false, helpOpen: false }],
    ["usage over settings", { settingsOpen: true, helpOpen: true }, "usage", { settingsOpen: false, usageOpen: true, helpOpen: false }],
    ["settings over usage", { usageOpen: true }, "settings", { settingsOpen: true, usageOpen: false, helpOpen: false }],
  ])("%s", (_name, before, view, want) => {
    useViewsStore.setState(before);
    showView(view);
    expect(views()).toEqual(want);
  });

  it("themes (theme.open, the Themes body of the settings sheet) over usage", () => {
    useViewsStore.setState({ usageOpen: true, themesOpen: false });
    showView("themes");
    expect(useViewsStore.getState()).toMatchObject({ themesOpen: true, settingsOpen: false, usageOpen: false });
    useViewsStore.setState({ themesOpen: false });
  });

  it("closeUsage closes it and refocuses the selection's terminal", () => {
    useViewsStore.setState({ usageOpen: true });
    closeUsage();
    expect(views().usageOpen).toBe(false);
    expect(useUiStore.getState().promptFocusSeq).toBe(1);
  });

  it("a terminal this window started under it asks for the keyboard: it closes, as the settings sheet; any other pane request leaves it", () => {
    const stop = startViewSync();
    try {
      useViewsStore.setState({ usageOpen: true });
      // A late request (a clicked row's tab drawn after the sheet opened) leaves it.
      requestPaneFocus("p-2");
      expect(views().usageOpen).toBe(true);
      requestPaneFocusOverSheets("p-2");
      expect(views().usageOpen).toBe(false);
      useViewsStore.setState({ settingsOpen: true });
      requestPaneFocusOverSheets("p-2");
      expect(views().settingsOpen).toBe(false);
    } finally {
      stop();
    }
  });

  it("a selection change closes it", () => {
    const stop = startViewSync();
    try {
      useViewsStore.setState({ usageOpen: true });
      useUiStore.getState().select({ kind: "thread", id: "a" }); // same selection: stays open
      expect(views().usageOpen).toBe(true);
      useUiStore.getState().select({ kind: "thread", id: "b" });
      expect(views().usageOpen).toBe(false);
    } finally {
      stop();
    }
  });

  it("the classic panels' verbs are gone: their names are no view, and it stays up", () => {
    useViewsStore.setState({ usageOpen: true });
    const before = useUiStore.getState().selection;
    for (const name of ["panel.toggle", "panel.expand", "panel.new-tab", "panel.split", "bottom.toggle"]) expect(showView(name)).toBe(false);
    expect(views().usageOpen).toBe(true);
    expect(useUiStore.getState().selection).toBe(before);
  });
});

