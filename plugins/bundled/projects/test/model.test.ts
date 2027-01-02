import { expect, it } from "bun:test";
import {
  checkoutColumns, checkoutOrder, folderProblem, nextStep, threadColumns, effectivePatterns, filterIndex, includeChange, includeSettingOf, freshness, leftoverReason, projectNameError, refusal, syncState, threadChangesCell, typedPattern,
  workspaceThreads, type Project, type Status, type Thread, type Workspace, type Worktree,
} from "../src/model";

const MIN = 60_000;
const NOW = 1_800_000_000_000;

function status(extra: Partial<Status> = {}): Status {
  return { staged: 0, modified: 0, untracked: 0, conflicted: 0, upstream: "", ahead: 0, behind: 0, baseRef: "origin/main", baseAhead: 0, landed: false, operation: "", ...extra };
}
function wt(path: string, extra: Partial<Worktree> = {}): Worktree {
  return { project: "p1", path, isMain: false, branch: path.split("/").pop() ?? "", managed: true, error: "", readAt: null, removable: false, cleanupReason: "", held: false, fetchedAt: null, ...extra };
}
function thread(id: string, extra: Partial<Thread> = {}): Thread {
  return {
    id, name: id, projectId: "p1", projectIds: [], workspaceId: "", worktreePath: "", checkouts: [], archivedAt: null, state: "", status: "idle",
    statusChangedAt: null, createdAt: null, lastActivityAt: null, branch: "", agent: false, ...extra,
  };
}
const project = (id: string, extra: Partial<Project> = {}): Project => ({ id, name: id, path: `/u/src/${id}`, repo: "", remotes: [], git: true, defaultBranch: "main", includeIgnored: [], error: "", folderGone: false, ...extra });

it("says how old the git state is: a failure, a cached read, a fetch, or nothing", () => {
  expect(freshness({ error: "lock held", readAt: NOW - 14 * MIN, fetchedAt: NOW - MIN }, NOW)).toEqual({ text: "Refresh failed · 14m ago", failed: true });
  expect(freshness({ error: "lock held", readAt: null, fetchedAt: null }, NOW)).toEqual({ text: "Refresh failed", failed: true });
  expect(freshness({ error: "", readAt: NOW - 3 * MIN, fetchedAt: NOW - MIN }, NOW).text).toBe("refreshed 3m ago");
  expect(freshness({ error: "", readAt: null, fetchedAt: NOW - 3 * MIN }, NOW).text).toBe("fetched 3m ago");
  expect(freshness({ error: "", readAt: null, fetchedAt: NOW - 10_000 }, NOW).text).toBe("fetched just now");
  expect(freshness({ error: "", readAt: null, fetchedAt: null }, NOW).text).toBe("");
});

it("puts main and the worktrees a thread is on in the table, the others in the leftovers", () => {
  const trees = [wt("/w/main", { isMain: true, branch: "main" }), wt("/w/a"), wt("/w/b"), wt("/w/c")];
  const threads = [
    thread("t1", { worktreePath: "/w/b", status: "busy" }),
    thread("t2", { worktreePath: "/w/c", lastActivityAt: NOW }),
    thread("t3", { worktreePath: "/w/a", archivedAt: NOW }),
  ];
  // Working first, then main, then the rest by activity.
  expect(checkoutOrder(trees, threads)).toEqual({ checkouts: ["/w/b", "/w/main", "/w/c"], leftovers: ["/w/a"] });
});

it("drops the checkouts' columns by the table's own width", () => {
  expect(checkoutColumns(1000, { remote: true, github: true })).toEqual({ threads: true, changes: true, sync: true, pr: true });
  expect(checkoutColumns(800, { remote: true, github: false })).toEqual({ threads: true, changes: true, sync: false, pr: false });
  expect(checkoutColumns(500, { remote: false, github: true })).toEqual({ threads: false, changes: false, sync: false, pr: true });
});

it("drops a workspace's Threads columns by the table's own width: Runs in, then Changes", () => {
  expect(threadColumns(800)).toEqual({ runsIn: true, changes: true });
  expect(threadColumns(500)).toEqual({ runsIn: false, changes: true });
  expect(threadColumns(320)).toEqual({ runsIn: false, changes: false });
});

it("says why a project's folder cannot be read, and offers no next step then", () => {
  const gone = project("gp", { error: "its folder is not there: moved or deleted" });
  expect(folderProblem(gone)).toBe("Its folder is not there: moved or deleted");
  expect(folderProblem(project("cf"))).toBe("");
  expect(nextStep(gone, 0)).toBeNull();
  expect(nextStep({ ...gone, git: false }, 0)).toBeNull();
  expect(nextStep(project("plain", { git: false }), 0)).toBe("init");
});

it("says a checkout's sync with its upstream", () => {
  expect(syncState(status())).toEqual({ kind: "none", text: "not pushed" });
  expect(syncState(status({ upstream: "origin/a" }))).toEqual({ kind: "even", text: "up to date" });
  expect(syncState(status({ upstream: "origin/a", ahead: 2 }))).toEqual({ kind: "ahead", text: "2 to push" });
  expect(syncState(status({ upstream: "origin/a", ahead: 2, behind: 1 }))).toEqual({ kind: "diverged", text: "diverged ↑2 ↓1" });
});

