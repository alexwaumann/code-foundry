import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ProjectView } from "@/api/project";
import { HOME_KEY } from "@/lib/compose";
import { tagToken } from "@/lib/prompt";
import { pdfSummary } from "@/lib/pdf";
import type { ThreadView } from "@/api/threads";
import {
  addAttachments,
  clearDraft,
  composeIn,
  composeLike,
  convertGoneLikeDraft,
  isSetEmpty,
  NO_SET,
  sendDraft,
  composeNoProject,
  composeSelection,
  composeTarget,
  draftPlace,
  draftSet,
  emptyDraft,
  getDraft,
  pickDraftWorkspace,
  removeDraftWorkspace,
  retargetComposeTab,
  setDraftProject,
  clearDraftSet,
  projectWorktree,
  setPrimary,
  settlePdf,
  switchDraftTarget,
  toggleDraftProject,
  takeOutAttachment,
  updateDraft,
  useComposeStore,
  type DraftAttachment,
} from "./compose";
import { answerConfirm, useConfirmStore } from "./confirm";
import { useProjectsStore } from "./projects";
import { useSettingsStore } from "./settings";
import { useThreadsStore } from "./threads";
import { useUiStore } from "./ui";
import { useWorkspacesStore } from "./workspaces";
import { dismissUndo, runUndo, undoShowing } from "./undoToast";

// The layout ops a shell compose tab's heading pick writes (retargetComposeTab).
const applyLayoutOp = vi.hoisted(() => vi.fn());
vi.mock("@/api/layout", async (orig) => ({ ...(await orig<typeof import("@/api/layout")>()), applyLayoutOp }));

// The toasts it shows: what a change took out of the text says so, with Undo (stores/undoToast.ts).
const notify = vi.hoisted(() => vi.fn());
vi.mock("@/lib/notify", async (orig) => ({ ...(await orig<typeof import("@/lib/notify")>()), notify }));

// pdf.js does not run in jsdom: each test says what a PDF turns out to be.
vi.mock("@/lib/pdf", () => ({ pdfSummary: vi.fn(() => new Promise(() => undefined)) }));

afterEach(() => {
  dismissUndo();
  notify.mockClear();
  useComposeStore.setState({ drafts: {}, refs: {}, preview: null });
  useConfirmStore.setState({ pending: null });
});

/** The title of the last toast. */
const lastToast = (): unknown => (notify.mock.lastCall as [{ title?: string }] | undefined)?.[0].title;

