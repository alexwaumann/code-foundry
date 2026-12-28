import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { layoutOf, pane, row, seedLayout, space, tab } from "@/test/shellLayout";

// Each body as a marker naming what it was given: which one mounts is the question here.
vi.mock("@/components/thread/ThreadPane", () => ({ ThreadPane: ({ threadId }: { threadId: string }) => <div data-testid="body" data-body={`thread:${threadId}`} /> }));
const plugin = vi.hoisted(() => ({ ready: false, owner: "", evict: vi.fn() }));
// A view's plugin page: once ready, a page the cache may keep (plugin.owner names its document).
vi.mock("@/components/plugin/DefaultView", async () => {
  const { useCacheablePage } = await import("@/shell/pageCache");
  const { useShellPane } = await import("@/shell/paneContext");
  return { DefaultView: ({ view, tabId, children }: { view: string; tabId: string; children?: React.ReactNode }) => {
    useCacheablePage(tabId, plugin.ready ? plugin.evict : undefined, plugin.owner);
    const pane = useShellPane();
    return plugin.ready ? <div data-testid="body" data-body={view} data-focused={pane?.focused} /> : (children ?? <div data-testid="body" data-body={view} />);
  } };
});
vi.mock("@/components/projects/ProjectsPage", () => ({
  ProjectsPageAt: ({ projectId, workspaceId }: { projectId: string; workspaceId: string }) => <div data-testid="body" data-body={`projects:${projectId}:${workspaceId}`} />,
}));
vi.mock("@/components/compose/Composer", () => ({
  Composer: ({ projectId, noProject }: { projectId: string; noProject?: boolean }) => <div data-testid="body" data-body={`compose:${noProject ? "home" : projectId}`} />,
}));
vi.mock("@/components/diff/DiffView", () => ({
  DiffView: ({ tabId, target }: { tabId: string; target: { worktree: string } }) => <div data-testid="body" data-body={`diff:${tabId}:${target.worktree}`} />,
}));
const focused: string[] = [];
vi.mock("@/shell/commands", () => ({
  focusPaneNow: (id: string) => {
    focused.push(id);
    return Promise.resolve(true);
  },
  focusTabNow: () => Promise.resolve(true),
  closeTabNow: () => Promise.resolve(null),
}));

const { PaneView } = await import("./PaneView");
const { resetLayout } = await import("@/stores/layout");
const { requestPaneFocus, resetShellView } = await import("@/stores/shellView");
const { resetPageKeyboard, takePageKeyboard } = await import("@/shell/pageKeyboard");

const RECT = { x: 0, y: 0, w: 600, h: 400, rail: false };
const tabs = [
  tab("t-th", "thread", "s-1"),
  tab("t-d", "diff", "s-1", { params: { project: "pj", worktree: "/w/pj" } }),
  tab("t-prs", "prs"),
  tab("t-pj", "projects", "", { params: { project: "pj" } }),
  tab("t-c", "compose"),
  tab("t-x", "someday.kind"),
];

async function showing(active: string, focus = "p-1"): Promise<void> {
  await act(async () => {
    await seedLayout(layoutOf([space(row("s-r", [pane("p-1", tabs, active), pane("p-2", [tab("t-o", "prs")])]), focus)]));
  });
}

const bodies = () => screen.queryAllByTestId("body").map((b) => b.getAttribute("data-body"));

beforeEach(() => {
  plugin.ready = false;
  plugin.owner = "";
  focused.length = 0;
  resetLayout();
  resetShellView();
  resetPageKeyboard();
});

afterEach(() => {
  cleanup();
  resetLayout();
});

