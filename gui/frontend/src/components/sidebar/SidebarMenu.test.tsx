import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { CommandView } from "@/api/command";
import type { DashboardView, PullRequestView } from "@/api/gh";
import { dashboardView } from "@/test/pullRequests";

const m = vi.hoisted(() => ({ startCommandNamed: vi.fn<(name: string) => boolean>(() => true) }));
vi.mock("@/keys/bindings", async (orig) => ({ ...(await orig<typeof import("@/keys/bindings")>()), startCommandNamed: m.startCommandNamed }));

const { SidebarMenu } = await import("./SidebarMenu");
const { TooltipProvider } = await import("@/components/ui/tooltip");
const { useCommandsStore } = await import("@/stores/commands");
const { DASHBOARD_KEY, dashboardResource } = await import("@/stores/gh");
const { HOME, PROJECTS_INDEX, projectPage, useUiStore, workspacePage } = await import("@/stores/ui");

/**
 * The sidebar menu's rows: New thread, Pull Requests and Projects in that order, each running its
 * command as the palette does, current while its page is the focused tab, Pull Requests' review
 * count, and a key only when the command has one. Where a command puts its tab is the daemon's
 * (internal/command, Go tests).
 */

const cmd = (name: string, title: string, keybindings: string[] = []): CommandView => ({ name, title, description: "", category: "View", args: [], keybindings, available: true });
/** One that the daemon says asks for the viewer's review. */
const pr = (number: number, o: Partial<PullRequestView> = {}) =>
  ({ repoSlug: "o/r", number, state: "open", draft: false, title: `PR ${String(number)}`, headSha: "h", reviewRequests: [], latestReviews: [], updatedAtMs: 1, partial: false, nodeId: "", revision: 0, status: "awaiting-review", needs: [{ kind: "review", reason: "requested", pushedSince: false }], ...o }) as unknown as PullRequestView;
const dashboard = (reviewRequested: PullRequestView[], reviewed: PullRequestView[] = []) =>
  dashboardView({ viewer: { login: "me", name: "", url: "" }, reviewRequested, reviewed });

function setDashboard(d: DashboardView | null): void {
  act(() => {
    if (d) dashboardResource.set(DASHBOARD_KEY, { data: d });
    else dashboardResource.store.setState({ entries: {} });
  });
}

function renderMenu() {
  return render(
    <TooltipProvider>
      <SidebarMenu />
    </TooltipProvider>,
  );
}

beforeEach(() => {
  m.startCommandNamed.mockClear();
  useCommandsStore.setState({ commands: [cmd("thread.new", "New Thread", ["cmd+n"]), cmd("pr.dashboard.open", "Show Pull Requests"), cmd("project.open", "Show Projects")] });
  useUiStore.setState({ selection: { kind: "thread", id: "s-1" } });
  setDashboard(null);
});
afterEach(() => {
  cleanup();
});

const current = () => [...screen.getByTestId("sidebar-menu").querySelectorAll('[aria-current="page"]')].map((e) => e.getAttribute("data-testid"));

describe("SidebarMenu: the page rows", () => {
  it.each([
    ["nav-pullrequests", "pr.dashboard.open"],
    ["nav-projects", "project.open"],
  ])("%s runs %s with no args, as the palette does", (testId, command) => {
    renderMenu();
    fireEvent.click(screen.getByTestId(testId));
    expect(m.startCommandNamed).toHaveBeenCalledTimes(1);
    expect(m.startCommandNamed).toHaveBeenCalledWith(command);
  });

  it.each([
    ["a thread", { kind: "thread", id: "s-1" } as const, []],
    ["the composer", HOME, ["sidebar-new-thread"]],
    ["Pull Requests", { kind: "view", name: "pullrequests" } as const, ["nav-pullrequests"]],
    ["the Projects index", PROJECTS_INDEX, ["nav-projects"]],
    ["a project's page", projectPage("api"), ["nav-projects"]],
    ["a workspace's page", workspacePage("w-1"), ["nav-projects"]],
    ["another page", { kind: "view", name: "ember" } as const, []],
  ])("on %s, the current row is %j", (_case, selection, want) => {
    useUiStore.setState({ selection });
    renderMenu();
    expect(current()).toEqual(want);
    for (const id of ["nav-pullrequests", "nav-projects"]) {
      expect(screen.getByTestId(id).className.split(" ").includes("bg-cf-sidebar-row-selected")).toBe((want as readonly string[]).includes(id));
    }
  });

  it("the current row follows the focused tab", () => {
    renderMenu();
    expect(current()).toEqual([]);
    act(() => {
      useUiStore.setState({ selection: { kind: "view", name: "pullrequests" } });
    });
    expect(current()).toEqual(["nav-pullrequests"]);
    act(() => {
      useUiStore.setState({ selection: PROJECTS_INDEX });
    });
    expect(current()).toEqual(["nav-projects"]);
  });
});

describe("SidebarMenu: the Pull Requests count", () => {
  const count = () => screen.queryByTestId("nav-pullrequests-count");

  it.each([
    ["before the dashboard loads", null],
    ["at zero", dashboard([])],
  ])("shows nothing %s", (_case, d) => {
    setDashboard(d);
    renderMenu();
    expect(count()).toBeNull();
    expect(screen.getByTestId("nav-pullrequests").textContent).toBe("Pull Requests");
  });

  it("follows the dashboard as it changes", () => {
    renderMenu();
    expect(count()).toBeNull();
    setDashboard(dashboard([pr(1)]));
    expect(count()?.textContent).toBe("1");
    setDashboard(dashboard([]));
    expect(count()).toBeNull();
  });
});

describe("SidebarMenu: keys", () => {
  it("a key the user bound shows at the right end, before the count, in plain text", () => {
    useCommandsStore.setState((s) => ({ commands: s.commands.map((c) => (c.name === "pr.dashboard.open" ? { ...c, keybindings: ["cmd+shift+p"] } : c.name === "project.open" ? { ...c, keybindings: ["cmd+alt+p"] } : c)) }));
    setDashboard(dashboard([pr(1), pr(2)]));
    renderMenu();
    expect(screen.getByTestId("nav-pullrequests-key").textContent).toBe("⇧⌘P");
    expect(screen.getByTestId("nav-projects-key").textContent).toBe("⌥⌘P");
    const ends = [...screen.getByTestId("nav-pullrequests").querySelectorAll("[data-testid]")].map((e) => e.getAttribute("data-testid"));
    expect(ends).toEqual(["nav-pullrequests-key", "nav-pullrequests-count"]);
    expect(screen.getByTestId("sidebar-menu").querySelector("kbd")).toBeNull();
  });
});