describe("compose drafts", () => {
  const project = (id: string): ProjectView => ({ id, path: `/src/${id}`, name: id.replace("repo-", ""), defaultBranch: "main", githubSlug: "", remotes: [], git: true, worktrees: [] });
  const cf = { kind: "project", projectId: "repo-cf" } as const;
  const login = { kind: "workspace", workspaceId: "w-1" } as const;
  const sk = (projectId: string) => tagToken({ tagKind: "skill", name: "deploy", projectId });

  beforeEach(() => {
    useProjectsStore.setState({ byId: { "repo-cf": project("repo-cf"), "repo-gp": project("repo-gp"), "repo-sk": project("repo-sk") }, order: ["repo-cf", "repo-gp", "repo-sk"] });
    useWorkspacesStore.setState({
      byId: { "w-1": { id: "w-1", name: "login", branch: "", members: [{ projectId: "repo-gp", worktreePath: "" }, { projectId: "repo-sk", worktreePath: "" }], defaultPrimary: "repo-sk", createdAtMs: null } },
      order: ["w-1"],
      loaded: true,
    });
  });

  it("every draft starts with the target's set and the setting's mode (nulls)", () => {
    expect(emptyDraft).toMatchObject({ worktree: null, projects: null, workspace: null, primary: null });
    expect(getDraft("ws:w-1")).toBe(emptyDraft);
    expect(draftSet(cf, getDraft("repo-cf"))).toEqual({ projectIds: ["repo-cf"], picked: ["repo-cf"], workspaceId: "", primary: "repo-cf", isSet: false });
    expect(draftSet(login, getDraft("ws:w-1"))).toEqual({ projectIds: ["repo-gp", "repo-sk"], picked: ["repo-gp", "repo-sk"], workspaceId: "w-1", primary: "repo-sk", isSet: true });
  });

  it("projects toggle in pick order; the set is sorted; the first picked is the default primary", async () => {
    await toggleDraftProject(cf, "repo-sk");
    await toggleDraftProject(cf, "repo-gp");
    expect(draftSet(cf, getDraft("repo-cf"))).toMatchObject({ projectIds: ["repo-cf", "repo-gp", "repo-sk"], picked: ["repo-cf", "repo-sk", "repo-gp"], primary: "repo-cf", isSet: true });
    await toggleDraftProject(cf, "repo-cf");
    expect(draftSet(cf, getDraft("repo-cf"))).toMatchObject({ projectIds: ["repo-gp", "repo-sk"], primary: "repo-sk" });
  });

  it("the last project of a set without a workspace leaves it empty (the composer's empty state)", async () => {
    await expect(toggleDraftProject(cf, "repo-cf")).resolves.toBe(true);
    expect(isSetEmpty(draftSet(cf, getDraft("repo-cf")))).toBe(true);
  });

  it("setDraftProject: one project is the whole set, the workspace reference goes", async () => {
    await pickDraftWorkspace(cf, "w-1");
    await expect(setDraftProject(cf, "repo-cf")).resolves.toBe(true);
    expect(draftSet(cf, getDraft("repo-cf"))).toMatchObject({ projectIds: ["repo-cf"], workspaceId: "", primary: "repo-cf", isSet: false });
    await expect(setDraftProject(cf, "nope")).resolves.toBe(false);
  });

  it("clearDraftSet: nothing left, nothing to send", async () => {
    await pickDraftWorkspace(cf, "w-1");
    await expect(clearDraftSet(cf)).resolves.toBe(true);
    expect(isSetEmpty(draftSet(cf, getDraft("repo-cf")))).toBe(true);
    await expect(clearDraftSet({ kind: "home" })).resolves.toBe(false);
  });

  it("removeDraftWorkspace: the workspace and its members go; a set that left it has no workspace to remove", async () => {
    await pickDraftWorkspace(cf, "w-1");
    await expect(removeDraftWorkspace(cf)).resolves.toBe(true);
    expect(isSetEmpty(draftSet(cf, getDraft("repo-cf")))).toBe(true);
    await pickDraftWorkspace(cf, "w-1");
    // A project added to the workspace's set: the set is its own now (thread-project-set).
    await toggleDraftProject(cf, "repo-cf");
    expect(draftSet(cf, getDraft("repo-cf"))).toMatchObject({ projectIds: ["repo-cf", "repo-gp", "repo-sk"], workspaceId: "", isSet: true });
    await expect(removeDraftWorkspace(cf)).resolves.toBe(false);
    // Taken out again, the picks match the workspace: it is the reference again (nothing was sent).
    await toggleDraftProject(cf, "repo-cf");
    expect(draftSet(cf, getDraft("repo-cf"))).toMatchObject({ projectIds: ["repo-gp", "repo-sk"], workspaceId: "w-1" });
  });

  it("removing the primary hands it back to the default and resets the base", async () => {
    await toggleDraftProject(cf, "repo-gp");
    setPrimary("repo-cf", "repo-gp");
    updateDraft("repo-cf", { base: "origin/dev" });
    await toggleDraftProject(cf, "repo-gp");
    expect(getDraft("repo-cf")).toMatchObject({ projects: ["repo-cf"], primary: null, base: null });
  });

  it("removing a project with tags in the text: its tags go at once and nothing else, and Undo puts them back", async () => {
    const file = tagToken({ tagKind: "file", projectId: "repo-gp", path: "src/a.ts" });
    await toggleDraftProject(cf, "repo-gp");
    const text = `Use ${sk("repo-gp")} and ${sk("repo-cf")} on ${file} then ${sk("")} `;
    updateDraft("repo-cf", { text, base: "origin/dev" });
    await expect(toggleDraftProject(cf, "repo-gp")).resolves.toBe(true);
    expect(useConfirmStore.getState().pending).toBeNull();
    expect(getDraft("repo-cf")).toMatchObject({ projects: ["repo-cf"], base: null, text: `Use and ${sk("repo-cf")} on then ${sk("")}` });
    expect(lastToast()).toBe("Took out 2 mentions of gp");
    expect(runUndo()).toBe(true);
    expect(getDraft("repo-cf")).toMatchObject({ projects: ["repo-cf", "repo-gp"], base: "origin/dev", text });
  });

  it.each([
    ["toggling a project out", () => toggleDraftProject(cf, "repo-gp"), "Took out a mention of gp"],
    ["one project as the set", () => setDraftProject(cf, "repo-sk"), "Took out 2 mentions of cf and gp"],
    ["a workspace as the set", () => pickDraftWorkspace(cf, "w-1"), "Took out a mention of cf"],
    ["clearing the set", () => clearDraftSet(cf), "Took out 2 mentions of cf and gp"],
  ])("%s with tags in the text: asks nothing, says what it took out, and Undo puts the draft back", async (_, act, title) => {
    await toggleDraftProject(cf, "repo-gp");
    updateDraft("repo-cf", { text: `Use ${sk("repo-cf")} and ${sk("repo-gp")} ` });
    const before = getDraft("repo-cf");
    await expect(act()).resolves.toBe(true);
    expect(useConfirmStore.getState().pending).toBeNull();
    expect(lastToast()).toBe(title);
    expect(runUndo()).toBe(true);
    const { text, projects, workspace, base, primary } = before;
    expect(getDraft("repo-cf")).toMatchObject({ text, projects, workspace, base, primary });
  });

  it("no tags taken out: no toast; an edit after the change takes its Undo away", async () => {
    await toggleDraftProject(cf, "repo-gp");
    await toggleDraftProject(cf, "repo-gp");
    expect(undoShowing()).toBe(false);
    await toggleDraftProject(cf, "repo-gp");
    updateDraft("repo-cf", { text: `Use ${sk("repo-gp")} ` });
    await toggleDraftProject(cf, "repo-gp");
    expect(undoShowing()).toBe(true);
    // The staged bytes of an attachment are no edit; typing is.
    updateDraft("repo-cf", { notice: "staged" });
    expect(undoShowing()).toBe(true);
    updateDraft("repo-cf", { text: "Use it" });
    expect(undoShowing()).toBe(false);
    expect(getDraft("repo-cf").text).toBe("Use it");
  });

  it("a workspace row: its members become the set and it the reference (its default primary); again: unchanged", async () => {
    await pickDraftWorkspace(cf, "w-1");
    expect(draftSet(cf, getDraft("repo-cf"))).toMatchObject({ projectIds: ["repo-gp", "repo-sk"], workspaceId: "w-1", primary: "repo-sk", isSet: true });
    setPrimary("repo-cf", "workspace");
    expect(draftSet(cf, getDraft("repo-cf")).primary).toBe("workspace");
    await pickDraftWorkspace(cf, "w-1");
    expect(draftSet(cf, getDraft("repo-cf"))).toMatchObject({ projectIds: ["repo-gp", "repo-sk"], workspaceId: "w-1", primary: "workspace" });
  });

  it("a workspace target's projects toggle like any set's", async () => {
    // Added: the set leaves the workspace and keeps running where the workspace would.
    await toggleDraftProject(login, "repo-cf");
    expect(draftSet(login, getDraft("ws:w-1"))).toMatchObject({ projectIds: ["repo-cf", "repo-gp", "repo-sk"], workspaceId: "", primary: "repo-sk" });
    await toggleDraftProject(login, "repo-sk");
    expect(draftSet(login, getDraft("ws:w-1"))).toMatchObject({ projectIds: ["repo-cf", "repo-gp"], primary: "repo-gp" });
  });

  it("taking out every project of a workspace drops the reference too: no set, nothing to send", async () => {
    await pickDraftWorkspace(cf, "w-1");
    await toggleDraftProject(cf, "repo-gp");
    // One member taken out: the set left the workspace.
    expect(draftSet(cf, getDraft("repo-cf"))).toMatchObject({ projectIds: ["repo-sk"], workspaceId: "" });
    await expect(toggleDraftProject(cf, "repo-sk")).resolves.toBe(true);
    const set = draftSet(cf, getDraft("repo-cf"));
    expect(set).toMatchObject({ projectIds: [], workspaceId: "", primary: "", isSet: false });
    expect(isSetEmpty(set)).toBe(true);
    updateDraft("repo-cf", { text: "go" });
    await expect(sendDraft(cf, { model: "m", effort: "e" })).resolves.toBe(false);
    expect(getDraft("repo-cf")).toMatchObject({ phase: "idle", error: NO_SET });
    // A project picked again is the set.
    await toggleDraftProject(cf, "repo-gp");
    expect(draftSet(cf, getDraft("repo-cf"))).toMatchObject({ projectIds: ["repo-gp"], workspaceId: "" });
  });

  it("a workspace target emptied the same way drops its own reference", async () => {
    await toggleDraftProject(login, "repo-gp");
    await toggleDraftProject(login, "repo-sk");
    expect(isSetEmpty(draftSet(login, getDraft("ws:w-1")))).toBe(true);
  });

  it("composeIn: an empty draft starts again from the project alone; one with text keeps its set", async () => {
    await pickDraftWorkspace(cf, "w-1");
    composeIn("repo-cf");
    expect(draftSet(cf, getDraft("repo-cf"))).toMatchObject({ projectIds: ["repo-cf"], workspaceId: "" });
    await pickDraftWorkspace(cf, "w-1");
    updateDraft("repo-cf", { text: "keep" });
    composeIn("repo-cf");
    expect(draftSet(cf, getDraft("repo-cf"))).toMatchObject({ projectIds: ["repo-gp", "repo-sk"], workspaceId: "w-1" });
  });

  it("a new primary keeps the base (a branch every git project has)", () => {
    updateDraft("ws:w-1", { base: "develop" });
    setPrimary("ws:w-1", "repo-gp");
    expect(getDraft("ws:w-1")).toMatchObject({ primary: "repo-gp", base: "develop" });
  });
});

