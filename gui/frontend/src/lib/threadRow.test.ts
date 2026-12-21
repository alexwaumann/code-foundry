// @vitest-environment node
import { describe, expect, it } from "vitest";
import { canNewLike, canRunElsewhere, modelLabel, NO_PROJECT, projectOfPath, threadRowModel, worktreeBranch, type ProjectLookup, type ThreadPlaceInput, type WorkspaceLookup } from "./threadRow";

const projects: ProjectLookup & { order: string[] } = {
  order: ["api", "notes", "web"],
  byId: {
    web: {
      name: "web",
      worktrees: [
        { path: "/src/web", branch: "main", head: "aaaaaaa1", isMain: true },
        { path: "/wt/web/cf-login", branch: "cf/login", head: "bbbbbbb2", isMain: false },
        { path: "/wt/web/detached", branch: "", head: "c0ffee0012", isMain: false },
        // Mid-rebase: HEAD is detached, the daemon names the branch being rebased.
        { path: "/wt/web/rebasing", branch: "", head: "5a53c56789", isMain: false, status: { operationBranch: "chore/cafe-menu" } },
      ],
    },
    api: { name: "api", worktrees: [{ path: "/wt/api/cf-login", branch: "cf/login", head: "ddddddd4" }] },
    // A project without git: one checkout with no branch or head.
    notes: { name: "notes", git: false, worktrees: [{ path: "/Users/dev/writing", branch: "", head: "", isMain: true }] },
  },
};
const workspaces: WorkspaceLookup = { byId: { "w-1": { name: "login" } } };

describe("threadRowModel", () => {
  it.each<[string, ThreadPlaceInput, Partial<ReturnType<typeof threadRowModel>>]>([
    ["a single-project thread: the project", { projectId: "web", worktreePath: "/src/web", workspaceId: "", pendingWorktreePath: "" }, { project: "web", branch: "main", set: null, movingTo: null, worktree: false }],
    [
      "a single-project thread with a workspace reference: unchanged",
      { projectId: "web", worktreePath: "/wt/web/cf-login", workspaceId: "w-1", pendingWorktreePath: "", projectCount: 1 },
      { project: "web", branch: "cf/login", set: null, worktree: true },
    ],
    [
      "several projects with a workspace in worktree mode: its name and the cwd's branch, read from HEAD, not the one it was created for",
      { projectId: "web", worktreePath: "/wt/web/cf-login", workspaceId: "w-1", pendingWorktreePath: "", projectCount: 3, branch: "feat/x", createdWorktree: true },
      { project: "web", branch: "cf/login", set: "login", worktree: true },
    ],
    [
      "several projects without a workspace, in place: N projects and the cwd's branch",
      { projectId: "web", worktreePath: "/src/web", workspaceId: "", pendingWorktreePath: "", projectCount: 2, branch: "", createdWorktree: false },
      { project: "web", branch: "main", set: "2 projects" },
    ],
    [
      "a thread in its workspace's folder: the workspace's name, no checkout branch in place",
      { projectId: "", worktreePath: "/Users/dev/.code-foundry/workspaces/w-1", workspaceId: "w-1", pendingWorktreePath: "", projectCount: 2, branch: "", createdWorktree: false },
      { project: "login", branch: "", set: "login" },
    ],
    [
      "a queued move names the target checkout's project",
      { projectId: "web", worktreePath: "/wt/web/cf-login", workspaceId: "w-1", pendingWorktreePath: "/wt/api/cf-login", projectCount: 2, branch: "cf/login", createdWorktree: true },
      { project: "web", branch: "cf/login", set: "login", movingTo: "api", worktree: true },
    ],
    [
      "a pending path equal to the cwd is no move",
      { projectId: "api", worktreePath: "/wt/api/cf-login", workspaceId: "", pendingWorktreePath: "/wt/api/cf-login" },
      { project: "api", branch: "cf/login", movingTo: null, worktree: false },
    ],
    [
      "an unknown workspace names its id",
      { projectId: "api", worktreePath: "/wt/api/cf-login", workspaceId: "w-gone", pendingWorktreePath: "", projectCount: 2, branch: "cf/login", createdWorktree: true },
      { project: "api", branch: "cf/login", set: "w-gone" },
    ],
    ["a detached head shows the short head", { projectId: "web", worktreePath: "/wt/web/detached", workspaceId: "", pendingWorktreePath: "" }, { project: "web", branch: "c0ffee0", worktree: true }],
    ["mid-rebase shows the branch being rebased, not the head", { projectId: "web", worktreePath: "/wt/web/rebasing", workspaceId: "", pendingWorktreePath: "" }, { project: "web", branch: "chore/cafe-menu", worktree: true }],
    ["an unknown project falls back to its id and the path", { projectId: "gone", worktreePath: "/elsewhere/thing", workspaceId: "", pendingWorktreePath: "" }, { project: "gone", branch: "thing", worktree: false }],
    [
      "an older row without a project id inside a project is placed by its path",
      { projectId: "", worktreePath: "/src/web/docs", workspaceId: "", pendingWorktreePath: "" },
      { project: "web", branch: "docs", worktree: false },
    ],
  ])("%s", (_name, s, want) => {
    expect(threadRowModel(s, projects, workspaces)).toMatchObject({ noGit: false, noProject: false, set: null, movingTo: null, ...want });
  });

  it("a thread without a project: No project, no branch, no worktree", () => {
    const s = { projectId: "", worktreePath: "/Users/dev", workspaceId: "", pendingWorktreePath: "" };
    expect(threadRowModel(s, projects, workspaces)).toEqual({ project: NO_PROJECT, noProject: true, branch: "", noGit: false, set: null, movingTo: null, worktree: false, place: null });
  });

  it("a project without git: no branch, the No git badge; in a set the set label instead", () => {
    const s = { projectId: "notes", worktreePath: "/Users/dev/writing", workspaceId: "", pendingWorktreePath: "" };
    expect(threadRowModel(s, projects, workspaces)).toEqual({ project: "notes", noProject: false, branch: "", noGit: true, set: null, movingTo: null, worktree: false, place: "folder" });
    expect(threadRowModel({ ...s, projectCount: 2, branch: "feat/x", createdWorktree: true }, projects, workspaces)).toMatchObject({ noGit: false, set: "2 projects", branch: "feat/x" });
  });
});

