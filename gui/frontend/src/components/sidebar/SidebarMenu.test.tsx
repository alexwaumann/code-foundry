import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { CommandView } from "@/api/command";
import type { DashboardView, PullRequestView } from "@/api/gh";

const m = vi.hoisted(() => ({ startCommandNamed: vi.fn<(name: string) => boolean>(() => true) }));
vi.mock("@/keys/bindings", async (orig) => ({ ...(await orig<typeof import("@/keys/bindings")>()), startCommandNamed: m.startCommandNamed }));

const { SidebarMenu } = await import("./SidebarMenu");
const { TooltipProvider } = await import("@/components/ui/tooltip");
const { useCommandsStore } = await import("@/stores/commands");
const { DASHBOARD_KEY, dashboardResource } = await import("@/stores/gh");
const { HOME, PROJECTS_INDEX, projectPage, useUiStore, workspacePage } = await import("@/stores/ui");

/**
 * The sidebar menu's rows (docs/notes/sidebar-page-rows.md): New thread, Pull Requests and
 * Projects in that order, each running its command as the palette does, current while its page
 * is the focused tab, Pull Requests' review count, and a key only when the command has one. Where
 * a command puts its tab is the daemon's (internal/command, Go tests).
 */

const cmd = (name: string, title: string, keybindings: string[] = []): CommandView => ({ name, title, description: "", category: "View", args: [], keybindings, available: true });
const pr = (number: number, o: Partial<PullRequestView> = {}) =>
  ({ repoSlug: "o/r", number, state: "open", draft: false, title: `PR ${String(number)}`, headSha: "h", reviewRequests: [], latestReviews: [], updatedAtMs: 1, partial: false, ...o }) as unknown as PullRequestView;
const dashboard = (reviewRequested: PullRequestView[], reviewed: PullRequestView[] = []) =>
  ({ viewer: { login: "me" }, authored: [], reviewRequested, reviewed, recentlyMerged: [] }) as unknown as DashboardView;

function setDashboard(d: DashboardView | null): void {
  act(() => {
    dashboardResource.store.setState({ entries: d ? { [DASHBOARD_KEY]: { data: d, error: null, loading: false } } : {} });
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
  useCommandsStore.setState({ commands: [cmd("thread.new", "New Thread", ["cmd+n"]), cmd("view.pullrequests", "Show Pull Requests"), cmd("view.projects", "Show Projects")] });
  useUiStore.setState({ selection: { kind: "thread", id: "s-1" } });
  setDashboard(null);
});
afterEach(() => {
  cleanup();
});

const rows = () => [...screen.getByTestId("sidebar-menu").querySelectorAll("[data-testid^='sidebar-new-thread'],[data-testid^='nav-']")].filter((e) => e.tagName === "BUTTON").map((e) => e.getAttribute("data-testid"));
const current = () => [...screen.getByTestId("sidebar-menu").querySelectorAll('[aria-current="page"]')].map((e) => e.getAttribute("data-testid"));

describe("SidebarMenu: the page rows", () => {
  it("lists New thread, Pull Requests and Projects in that order, Pull Requests and Projects under the Pages nav", () => {
    renderMenu();
    expect(rows()).toEqual(["sidebar-new-thread", "nav-pullrequests", "nav-projects"]);
    const nav = screen.getByRole("navigation", { name: "Pages" });
    expect(nav.contains(screen.getByTestId("nav-pullrequests"))).toBe(true);
    expect(nav.contains(screen.getByTestId("nav-projects"))).toBe(true);
    expect(screen.getByTestId("nav-pullrequests").textContent).toBe("Pull Requests");
    expect(screen.getByTestId("nav-projects").textContent).toBe("Projects");
  });

  it.each([
    ["nav-pullrequests", "view.pullrequests"],
    ["nav-projects", "view.projects"],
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

  it("is the page's Needs your review count: requested reviews and the viewer's stale ones, plain muted text", () => {
    // Two requested; one the viewer reviewed on an older commit; one reviewed on the head (not counted).
    setDashboard(
      dashboard(
        [pr(1), pr(2)],
        [pr(3, { latestReviews: [{ author: "me", state: "approved", commitSha: "old" }] as never }), pr(4, { latestReviews: [{ author: "me", state: "approved", commitSha: "h" }] as never })],
      ),
    );
    renderMenu();
    expect(count()?.textContent).toBe("3");
    expect(count()?.tagName).toBe("SPAN");
    expect(count()?.className).toContain("tabular-nums");
    expect(count()?.className).toContain("text-cf-sidebar-muted-foreground/70");
    expect(count()?.className).not.toMatch(/rounded|bg-|warning/);
    // A screen reader hears what the number counts.
    expect(screen.getByRole("button", { name: "Pull Requests, 3 to review" })).toBe(screen.getByTestId("nav-pullrequests"));
  });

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

  it("Projects has no count", () => {
    setDashboard(dashboard([pr(1)]));
    renderMenu();
    expect(screen.queryByTestId("nav-projects-count")).toBeNull();
  });
});

describe("SidebarMenu: keys", () => {
  it("no key on the page rows while their commands have none (they have no default)", () => {
    renderMenu();
    expect(screen.queryByTestId("nav-pullrequests-key")).toBeNull();
    expect(screen.queryByTestId("nav-projects-key")).toBeNull();
  });

  it("a key the user bound shows at the right end, before the count, in plain text", () => {
    useCommandsStore.setState((s) => ({ commands: s.commands.map((c) => (c.name === "view.pullrequests" ? { ...c, keybindings: ["cmd+shift+p"] } : c.name === "view.projects" ? { ...c, keybindings: ["cmd+alt+p"] } : c)) }));
    setDashboard(dashboard([pr(1), pr(2)]));
    renderMenu();
    expect(screen.getByTestId("nav-pullrequests-key").textContent).toBe("⇧⌘P");
    expect(screen.getByTestId("nav-projects-key").textContent).toBe("⌥⌘P");
    const ends = [...screen.getByTestId("nav-pullrequests").querySelectorAll("[data-testid]")].map((e) => e.getAttribute("data-testid"));
    expect(ends).toEqual(["nav-pullrequests-key", "nav-pullrequests-count"]);
    expect(screen.getByTestId("sidebar-menu").querySelector("kbd")).toBeNull();
  });
});