describe("the no-project composer", () => {
  it("its selection has no project and maps to the home target and back", () => {
    composeNoProject();
    const sel = useUiStore.getState().selection;
    expect(sel).toEqual({ kind: "compose", projectId: "", noProject: true });
    if (sel.kind !== "compose") throw new Error("not a composer");
    expect(composeTarget(sel)).toEqual({ kind: "home" });
    expect(composeSelection({ kind: "home" }, { kind: "home" })).toEqual(sel);
    expect(composeTarget({ kind: "compose", projectId: "repo-cf" })).toEqual({ kind: "project", projectId: "repo-cf" });
  });
});

describe("Work in: the setting, the per-project memory, the draft's own pick", () => {
  const wt = (path: string, isMain: boolean) => ({ path, branch: isMain ? "main" : "feat/x", head: "abc1234", detached: false, isMain, status: undefined });
  const project = (id: string): ProjectView =>
    ({ id, path: `/src/${id}`, name: id, defaultBranch: "main", githubSlug: "", remotes: [], git: true, worktrees: [wt(`/src/${id}`, true), wt(`/wt/${id}-x`, false)] }) as unknown as ProjectView;
  const setting = (v: string | undefined) => {
    useSettingsStore.setState({
      snapshot: { values: v === undefined ? {} : { "threads.default_worktree": v }, path: "", revision: 1, loadError: "", issues: [], restartPending: [] },
    });
  };
  const place = (id: string) => {
    const p = draftPlace({ kind: "project", projectId: id }, getDraft(id));
    return p?.kind === "project" ? p.worktree : p;
  };

  beforeEach(() => {
    useProjectsStore.setState({ byId: { "repo-cf": project("repo-cf"), "repo-gp": project("repo-gp") }, order: ["repo-cf", "repo-gp"] });
  });
  afterEach(() => {
    useSettingsStore.setState({ snapshot: null });
  });

  it.each<[string, string | undefined, { kind: string; path?: string }]>([
    ["no settings yet: the main checkout", undefined, { kind: "existing", path: "/src/repo-cf" }],
    ["setting new", "new", { kind: "new" }],
    ["setting current: the main checkout", "current", { kind: "existing", path: "/src/repo-cf" }],
    ["an unknown setting value: the main checkout", "elsewhere", { kind: "existing", path: "/src/repo-cf" }],
  ])("%s", (_, value, want) => {
    setting(value);
    expect(projectWorktree("repo-cf")).toEqual(want);
    expect(place("repo-cf")).toEqual(want);
  });

  it("current with an unknown main checkout falls back to a fresh copy", () => {
    setting("current");
    expect(projectWorktree("repo-unknown")).toEqual({ kind: "new" });
    setting(undefined);
    expect(projectWorktree("repo-unknown")).toEqual({ kind: "new" });
  });

  it("a pick applies to its draft only: the next draft starts from the setting again", () => {
    setting("new");
    updateDraft("repo-cf", { worktree: { kind: "existing", path: "/src/repo-cf" } });
    expect(place("repo-cf")).toEqual({ kind: "existing", path: "/src/repo-cf" });
    expect(projectWorktree("repo-cf")).toEqual({ kind: "new" });
    expect(place("repo-gp")).toEqual({ kind: "new" });
    clearDraft("repo-cf");
    expect(getDraft("repo-cf").worktree).toBeNull();
    expect(place("repo-cf")).toEqual({ kind: "new" });
  });

  it("the draft's own choice wins over the default; a vanished worktree still falls back to a fresh copy", () => {
    setting("current");
    updateDraft("repo-cf", { worktree: { kind: "new" } });
    expect(place("repo-cf")).toEqual({ kind: "new" });
    updateDraft("repo-cf", { worktree: { kind: "existing", path: "/gone" } });
    expect(place("repo-cf")).toEqual({ kind: "new" });
  });

  it("a set follows the setting in either mode; a pick of the draft wins", () => {
    useWorkspacesStore.setState({ byId: { "w-1": { id: "w-1", name: "login", branch: "", members: [{ projectId: "repo-gp", worktreePath: "" }], createdAtMs: null } }, order: ["w-1"], loaded: true });
    const target = { kind: "project", projectId: "repo-cf" } as const;
    updateDraft("repo-cf", { projects: ["repo-cf", "repo-gp"] });
    setting("current");
    expect(draftPlace(target, getDraft("repo-cf"))).toEqual({ kind: "set", projectIds: ["repo-cf", "repo-gp"], primary: "repo-cf", workspaceId: "", newWorktree: false, branch: "", base: "", baseFor: [] });
    setting("new");
    expect(draftPlace(target, getDraft("repo-cf"))).toMatchObject({ kind: "set", newWorktree: true });
    updateDraft("repo-cf", { worktree: { kind: "current" } });
    expect(draftPlace(target, getDraft("repo-cf"))).toMatchObject({ kind: "set", newWorktree: false });
    expect(draftPlace({ kind: "workspace", workspaceId: "w-1" }, getDraft("ws:w-1"))).toEqual({ kind: "set", projectIds: ["repo-gp"], primary: "repo-gp", workspaceId: "w-1", newWorktree: true, branch: "", base: "", baseFor: [] });
  });
});

