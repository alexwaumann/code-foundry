import { beforeEach, describe, expect, it, vi } from "vitest";
import { useActionDialogStore } from "./actionDialog";
import { useAddProjectStore } from "./addProject";
import { useNewWorkspaceDialogStore } from "./workspaceActions";
import { useUiStore } from "./ui";
import { setSettingsPage, showView, startViewSync, toggleView, useViewsStore } from "./views";
import { requestPaneFocus, requestPaneFocusOverSheets } from "./shellView";

// This window's events stream, which a ShowView may name.
vi.mock("@/api/events", async (orig) => ({ ...(await orig<typeof import("@/api/events")>()), currentClientId: () => "w1" }));
vi.mock("@/api/command", async (orig) => ({ ...(await orig<typeof import("@/api/command")>()), ...(await import("@/test/daemonFakes")).commandFakes }));
const { invocationsOf, resetDaemon } = await import("@/test/daemonFakes");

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
    useViewsStore.setState({ settingsOpen: false, themesOpen: false, helpOpen: false });
    expect(showView("settings.memory")).toBe(true);
    expect(useViewsStore.getState()).toMatchObject({ settingsOpen: true, settingsPage: "memory" });
    expect(showView("settings.skills")).toBe(true);
    expect(useViewsStore.getState()).toMatchObject({ settingsOpen: true, settingsPage: "skills" });
  });

  it("\"settings.<page>\" with a setting opens that page and brings the row into view, focusing its editor once drawn (settings.open --setting)", () => {
    const frames: FrameRequestCallback[] = [];
    vi.stubGlobal("requestAnimationFrame", (cb: FrameRequestCallback) => frames.push(cb));
    const scrolled = vi.fn();
    try {
      useViewsStore.setState({ settingsOpen: false, themesOpen: false, helpOpen: false });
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

  it("\"project.add\" opens the Add Project dialog on Local folder, to stay where the window is", async () => {
    useAddProjectStore.setState({ open: false, tab: "github", stay: false });
    expect(showView("project.add")).toBe(true);
    await vi.waitFor(() => {
      expect(useAddProjectStore.getState()).toMatchObject({ open: true, tab: "local", stay: true });
    });
  });

  it("\"project.add\" from a page's click opens on the tab asked, only in the window named, which answers the page", async () => {
    useAddProjectStore.setState({ open: false, tab: "local", stay: false, asked: null });
    expect(showView("project.add", { tab: "github", id: "d1", window: "w2" })).toBe(true);
    await Promise.resolve();
    expect(useAddProjectStore.getState().open).toBe(false);
    expect(showView("project.add", { tab: "github", id: "d1", window: "w1" })).toBe(true);
    await Promise.resolve();
    expect(useAddProjectStore.getState()).toMatchObject({ open: true, tab: "github", stay: true, asked: { id: "d1", window: "w1" } });
  });

  it("\"workspace.new\" and \"action.add\" and \"action.edit\" open their dialogs", async () => {
    useNewWorkspaceDialogStore.setState({ open: false });
    useActionDialogStore.setState({ editor: null });
    expect(showView("workspace.new", { name: "shop" })).toBe(true);
    await vi.waitFor(() => {
      expect(useNewWorkspaceDialogStore.getState()).toMatchObject({ open: true, name: "shop", asked: null });
    });
    expect(showView("action.add", { project: "r1", name: "Lint", icon: "lint", "on-worktree-create": "true" })).toBe(true);
    await vi.waitFor(() => {
      expect(useActionDialogStore.getState().editor).toEqual({ mode: "new", projectId: "r1", from: "projects", given: { name: "Lint", icon: "lint", onWorktreeCreate: true } });
    });
    useActionDialogStore.setState({ editor: null });
    expect(showView("action.edit", { action: "a-1", project: "r1" })).toBe(true);
    await vi.waitFor(() => {
      expect(useActionDialogStore.getState().editor).toEqual({ mode: "edit", actionId: "a-1", projectId: "r1", from: "projects", given: {} });
    });
  });

  // A dialog that the window cannot show for a caller's ask says why, which the daemon tells the
  // caller as unavailable: declined alone would say that the user closed it.
  it.each([
    ["thread.move", { thread: "s-nowhere" }, "the window does not list that thread yet"],
    ["thread.snooze", { thread: "" }, "the call named no thread to snooze"],
    ["space.remove", { space: "sp-nowhere" }, "the window does not have that space yet"],
    ["project.publish", { project: "r-nowhere" }, "the window does not list that project yet"],
    ["action.edit", { project: "r1" }, "the call named no project or action for the editor"],
    ["pr.merge", { repo: "o/r" }, "the call named no pull request"],
    ["pr.review", { number: "7" }, "the call named no pull request"],
  ] as const)("%s that cannot show answers why", async (name, params, why) => {
    resetDaemon();
    useActionDialogStore.setState({ editor: null });
    expect(showView(name, { ...params, id: "d1", window: "w1" })).toBe(true);
    await vi.waitFor(() => {
      expect(invocationsOf("dialog.answered").map((i) => i.args)).toEqual([{ dialog: "d1", window: "w1", answer: "declined", value: why }]);
    });
  });
});

describe("the settings sheet", () => {
  beforeEach(() => {
    useViewsStore.setState({ settingsOpen: false, themesOpen: false, helpOpen: false });
    useUiStore.setState({ selection: { kind: "thread", id: "a" }, promptFocusSeq: 0, palette: closedPalette });
  });
  const views = () => {
    const { settingsOpen, helpOpen } = useViewsStore.getState();
    return { settingsOpen, helpOpen };
  };

  it("a ShowView of settings only shows: the page stays open when it is open already", () => {
    expect(showView("settings")).toBe(true);
    expect(views().settingsOpen).toBe(true);
    expect(showView("settings")).toBe(true);
    expect(views().settingsOpen).toBe(true);
    expect(useUiStore.getState().promptFocusSeq).toBe(0);
  });

  it("a second ShowView of settings keeps the page it shows", () => {
    showView("settings");
    setSettingsPage("appearance");
    showView("settings");
    expect(useViewsStore.getState().settingsPage).toBe("appearance");
  });

  it("the window's own settings key toggles: opens, then closes and hands focus back to the terminal", () => {
    expect(toggleView("settings")).toBe(true);
    expect(views()).toEqual({ settingsOpen: true, helpOpen: false });
    expect(useUiStore.getState().promptFocusSeq).toBe(0);
    expect(toggleView("settings")).toBe(true);
    expect(views().settingsOpen).toBe(false);
    expect(useUiStore.getState().promptFocusSeq).toBe(1);
  });

  it("settings over help", () => {
    useViewsStore.setState({ helpOpen: true });
    showView("settings");
    expect(views()).toEqual({ settingsOpen: true, helpOpen: false });
  });

  // usage.open opens a tab of the layout and sends no ShowView: "usage" is no view.
  it("\"usage\" is no view: ignored, and the sheet stays", () => {
    useViewsStore.setState({ settingsOpen: true });
    expect(showView("usage")).toBe(false);
    expect(views().settingsOpen).toBe(true);
  });

  it("a terminal this window started under it asks for the keyboard: it closes; any other pane request leaves it", () => {
    const stop = startViewSync();
    try {
      useViewsStore.setState({ settingsOpen: true });
      // A late request (a clicked row's tab drawn after the sheet opened) leaves it.
      requestPaneFocus("p-2");
      expect(views().settingsOpen).toBe(true);
      requestPaneFocusOverSheets("p-2");
      expect(views().settingsOpen).toBe(false);
    } finally {
      stop();
    }
  });

  it("a selection change closes it", () => {
    const stop = startViewSync();
    try {
      useViewsStore.setState({ settingsOpen: true });
      useUiStore.getState().select({ kind: "thread", id: "a" }); // same selection: stays open
      expect(views().settingsOpen).toBe(true);
      useUiStore.getState().select({ kind: "thread", id: "b" });
      expect(views().settingsOpen).toBe(false);
    } finally {
      stop();
    }
  });

  it("the classic panels' verbs are gone: their names are no view, and it stays up", () => {
    useViewsStore.setState({ settingsOpen: true });
    const before = useUiStore.getState().selection;
    for (const name of ["panel.toggle", "panel.expand", "panel.new-tab", "panel.split", "bottom.toggle"]) expect(showView(name)).toBe(false);
    expect(views().settingsOpen).toBe(true);
    expect(useUiStore.getState().selection).toBe(before);
  });
});
