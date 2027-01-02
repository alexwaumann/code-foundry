import { act, cleanup, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { ProjectView } from "@/api/project";
import type { WorkspaceView } from "@/api/workspace";
import { emptyProjects, useProjectsStore } from "@/stores/projects";
import { emptyWorkspaces, useWorkspacesStore } from "@/stores/workspaces";
import { ProjectsTab } from "./ProjectsTab";

// What draws each view is DefaultView's (DefaultView.test.tsx): here, which view and target the tab's params name.
vi.mock("@/components/plugin/DefaultView", () => ({
  DefaultView: (p: { view: string; target?: string; location: unknown; keep?: unknown }) => (
    <p data-testid="view">{`${p.view} ${p.target ?? "-"} ${JSON.stringify(p.location)} ${p.keep ? "keeps" : "-"}`}</p>
  ),
}));

const shown = () => screen.getByTestId("view").textContent;
const setProjects = (ids: string[]) => {
  act(() => { useProjectsStore.setState({ byId: Object.fromEntries(ids.map((id) => [id, { id, name: id } as ProjectView])), order: ids, loaded: true }); });
};
const setWorkspaces = (ids: string[]) => {
  act(() => { useWorkspacesStore.setState({ byId: Object.fromEntries(ids.map((id) => [id, { id, name: id } as WorkspaceView])), order: ids, loaded: true }); });
};

beforeEach(() => {
  useProjectsStore.setState({ ...emptyProjects, loaded: false });
  useWorkspacesStore.setState({ ...emptyWorkspaces, loaded: false });
});
afterEach(cleanup);

it("draws the overview, a project's page with its row, or a workspace's page, as the params say", () => {
  setProjects(["p1"]);
  setWorkspaces(["w1"]);
  const tab = render(<ProjectsTab tabId="t" params={{}} />);
  expect(shown()).toBe("projects - null -");
  tab.rerender(<ProjectsTab tabId="t" params={{ project: "p1", worktree: "/w/x" }} />);
  expect(shown()).toBe('project project:p1 {"worktree":"/w/x"} keeps');
  tab.rerender(<ProjectsTab tabId="t" params={{ workspace: "w1" }} />);
  expect(shown()).toBe("workspace workspace:w1 null -");
});

it("draws the overview once a project or a workspace that the tab shows goes, whoever draws it", () => {
  setProjects(["p1"]);
  setWorkspaces(["w1"]);
  const tab = render(<ProjectsTab tabId="t" params={{ project: "p1" }} />);
  setProjects([]);
  expect(shown()).toBe("projects - null -");
  tab.rerender(<ProjectsTab tabId="t" params={{ workspace: "w1" }} />);
  expect(shown()).toBe("workspace workspace:w1 null -");
  setWorkspaces([]);
  expect(shown()).toBe("projects - null -");
});

it("draws the page of a project that the window has not heard of yet, as one just added", () => {
  setProjects([]);
  render(<ProjectsTab tabId="t" params={{ project: "p-new" }} />);
  expect(shown()).toBe("project project:p-new null keeps");
  setProjects(["p-new"]);
  expect(shown()).toBe("project project:p-new null keeps");
});