describe("New thread on this branch", () => {
  beforeEach(() => {
    useThreadsStore.setState({ byId: { "s-1": { id: "s-1", projectId: "repo-gp", projectIds: ["repo-cf", "repo-gp"], branch: "feat/x", createdWorktree: true, workspaceId: "" } as ThreadView }, order: ["s-1"], loaded: true });
  });
  afterEach(() => {
    useThreadsStore.setState({ byId: {}, order: [], loaded: false });
  });

  it("composeLike selects the like composer with the thread's primary for the context", async () => {
    expect(composeLike("s-gone")).toBe(false);
    expect(composeLike("s-1")).toBe(true);
    await Promise.resolve();
    const sel = useUiStore.getState().selection;
    expect(sel).toEqual({ kind: "compose", projectId: "repo-gp", likeThreadId: "s-1" });
    if (sel.kind !== "compose") throw new Error("not a composer");
    expect(composeTarget(sel)).toEqual({ kind: "like", threadId: "s-1" });
  });

  it("a like draft whose thread is removed becomes a plain draft with its set and primary, text kept", async () => {
    useProjectsStore.setState({
      byId: {
        "repo-cf": { id: "repo-cf", path: "/src/cf", name: "cf", defaultBranch: "main", githubSlug: "", remotes: [], git: true, worktrees: [] },
        "repo-gp": { id: "repo-gp", path: "/src/gp", name: "gp", defaultBranch: "main", githubSlug: "", remotes: [], git: true, worktrees: [] },
      },
      order: ["repo-cf", "repo-gp"],
    });
    expect(composeLike("s-1")).toBe(true);
    await Promise.resolve();
    updateDraft("like:s-1", { text: "next step", primary: "repo-cf" });
    expect(convertGoneLikeDraft("s-1")).toBe(false); // still there
    useThreadsStore.setState({ byId: {}, order: [] });
    expect(convertGoneLikeDraft("s-1")).toBe(true);
    expect(useComposeStore.getState().drafts["like:s-1"]).toBeUndefined();
    expect(getDraft("repo-cf")).toMatchObject({ text: "next step", workspace: "", primary: "repo-cf", worktree: { kind: "new" } });
    expect(draftSet({ kind: "project", projectId: "repo-cf" }, getDraft("repo-cf"))).toMatchObject({ projectIds: ["repo-cf", "repo-gp"], primary: "repo-cf", isSet: true });
    expect(useUiStore.getState().selection).toEqual({ kind: "compose", projectId: "repo-cf" });
    // Once only.
    expect(convertGoneLikeDraft("s-1")).toBe(false);
  });

  it("the place is the thread itself; another primary only when picked", () => {
    const target = { kind: "like", threadId: "s-1" } as const;
    expect(draftPlace(target, getDraft("like:s-1"))).toEqual({ kind: "like", threadId: "s-1", primary: "" });
    setPrimary("like:s-1", "repo-cf");
    expect(draftPlace(target, getDraft("like:s-1"))).toEqual({ kind: "like", threadId: "s-1", primary: "repo-cf" });
  });
});