describe("helpers", () => {
  it.each([
    ["opus", "Opus"],
    ["claude-sonnet-4-6", "Sonnet 4.6"],
    ["sonnet[1m]", "sonnet[1m]"],
    ["claude-opus-5-5", "claude-opus-5-5"],
    ["", "Default"],
    ["  ", "Default"],
  ])("modelLabel(%j) is %j", (model, want) => {
    const models = [
      { value: "opus", label: "Opus" },
      { value: "claude-sonnet-4-6", label: "Sonnet 4.6" },
    ];
    expect(modelLabel(model, models)).toBe(want);
  });
  it("worktreeBranch falls back to the directory name for an unknown worktree", () => {
    expect(worktreeBranch(projects, "web", "/wt/web/gone")).toBe("gone");
    expect(worktreeBranch(projects, "notes", "/Users/dev/writing")).toBe("");
  });
  it("projectOfPath: a project's worktree, else one containing it, else the directory name", () => {
    expect(projectOfPath(projects, "/wt/api/cf-login")).toBe("api");
    expect(projectOfPath(projects, "/src/web/docs")).toBe("web");
    expect(projectOfPath(projects, "/nowhere/x")).toBe("x");
  });
});

describe("canNewLike and canRunElsewhere (the menus', the palette's and the daemon's rule)", () => {
  it.each([
    ["no project", [], "", false, false],
    ["one project", ["web"], "", true, false],
    ["one project and a workspace: its folder is the other place", ["web"], "w-1", true, true],
    ["two projects", ["api", "web"], "", true, true],
    ["a workspace without projects, in its folder", [], "w-1", true, false],
  ])("%s", (_name, projectIds, workspaceId, newLike, runIn) => {
    expect(canNewLike({ projectIds, workspaceId })).toBe(newLike);
    expect(canRunElsewhere({ projectIds, workspaceId })).toBe(runIn);
  });
  it("an unknown thread gets neither", () => {
    expect(canNewLike(undefined)).toBe(false);
    expect(canRunElsewhere(undefined)).toBe(false);
  });
});
