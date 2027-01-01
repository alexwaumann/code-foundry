import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ProjectView } from "@/api/project";
import { selectAddedProject } from "./addProject";
import { useProjectsStore } from "./projects";
import { showProjectOnProjectsPage } from "./projectsPage";

vi.mock("./projectsPage", () => ({ showWorkspacePage: vi.fn(), showProjectOnProjectsPage: vi.fn(() => true) }));

const project = (id: string): ProjectView => ({ id, path: `/Users/dev/src/${id}`, name: id, defaultBranch: "main", githubSlug: "", remotes: [], git: true, worktrees: [] });

// What the Add Project dialog does once it added a project, when the window is to show it
// (components/addproject/AddProjectDialog.test.tsx has the dialog's own part).
describe("selectAddedProject", () => {
  beforeEach(() => {
    useProjectsStore.setState({ byId: {}, order: [] });
  });
  afterEach(() => {
    vi.clearAllMocks();
    vi.useRealTimers();
  });

  it("shows a project the store has on the Projects page", () => {
    useProjectsStore.setState({ byId: { web: project("web") }, order: ["web"] });
    selectAddedProject("web");
    expect(showProjectOnProjectsPage).toHaveBeenCalledWith("web");
  });

  it("waits for the project event before showing it", () => {
    selectAddedProject("web");
    expect(showProjectOnProjectsPage).not.toHaveBeenCalled();
    useProjectsStore.setState({ byId: { web: project("web") }, order: ["web"] });
    expect(showProjectOnProjectsPage).toHaveBeenCalledWith("web");
  });

  it("gives up after its time: a project that arrives later is not shown", () => {
    vi.useFakeTimers();
    selectAddedProject("web", 100);
    vi.advanceTimersByTime(150);
    useProjectsStore.setState({ byId: { web: project("web") }, order: ["web"] });
    expect(showProjectOnProjectsPage).not.toHaveBeenCalled();
  });
});