describe("switchDraftTarget", () => {
  const project = (id: string, git = true): ProjectView => ({ id, path: `/src/${id}`, name: id.replace("repo-", ""), defaultBranch: "main", githubSlug: "", remotes: [], git, worktrees: [] });
  const cf = { kind: "project", projectId: "repo-cf" } as const;
  const gp = { kind: "project", projectId: "repo-gp" } as const;
  const login = { kind: "workspace", workspaceId: "w-1" } as const;
  const image = (id: string): DraftAttachment => ({ id, name: `${id}.png`, type: "image/png", size: 1, file: new File(["x"], `${id}.png`, { type: "image/png" }), kind: "image", url: `blob:${id}`, stagedPath: null, pages: null, thumb: null });
  const revoke = vi.fn();

  beforeEach(() => {
    revoke.mockClear();
    URL.revokeObjectURL = revoke;
    useProjectsStore.setState({ byId: { "repo-cf": project("repo-cf"), "repo-gp": project("repo-gp"), "repo-sk": project("repo-sk") }, order: ["repo-cf", "repo-gp", "repo-sk"] });
    useWorkspacesStore.setState({ byId: { "w-1": { id: "w-1", name: "login", branch: "", members: [{ projectId: "repo-gp", worktreePath: "" }], createdAtMs: null } }, order: ["w-1"], loaded: true });
    useUiStore.setState({ selection: { kind: "compose", projectId: "repo-cf" } });
  });

  it("moves the draft (images kept, not revoked), deletes the old key, shows the new composer focused", async () => {
    updateDraft("repo-cf", { text: "hi", attachments: [image("a1")], model: "haiku", projects: ["repo-cf", "repo-sk"], base: "origin/dev" });
    const seq = useUiStore.getState().composerFocusSeq;
    await expect(switchDraftTarget(cf, gp)).resolves.toBe(true);
    expect(useComposeStore.getState().drafts["repo-cf"]).toBeUndefined();
    expect(getDraft("repo-gp")).toMatchObject({ text: "hi", model: "haiku", projects: null, base: null, worktree: null });
    expect(getDraft("repo-gp").attachments.map((a) => a.url)).toEqual(["blob:a1"]);
    expect(revoke).not.toHaveBeenCalled();
    expect(useUiStore.getState().selection).toEqual({ kind: "compose", projectId: "repo-gp" });
    expect(useUiStore.getState().composerFocusSeq).toBe(seq + 1);
  });

  describe("a shell compose tab's heading pick (retargetComposeTab)", () => {
    beforeEach(() => {
      applyLayoutOp.mockReset();
      applyLayoutOp.mockResolvedValue({ rev: 2 });
    });

    it("keeps the draft on its own key, rewrites its text, and writes the tab's params, not the selection", async () => {
      updateDraft("draft:d-1", { text: "hi", model: "haiku", projects: ["repo-cf", "repo-sk"] });
      updateDraft("repo-gp", { text: "the project's own" });
      await expect(retargetComposeTab("t-c", { ...cf, draft: "d-1" }, gp)).resolves.toBe(true);
      expect(getDraft("draft:d-1")).toMatchObject({ text: "hi", model: "haiku", projects: null });
      expect(getDraft("repo-gp").text).toBe("the project's own");
      expect(applyLayoutOp).toHaveBeenCalledTimes(1);
      expect(applyLayoutOp).toHaveBeenCalledWith({ op: "set_tab_params", tab: "t-c", params: { project: "repo-gp" } });
      // No select(): the space's empty composer is not opened.
      expect(useUiStore.getState().selection).toEqual({ kind: "compose", projectId: "repo-cf" });
      await expect(retargetComposeTab("t-c", { ...gp, draft: "d-1" }, gp)).resolves.toBe(false);
    });

    it.each([
      ["a workspace", login, { workspace: "w-1" }],
      ["No project", { kind: "home" } as const, {}],
    ])("to %s: the params name it", async (_name, to, params) => {
      updateDraft("draft:d-1", { text: "hi" });
      await expect(retargetComposeTab("t-c", { ...cf, draft: "d-1" }, to)).resolves.toBe(true);
      expect(applyLayoutOp).toHaveBeenCalledWith({ op: "set_tab_params", tab: "t-c", params });
    });

    it("an empty compose tab (no draft yet) only takes the params", async () => {
      updateDraft("repo-cf", { model: "haiku" });
      await expect(retargetComposeTab("t-c", { kind: "home" }, cf)).resolves.toBe(true);
      expect(applyLayoutOp).toHaveBeenCalledWith({ op: "set_tab_params", tab: "t-c", params: { project: "repo-cf" } });
      expect(getDraft("repo-cf").model).toBe("haiku");
    });

    it("tags taken out: asks nothing, and Undo moves the tab back with its text", async () => {
      const text = `use ${tagToken({ tagKind: "skill", name: "deploy", projectId: "repo-cf" })}`;
      updateDraft("draft:d-1", { text });
      await expect(retargetComposeTab("t-c", { ...cf, draft: "d-1" }, gp)).resolves.toBe(true);
      expect(useConfirmStore.getState().pending).toBeNull();
      expect(getDraft("draft:d-1").text).toBe("use");
      expect(lastToast()).toBe("Took out a mention of cf");
      expect(runUndo()).toBe(true);
      expect(getDraft("draft:d-1").text).toBe(text);
      expect(applyLayoutOp).toHaveBeenLastCalledWith({ op: "set_tab_params", tab: "t-c", params: { project: "repo-cf" } });
    });
  });

  it("to a workspace: selects it with its first member for the context", async () => {
    updateDraft("repo-cf", { text: "hi", projects: ["repo-cf", "repo-sk"] });
    await switchDraftTarget(cf, login);
    expect(getDraft("ws:w-1")).toMatchObject({ text: "hi", projects: null, workspace: null });
    expect(useUiStore.getState().selection).toEqual({ kind: "compose", projectId: "repo-gp", workspaceId: "w-1" });
  });

  it("the same target, or a busy draft: nothing happens", async () => {
    updateDraft("repo-cf", { text: "hi" });
    await expect(switchDraftTarget(cf, cf)).resolves.toBe(false);
    updateDraft("repo-cf", { phase: "starting" });
    await expect(switchDraftTarget(cf, gp)).resolves.toBe(false);
    expect(getDraft("repo-cf").text).toBe("hi");
    expect(useComposeStore.getState().drafts["repo-gp"]).toBeUndefined();
    expect(useUiStore.getState().selection).toEqual({ kind: "compose", projectId: "repo-cf" });
  });

  it("a non-empty draft at the target: replaced only after the confirm", async () => {
    updateDraft("repo-cf", { text: "new idea" });
    updateDraft("repo-gp", { text: "older idea", attachments: [image("a2")] });
    const cancelled = switchDraftTarget(cf, gp);
    expect(useConfirmStore.getState().pending).toMatchObject({ options: { title: "Replace the draft in gp?", text: "What you typed there and did not send is lost.", buttons: [{ label: "Replace draft" }] } });
    answerConfirm(false);
    await expect(cancelled).resolves.toBe(false);
    expect(getDraft("repo-cf").text).toBe("new idea");
    expect(getDraft("repo-gp").text).toBe("older idea");
    expect(useUiStore.getState().selection).toEqual({ kind: "compose", projectId: "repo-cf" });

    const replaced = switchDraftTarget(cf, gp);
    answerConfirm(true);
    await expect(replaced).resolves.toBe(true);
    expect(getDraft("repo-gp")).toMatchObject({ text: "new idea", attachments: [] });
    expect(revoke).toHaveBeenCalledWith("blob:a2");
    expect(useComposeStore.getState().drafts["repo-cf"]).toBeUndefined();
  });

  it("tags of projects that leave the draft: taken out at once, and Undo moves the draft back as it was", async () => {
    const sk = (projectId: string) => tagToken({ tagKind: "skill", name: "deploy", projectId });
    const text = `${sk("repo-cf")} and ${sk("repo-cf")} with ${sk("repo-gp")} ${sk("")}`;
    updateDraft("repo-cf", { text, projects: ["repo-cf", "repo-gp"] });
    await expect(switchDraftTarget(cf, gp)).resolves.toBe(true);
    expect(useConfirmStore.getState().pending).toBeNull();
    expect(getDraft("repo-gp").text).toBe(`and with ${sk("repo-gp")} ${sk("")}`);
    expect(useUiStore.getState().selection).toEqual({ kind: "compose", projectId: "repo-gp" });
    expect(lastToast()).toBe("Took out 2 mentions of cf");

    expect(runUndo()).toBe(true);
    expect(getDraft("repo-cf")).toMatchObject({ text, projects: ["repo-cf", "repo-gp"] });
    expect(useComposeStore.getState().drafts["repo-gp"]).toBeUndefined();
    expect(useUiStore.getState().selection).toEqual({ kind: "compose", projectId: "repo-cf" });
  });

  it("to a workspace: its members' tags stay, the others go", async () => {
    const sk = (projectId: string) => tagToken({ tagKind: "skill", name: "deploy", projectId });
    updateDraft("repo-cf", { text: `${sk("repo-sk")} ${sk("repo-cf")} ${sk("repo-gp")}`, projects: ["repo-cf", "repo-sk", "repo-gp"] });
    await expect(switchDraftTarget(cf, login)).resolves.toBe(true);
    expect(lastToast()).toBe("Took out 2 mentions of sk and cf");
    expect(getDraft("ws:w-1").text).toBe(sk("repo-gp"));
  });

  it("to no project: the home draft, selected without a project; and back to a project", async () => {
    updateDraft("repo-cf", { text: "hi", projects: ["repo-cf", "repo-gp"], model: "haiku" });
    await expect(switchDraftTarget(cf, { kind: "home" })).resolves.toBe(true);
    expect(useComposeStore.getState().drafts["repo-cf"]).toBeUndefined();
    expect(getDraft(HOME_KEY)).toMatchObject({ text: "hi", projects: null, model: "haiku" });
    expect(useUiStore.getState().selection).toEqual({ kind: "compose", projectId: "", noProject: true });
    await expect(switchDraftTarget({ kind: "home" }, gp)).resolves.toBe(true);
    expect(useComposeStore.getState().drafts[HOME_KEY]).toBeUndefined();
    expect(getDraft("repo-gp")).toMatchObject({ text: "hi", worktree: null });
  });

  it("from no project, a project row moves the draft (toggleDraftProject)", async () => {
    updateDraft(HOME_KEY, { text: "hi" });
    await expect(toggleDraftProject({ kind: "home" }, "repo-gp")).resolves.toBe(true);
    expect(getDraft("repo-gp").text).toBe("hi");
    expect(useUiStore.getState().selection).toEqual({ kind: "compose", projectId: "repo-gp" });
  });

  it("to no project with project tags: they go, and the toast says so", async () => {
    const sk = tagToken({ tagKind: "skill", name: "deploy", projectId: "repo-cf" });
    updateDraft("repo-cf", { text: `${sk} now` });
    await expect(switchDraftTarget(cf, { kind: "home" })).resolves.toBe(true);
    expect(getDraft(HOME_KEY).text).toBe("now");
    expect(lastToast()).toBe("Took out a mention of cf");
  });

  it("no dropped tags: no toast", async () => {
    const sk = tagToken({ tagKind: "skill", name: "deploy", projectId: "repo-gp" });
    updateDraft("repo-cf", { text: `${sk} now` });
    await expect(switchDraftTarget(cf, gp)).resolves.toBe(true);
    expect(undoShowing()).toBe(false);
    expect(getDraft("repo-gp").text).toBe(`${sk} now`);
  });

  it("an empty draft moves nothing: the target's own draft shows as it is, no confirm", async () => {
    updateDraft("repo-cf", { model: "haiku" });
    updateDraft("repo-gp", { text: "older idea" });
    await expect(switchDraftTarget(cf, gp)).resolves.toBe(true);
    expect(useConfirmStore.getState().pending).toBeNull();
    expect(getDraft("repo-gp")).toMatchObject({ text: "older idea", model: null });
    expect(useUiStore.getState().selection).toEqual({ kind: "compose", projectId: "repo-gp" });
  });
});