it("says why a leftover stayed", () => {
  const reason = (w: Worktree, archivedAt: number | null = null, terminal = false) => leftoverReason(w, { defaultBranch: "main", archivedAt, terminal, now: NOW });
  expect(reason(wt("/w/a", { status: status({ baseAhead: 2, modified: 1 }) }))).toBe("2 commits not on main · 1 uncommitted file");
  expect(reason(wt("/w/a", { status: status({ landed: true }) }), NOW - 2 * 60 * MIN)).toBe("clean · merged · last thread archived 2h ago");
  expect(reason(wt("/w/a", { managed: false, branch: "", status: status() }), null, true)).toBe("made outside Code Foundry · detached HEAD · clean · a terminal is open in it");
});

it("filters projects by name, slug, branch or path, and workspaces by name or member", () => {
  const projects = [project("api", { repo: "org/api" }), project("web")];
  const workspaces: Workspace[] = [{ id: "w1", name: "login", projectIds: ["web"], rootPath: "", rootMissing: false, defaultPrimary: "", managedDir: "", instructions: "", skills: [] }];
  const trees = [wt("/u/src/api/.wt/fix-auth", { project: "api", branch: "fix-auth" })];
  const shown = (q: string) => {
    const r = filterIndex(q, projects, trees, workspaces);
    return [[...r.projects], [...r.workspaces]];
  };
  expect(shown("")).toEqual([["api", "web"], ["w1"]]);
  expect(shown("ORG/")).toEqual([["api"], []]);
  expect(shown("auth")).toEqual([["api"], []]);
  expect(shown("web")).toEqual([["web"], ["w1"]]);
  expect(shown("nothing")).toEqual([[], []]);
});

it("refuses a project name as the daemon would", () => {
  const others = [{ id: "p2", name: "Web" }];
  expect(projectNameError("api", others)).toBe("");
  expect(projectNameError("web", others)).not.toBe("");
  expect(projectNameError("  ", others)).not.toBe("");
});

it("sums a workspace thread's changes over its checkouts", () => {
  expect(threadChangesCell([])).toBe("");
  expect(threadChangesCell([status(), status()])).toBe("clean");
  expect(threadChangesCell([status({ modified: 2, baseAhead: 1 }), status({ untracked: 1, baseAhead: 2 })])).toBe("3 files · 3 commits");
});

it("lists a workspace's threads, working first, and counts the archived ones", () => {
  const threads = [
    thread("a", { workspaceId: "w1", lastActivityAt: NOW }),
    thread("b", { workspaceId: "w1", status: "busy" }),
    thread("c", { workspaceId: "w1", archivedAt: NOW }),
    thread("d", { workspaceId: "w2" }),
  ];
  expect(workspaceThreads(threads, "w1")).toEqual({ ids: ["b", "a"], caption: "1 working · 1 idle · 1 archived" });
  expect(workspaceThreads(threads, "w3")).toEqual({ ids: [], caption: "none yet" });
});

it("lists the include patterns, the setting's first, and refuses a comma", () => {
  expect(effectivePatterns([".env*"], [".env*", "scratch/"])).toEqual([{ pattern: ".env*", scope: "all" }, { pattern: "scratch/", scope: "project" }]);
  expect(typedPattern("  docs/ ")).toEqual({ pattern: "docs/", error: "" });
  expect(typedPattern("a,b").error).not.toBe("");
});

it("includeSettingOf knows the setting only once it answered without an error, and as a list", () => {
  expect(includeSettingOf(undefined, false, undefined)).toEqual({});
  expect(includeSettingOf([".env*"], true, "unavailable")).toEqual({ error: "unavailable" });
  expect(includeSettingOf([".env*", ".env*", "dist/"], true, undefined)).toEqual({ list: [".env*", "dist/"] });
  expect(includeSettingOf(".env*, dist/", true, undefined)).toEqual({ list: [".env*", "dist/"] });
  expect(includeSettingOf(undefined, true, undefined)).toEqual({ list: [] });
  expect(includeSettingOf({ a: 1 }, true, undefined).list).toBeUndefined();
  expect(includeSettingOf([1], true, undefined).list).toBeUndefined();
});

it("includeChange writes nothing from a list it has not read: ⌘Enter before the setting's answer or after a failed read", () => {
  // Before the answer, or after a failure, useIncludeSetting gives no list.
  expect(includeChange("add", "dist/", "all", undefined, [".env"])).toBe("unknown");
  expect(includeChange("add", "dist/", "project", undefined, [".env"])).toBe("unknown");
  expect(includeChange("remove", ".env", "project", [".env*"], undefined)).toBe("unknown");
  expect(includeChange("add", "dist/", "all", [".env*"], [])).toEqual({ next: [".env*", "dist/"] });
  expect(includeChange("add", ".env*", "project", [".env*"], [])).toBe("nothing");
  expect(includeChange("add", "dist/", "project", [".env*"], ["a/"])).toEqual({ next: ["a/", "dist/"] });
  expect(includeChange("remove", ".env*", "all", [".env*", "dist/"], [])).toEqual({ next: ["dist/"] });
  expect(includeChange("remove", "x/", "all", [".env*"], [])).toBe("nothing");
});

it("a refusal reads as the app's window says it: without the command's name and the CLI's hint", () => {
  expect(refusal('worktree.delete: no worktree "x" (`code-foundry worktree list` lists them)')).toBe('No worktree "x"');
  expect(refusal("project.remove: 2 projects are named app; pass an id")).toBe("2 projects are named app; pass an id");
  // GitHub's and a plugin's words, and a hint mid-sentence, stay as they are.
  expect(refusal("GraphQL: Name already exists on this account")).toBe("GraphQL: Name already exists on this account");
  expect(refusal("no space (see `code-foundry layout get`) here")).toBe("no space (see `code-foundry layout get`) here");
  expect(refusal("Could not reach the daemon.")).toBe("Could not reach the daemon.");
});

