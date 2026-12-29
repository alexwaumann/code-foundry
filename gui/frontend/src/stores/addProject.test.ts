import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ProjectView } from "@/api/project";
import { closeAddProject, finishAddProject, noticeAdded, openAddProject, selectAddedProject, showAddedWorkspace, useAddProjectStore } from "./addProject";
import { useProjectsStore } from "./projects";
import { showProjectOnProjectsPage, showWorkspacePage } from "./projectsPage";

vi.mock("./projectsPage", () => ({ showWorkspacePage: vi.fn(), showProjectOnProjectsPage: vi.fn(() => true) }));
const notify = vi.hoisted(() => vi.fn());
vi.mock("@/lib/notify", () => ({ notify, notifyProgress: vi.fn(), dismissNotice: vi.fn() }));
// The commands that the dialog runs: dialog.answered, the answer to a caller that waits.
const ran = vi.hoisted(() => [] as { name: string; args: Record<string, string> }[]);
vi.mock("./commands", () => ({
  invokeConfirmed: vi.fn(),
  refreshCommands: vi.fn(),
  runCommandForResult: (name: string, args: Record<string, string>) => {
    ran.push({ name, args });
    return Promise.resolve({ message: "", resultJson: "" });
  },
}));

const project = (id: string): ProjectView => ({ id, path: `/Users/dev/src/${id}`, name: id, defaultBranch: "main", githubSlug: "", remotes: [], git: true, worktrees: [] });

/** What a dialog tab does once its project is added (LocalFolderTab, GitHubTab, NewTab). */
const added = (id: string) => {
  finishAddProject({ project: id });
  selectAddedProject(id);
};

describe("what the Add Project dialog shows once a project is added", () => {
  beforeEach(() => {
    useAddProjectStore.setState({ open: false, tab: "local", seq: 0, created: null, busy: null, stay: false, asked: null });
    useProjectsStore.setState({ byId: {}, order: [] });
  });
  afterEach(() => {
    vi.clearAllMocks();
    vi.useRealTimers();
  });

  it("opened in the app, it shows the project on the Projects page", async () => {
    openAddProject();
    await Promise.resolve();
    expect(useAddProjectStore.getState().stay).toBe(false);
    useProjectsStore.setState({ byId: { web: project("web") }, order: ["web"] });
    added("web");
    expect(showProjectOnProjectsPage).toHaveBeenCalledWith("web");
  });

  it("opened in the app, it waits for the project event before showing it", async () => {
    openAddProject();
    await Promise.resolve();
    added("web");
    expect(showProjectOnProjectsPage).not.toHaveBeenCalled();
    useProjectsStore.setState({ byId: { web: project("web") }, order: ["web"] });
    expect(showProjectOnProjectsPage).toHaveBeenCalledWith("web");
  });

  it("opened to stay (project.add's intent), the window stays where it is", async () => {
    openAddProject("local", { stay: true });
    await Promise.resolve();
    expect(useAddProjectStore.getState()).toMatchObject({ open: true, stay: true });
    useProjectsStore.setState({ byId: { web: project("web") }, order: ["web"] });
    added("web");
    expect(useAddProjectStore.getState().open).toBe(false);
    // A project that arrives after the answer is not shown either.
    added("api");
    useProjectsStore.setState({ byId: { web: project("web"), api: project("api") }, order: ["web", "api"] });
    expect(showProjectOnProjectsPage).not.toHaveBeenCalled();
  });

  it("a workspace is shown on the Projects page unless the dialog was opened to stay", async () => {
    openAddProject();
    await Promise.resolve();
    finishAddProject();
    showAddedWorkspace("w-1");
    expect(showWorkspacePage).toHaveBeenCalledWith("w-1");
    vi.mocked(showWorkspacePage).mockClear();
    openAddProject("local", { stay: true });
    await Promise.resolve();
    finishAddProject();
    showAddedWorkspace("w-2");
    expect(showWorkspacePage).not.toHaveBeenCalled();
  });

  it("the next open from the app shows what it adds again", async () => {
    openAddProject("local", { stay: true });
    await Promise.resolve();
    openAddProject("github");
    await Promise.resolve();
    expect(useAddProjectStore.getState()).toMatchObject({ tab: "github", stay: false });
  });
});

describe("noticeAdded", () => {
  afterEach(() => {
    vi.clearAllMocks();
  });

  it.each([
    // [what, stay, toasted]
    ["opened in the app: the dialog closes onto the new project, no toast", false, false],
    ["opened by a page or the CLI: the window stays, so it is toasted", true, true],
  ])("%s", (_what, stay, toasted) => {
    useAddProjectStore.setState({ stay });
    noticeAdded({ title: "Added api" });
    if (toasted) expect(notify).toHaveBeenCalledWith({ level: "success", title: "Added api" });
    else expect(notify).not.toHaveBeenCalled();
  });
});

describe("a caller's project.add with ask that waits for the dialog", () => {
  const asked = { id: "d1", window: "w1" };
  beforeEach(async () => {
    ran.length = 0;
    useAddProjectStore.setState({ open: false, tab: "local", seq: 0, created: null, busy: null, stay: false, asked: null });
    openAddProject("github", { stay: true, asked });
    await Promise.resolve();
  });

  it.each([
    ["a project", { project: "web" }, { answer: "done", value: "project:web" }],
    ["a workspace", { workspace: "w-1" }, { answer: "done", value: "workspace:w-1" }],
  ] as const)("hears of %s that the user added, once", (_what, what, answer) => {
    finishAddProject(what);
    finishAddProject(what);
    expect(ran).toEqual([{ name: "dialog.answered", args: { dialog: "d1", window: "w1", ...answer } }]);
    expect(useAddProjectStore.getState().asked).toBeNull();
  });

  it("hears declined when the user closes the dialog", () => {
    closeAddProject();
    expect(ran).toEqual([{ name: "dialog.answered", args: { dialog: "d1", window: "w1", answer: "declined" } }]);
  });

  it("hears declined when the dialog opens again for something else", async () => {
    openAddProject("local");
    await Promise.resolve();
    expect(ran).toEqual([{ name: "dialog.answered", args: { dialog: "d1", window: "w1", answer: "declined" } }]);
    expect(useAddProjectStore.getState()).toMatchObject({ open: true, tab: "local", asked: null });
    finishAddProject({ project: "web" });
    expect(ran).toHaveLength(1);
  });
});