describe("attachments: kinds, PDF pages and the inline cap", () => {
  const MB = 1024 * 1024;
  const KEY = "repo-cf";
  /** A File that says it has `size` bytes without holding them. */
  const sized = (name: string, type: string, size: number): File => {
    const f = new File(["x"], name, { type });
    Object.defineProperty(f, "size", { value: size });
    return f;
  };
  const summary = vi.mocked(pdfSummary);
  const CAP = "Attachments sent with one message must total under 24 MB";
  const revoke = vi.fn();

  beforeEach(() => {
    URL.createObjectURL = vi.fn(() => "blob:x");
    revoke.mockClear();
    URL.revokeObjectURL = revoke;
    summary.mockReset();
    summary.mockReturnValue(new Promise(() => undefined));
  });

  it("adds images and PDFs by kind; a .pdf without a type is a PDF", () => {
    const added = addAttachments(KEY, [sized("a.png", "image/png", 10), sized("spec.pdf", "application/pdf", 10), sized("drag.PDF", "", 10)]);
    expect(added.map((a) => [a.kind, a.type, a.pages, a.thumb])).toEqual([
      ["image", "image/png", null, null],
      ["pdf", "application/pdf", null, null],
      ["pdf", "application/pdf", null, null],
    ]);
    expect(summary).toHaveBeenCalledTimes(2);
    expect(getDraft(KEY).notice).toBeNull();
  });

  it("stores a PDF's pages and thumbnail; over 10 pages adds the page-by-page notice", async () => {
    summary.mockResolvedValueOnce({ pages: 2, thumb: Promise.resolve("data:image/png;base64,AA") }).mockResolvedValueOnce({ pages: 30, thumb: Promise.resolve(null) });
    addAttachments(KEY, [sized("short.pdf", "application/pdf", 10), sized("book.pdf", "application/pdf", 10), sized("notes.txt", "text/plain", 1)]);
    await vi.waitFor(() => {
      expect(getDraft(KEY).attachments.map((a) => a.pages)).toEqual([2, 30]);
    });
    await vi.waitFor(() => {
      expect(getDraft(KEY).attachments[0]?.thumb).toBe("data:image/png;base64,AA");
    });
    expect(getDraft(KEY).notice).toBe("notes.txt: not a PNG, JPEG, GIF, WebP or PDF file · book.pdf has 30 pages; Claude reads it page by page");
  });

  it("gives a PDF's count to every draft holding it: a draft being started is under two keys for a moment", () => {
    const [pdf] = addAttachments(KEY, [sized("book.pdf", "application/pdf", 10)]);
    if (!pdf) throw new Error("not added");
    updateDraft("draft:d-new", { attachments: getDraft(KEY).attachments });
    settlePdf(pdf.id, 30);
    // The draft keeps the new key; the old one goes.
    expect(getDraft("draft:d-new").attachments.map((a) => a.pages)).toEqual([30]);
    expect(getDraft(KEY).attachments.map((a) => a.pages)).toEqual([30]);
  });

  it("takes an attachment out with its chips at once, and Undo puts both back where they were", () => {
    const [a, b] = addAttachments(KEY, [sized("a.png", "image/png", 10), sized("b.png", "image/png", 10)]);
    if (!a || !b) throw new Error("not added");
    const text = `see ![a.png](cf-attachment://${a.id}) and ![a.png](cf-attachment://${a.id}) now`;
    updateDraft(KEY, { text });
    takeOutAttachment(KEY, a.id);
    expect(getDraft(KEY).attachments.map((x) => x.id)).toEqual([b.id]);
    expect(getDraft(KEY).text).toBe("see and now");
    expect(revoke).toHaveBeenCalledWith("blob:x");
    expect(lastToast()).toBe("Took out a.png and its 2 mentions");
    expect(runUndo()).toBe(true);
    expect(getDraft(KEY).attachments.map((x) => [x.id, x.url])).toEqual([[a.id, "blob:x"], [b.id, "blob:x"]]);
    expect(getDraft(KEY).text).toBe(text);
  });

  it("an attachment with no chip in the text goes without a toast", () => {
    const [a] = addAttachments(KEY, [sized("a.png", "image/png", 10)]);
    if (!a) throw new Error("not added");
    takeOutAttachment(KEY, a.id);
    expect(getDraft(KEY).attachments).toEqual([]);
    expect(undoShowing()).toBe(false);
  });

  it("removes a short PDF, chip and all, that takes the message over the inline cap", () => {
    const [img] = addAttachments(KEY, [sized("big.png", "image/png", 9 * MB)]);
    const [a, b, long] = addAttachments(KEY, [sized("a.pdf", "application/pdf", 9 * MB), sized("b.pdf", "application/pdf", 9 * MB), sized("long.pdf", "application/pdf", 19 * MB)]);
    if (!img || !a || !b || !long) throw new Error("not added");
    updateDraft(KEY, { text: `see ![b.pdf](cf-attachment://${b.id}) now` });
    settlePdf(long.id, 40);
    settlePdf(a.id, 3);
    settlePdf(b.id, 3);
    const d = getDraft(KEY);
    // 9 (image) + 9 (a) = 18 MB inline; b would make it 27. long.pdf goes as a path.
    expect(d.attachments.map((x) => x.name)).toEqual(["big.png", "a.pdf", "long.pdf"]);
    expect(d.text).toBe("see now");
    expect(d.notice).toBe(`long.pdf has 40 pages; Claude reads it page by page · ${CAP}; b.pdf not attached`);
    expect(revoke).toHaveBeenCalledWith("blob:x");
  });

  it("holds images to the inline cap against counted short PDFs only", () => {
    const [pdf] = addAttachments(KEY, [sized("a.pdf", "application/pdf", 15 * MB)]);
    expect(addAttachments(KEY, [sized("b.png", "image/png", 10 * MB)])).toHaveLength(1);
    if (!pdf) throw new Error("not added");
    settlePdf(pdf.id, 2);
    // 15 + 10 already: a PDF counted after the image is the one that goes.
    expect(getDraft(KEY).attachments.map((x) => x.name)).toEqual(["b.png"]);
    expect(addAttachments(KEY, [sized("c.png", "image/png", 9 * MB)])).toHaveLength(1);
    expect(addAttachments(KEY, [sized("d.png", "image/png", 6 * MB)])).toHaveLength(0);
    expect(getDraft(KEY).notice).toBe(`${CAP}; d.png not attached`);
  });

  it("keeps a PDF over the inline cap that a failed send already staged", () => {
    const [img, pdf] = addAttachments(KEY, [sized("big.png", "image/png", 9 * MB), sized("a.pdf", "application/pdf", 18 * MB)]);
    if (!img || !pdf) throw new Error("not added");
    // The send staged both and failed; the count arrives with the draft idle again.
    updateDraft(KEY, { phase: "idle", attachments: getDraft(KEY).attachments.map((x) => ({ ...x, stagedPath: `/att/${x.name}` })) });
    settlePdf(pdf.id, 2);
    expect(getDraft(KEY).attachments.map((x) => [x.name, x.pages])).toEqual([
      ["big.png", null],
      ["a.pdf", 2],
    ]);
  });

  it("settles a PDF in the draft it moved to; ignores one that is gone", () => {
    const [pdf] = addAttachments(KEY, [sized("a.pdf", "application/pdf", 10)]);
    if (!pdf) throw new Error("not added");
    useComposeStore.setState((s) => {
      const { [KEY]: moved, ...rest } = s.drafts;
      return { drafts: moved ? { ...rest, "repo-gp": moved } : rest };
    });
    settlePdf(pdf.id, 4);
    expect(getDraft("repo-gp").attachments[0]?.pages).toBe(4);
    clearDraft("repo-gp");
    settlePdf(pdf.id, 5);
    expect(getDraft("repo-gp").attachments).toEqual([]);
  });
});