describe("PaneView", () => {
  it.each([
    ["t-th", "thread:s-1"],
    ["t-d", "diff:t-d:/w/pj"],
    ["t-prs", "prs"],
    ["t-pj", "projects:pj:"],
    ["t-c", "compose:home"],
  ])("mounts only the active tab's body (%s)", async (active, body) => {
    await showing(active);
    render(<PaneView paneId="p-1" rect={RECT} focused />);
    expect(bodies()).toEqual([body]);
  });

  it("a kind this build does not know draws a placeholder, not an error", async () => {
    await showing("t-x");
    render(<PaneView paneId="p-1" rect={RECT} focused />);
    expect(screen.getByTestId("shell-unknown-surface").textContent).toContain("someday.kind");
  });

  it("switching tabs unmounts the old body (a hidden tab holds nothing)", async () => {
    await showing("t-th");
    render(<PaneView paneId="p-1" rect={RECT} focused />);
    await showing("t-prs");
    expect(bodies()).toEqual(["prs"]);
  });

  it("retains only a registered document, keeps it inert and returns to the same node", async () => {
    plugin.ready = true;
    await showing("t-prs");
    render(<PaneView paneId="p-1" rect={RECT} focused />);
    const page = screen.getByTestId("body");
    await showing("t-th");
    expect(bodies()).toEqual(["thread:s-1", "prs"]);
    expect(page.closest("[inert][hidden]")).not.toBeNull();
    expect(page.dataset.focused).toBe("false");
    await showing("t-prs");
    expect(screen.getByTestId("body")).toBe(page);
    expect(page.closest("[inert]")).toBeNull();
    expect(page.dataset.focused).toBe("true");
    plugin.ready = false;
    await showing("t-th");
    expect(bodies()).toEqual(["thread:s-1"]);
  });

  it("parks only approved documents when the pane leaves the grid or folds", async () => {
    plugin.ready = true;
    plugin.owner = "dashboard";
    await showing("t-prs");
    const view = render(<PaneView paneId="p-1" rect={RECT} focused />);
    const page = screen.getByTestId("body");
    view.rerender(<PaneView paneId="p-1" rect={undefined} focused={false} />);
    expect(page.isConnected).toBe(true);
    expect(page.closest("[inert][hidden]")).not.toBeNull();
    expect(screen.queryByTestId("shell-pane")).toBeNull();
    view.rerender(<PaneView paneId="p-1" rect={{ ...RECT, rail: true }} focused={false} />);
    expect(page.isConnected).toBe(true);
    view.rerender(<PaneView paneId="p-1" rect={RECT} focused />);
    expect(screen.getByTestId("body")).toBe(page);
    await showing("t-th");
    view.rerender(<PaneView paneId="p-1" rect={undefined} focused={false} />);
    expect(bodies()).toEqual(["prs"]);
    act(() => { window.dispatchEvent(new Event("cf-page-pressure")); });
    expect(bodies()).toEqual([]);
  });

  it("drops a parked page on memory pressure without disturbing the active tab", async () => {
    plugin.ready = true;
    await showing("t-prs");
    render(<PaneView paneId="p-1" rect={RECT} focused />);
    const page = screen.getByTestId("body");
    act(() => { window.dispatchEvent(new Event("cf-page-pressure")); });
    expect(screen.getByTestId("body")).toBe(page);
    await showing("t-th");
    expect(page.isConnected).toBe(true);
    act(() => { window.dispatchEvent(new Event("cf-page-pressure")); });
    expect(bodies()).toEqual(["thread:s-1"]);
  });

  it("a press in a pane without the focus focuses it (pane.focus); in the focused pane it asks nothing", async () => {
    await showing("t-prs", "p-2");
    render(<PaneView paneId="p-1" rect={RECT} focused={false} />);
    fireEvent.pointerDown(screen.getByTestId("body"));
    expect(focused).toEqual(["p-1"]);
    cleanup();
    await showing("t-prs", "p-1");
    render(<PaneView paneId="p-1" rect={RECT} focused />);
    fireEvent.pointerDown(screen.getByTestId("body"));
    expect(focused).toEqual(["p-1"]);
  });

  it("its body takes the keyboard only for a focus request: never by a press on a blank spot", async () => {
    await showing("t-prs");
    render(<PaneView paneId="p-1" rect={RECT} focused />);
    const body = screen.getByTestId("shell-pane-body");
    // Not focusable: a press on a composer's heading leaves the keyboard in its prompt.
    expect(body.hasAttribute("tabindex")).toBe(false);
    act(() => {
      requestPaneFocus("p-1");
    });
    // The surface has no focus root of its own: the body takes it, for this request only.
    expect(document.activeElement).toBe(body);
    act(() => {
      body.blur();
    });
    expect(body.hasAttribute("tabindex")).toBe(false);
  });

  it("a focus request it serves asks its active tab's page for the keyboard (shell/pageKeyboard.ts); one it does not, nothing", async () => {
    await showing("t-prs");
    render(<PaneView paneId="p-1" rect={RECT} focused />);
    act(() => {
      requestPaneFocus("p-2");
    });
    expect(takePageKeyboard("t-prs")).toBe(false);
    act(() => {
      requestPaneFocus("p-1");
    });
    expect(takePageKeyboard("t-prs")).toBe(true);
  });

  describe("a focus request is served once", () => {
    const RAIL = { x: 0, y: 0, w: 36, h: 400, rail: true };
    const railIcon = () => screen.getByRole("tab", { selected: true });

    it("a remount (full screen ends, a space shown again) leaves the keyboard where the user put it", async () => {
      await showing("t-prs");
      const { unmount } = render(<PaneView paneId="p-1" rect={RECT} focused />);
      act(() => {
        requestPaneFocus("p-1");
      });
      expect(document.activeElement).toBe(screen.getByTestId("shell-pane-body"));
      unmount();
      const elsewhere = document.createElement("input");
      document.body.append(elsewhere);
      elsewhere.focus();
      render(<PaneView paneId="p-1" rect={RECT} focused />);
      expect(document.activeElement).toBe(elsewhere);
      elsewhere.remove();
    });

    it("a request waiting as the pane mounts leaves the keyboard in a dialog that opened since (the update dialog at launch)", async () => {
      await showing("t-prs");
      act(() => {
        requestPaneFocus("p-1");
      });
      const dialog = document.createElement("div");
      dialog.setAttribute("role", "dialog");
      dialog.dataset.state = "open";
      const button = document.createElement("button");
      dialog.append(button);
      document.body.append(dialog);
      button.focus();
      render(<PaneView paneId="p-1" rect={RECT} focused />);
      expect(document.activeElement).toBe(button);
      dialog.remove();
    });

    it("folding to a rail or unfolding again does not replay it", async () => {
      await showing("t-prs");
      const { rerender } = render(<PaneView paneId="p-1" rect={RECT} focused />);
      act(() => {
        requestPaneFocus("p-1");
      });
      const elsewhere = document.createElement("input");
      document.body.append(elsewhere);
      elsewhere.focus();
      rerender(<PaneView paneId="p-1" rect={RAIL} focused />);
      expect(document.activeElement).toBe(elsewhere);
      rerender(<PaneView paneId="p-1" rect={RECT} focused />);
      expect(document.activeElement).toBe(elsewhere);
      elsewhere.remove();
    });

    it("a pane that mounts after its request takes it: a rail's icon first, then the pane it unfolds to", async () => {
      await showing("t-prs");
      const { rerender } = render(<PaneView paneId="p-1" rect={RAIL} focused />);
      act(() => {
        requestPaneFocus("p-1");
      });
      expect(document.activeElement).toBe(railIcon());
      rerender(<PaneView paneId="p-1" rect={RECT} focused />);
      expect(document.activeElement).toBe(screen.getByTestId("shell-pane-body"));
    });

    it("a pane not yet drawn when asked (a new pane for a dropped or opened tab) takes it as it mounts", async () => {
      await showing("t-prs");
      act(() => {
        requestPaneFocus("p-1");
      });
      render(<PaneView paneId="p-1" rect={RECT} focused />);
      expect(document.activeElement).toBe(screen.getByTestId("shell-pane-body"));
    });

    it("a new request after a served one still moves the keyboard", async () => {
      await showing("t-prs");
      render(<PaneView paneId="p-1" rect={RECT} focused />);
      act(() => {
        requestPaneFocus("p-1");
      });
      const body = screen.getByTestId("shell-pane-body");
      act(() => {
        body.blur();
        requestPaneFocus("p-1");
      });
      expect(document.activeElement).toBe(body);
    });
  });
});
