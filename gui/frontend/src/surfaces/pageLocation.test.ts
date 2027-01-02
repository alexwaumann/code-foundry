import { describe, expect, it } from "vitest";
import type { DiffSource } from "@/pagelib/operations";
import { COMMITTED_HEAD, DEFAULT_BASE, DEFAULT_HEAD, diffOfTab, diffTab, EMPTY_TREE, type DiffTarget } from "./diffTarget";
import type { FileTarget } from "./fileTarget";
import { checkedChange, diffLocation, diffViewTarget, fileLocation, movedDiff, movedPrDiff, movedProjects, prDiffLocation, projectsRoute } from "./pageLocation";

const target = (o: Partial<DiffTarget> = {}): DiffTarget => ({ project: "web", worktree: "/w", base: DEFAULT_BASE, head: DEFAULT_HEAD, file: "", oldPath: "", own: false, ...o });

const SHA = "c".repeat(40);
const PARENT = "b".repeat(40);
/** The targets of the diff view: a checkout and a pull request. */
const W = "worktree:/w";
const PR = "pr:o/web#7";

describe("what a page is told of a Diff tab", () => {
  it.each<[string, Partial<DiffTarget>, object]>([
    ["a new tab", {}, { base: { kind: "merge-base" }, head: { kind: "working-tree" }, seq: 0 }],
    ["other sides", { base: { kind: "staged" }, head: COMMITTED_HEAD }, { base: { kind: "index" }, head: { kind: "ref", ref: "HEAD" }, seq: 0 }],
    ["the first commit", { base: { kind: "ref", ref: EMPTY_TREE } }, { base: { kind: "empty" }, head: { kind: "working-tree" }, seq: 0 }],
    ["opened at a renamed file", { file: "b.ts", oldPath: "a.ts", seq: 7 }, { base: { kind: "merge-base" }, head: { kind: "working-tree" }, path: "b.ts", oldPath: "a.ts", seq: 7 }],
    ["what a thread framed, without its words", { thread: "s-1", heading: "Look", note: "Why", paths: ["src", "a.ts"], hide: ["compare"] },
      { base: { kind: "merge-base" }, head: { kind: "working-tree" }, paths: ["src", "a.ts"], hide: ["compare"], seq: 0 }],
    ["one commit, with the way back", { base: { kind: "ref", ref: PARENT }, head: { kind: "ref", ref: SHA }, file: "c.ts", commit: { sha: SHA, base: { kind: "staged" }, head: COMMITTED_HEAD, file: "b.ts", oldPath: "a.ts" } },
      { base: { kind: "ref", ref: PARENT }, head: { kind: "ref", ref: SHA }, path: "c.ts", commit: { sha: SHA, back: { base: { kind: "index" }, head: { kind: "ref", ref: "HEAD" }, path: "b.ts", oldPath: "a.ts" } }, seq: 0 }],
    ["opened at a line of the old side", { file: "a.ts", seq: 2, mark: { line: 4, endLine: 6, side: "base" } },
      { base: { kind: "merge-base" }, head: { kind: "working-tree" }, path: "a.ts", seq: 2, line: 4, endLine: 6, side: "base" }],
    ["the first commit, from no file", { base: { kind: "ref", ref: EMPTY_TREE }, head: { kind: "ref", ref: SHA }, commit: { sha: SHA, base: DEFAULT_BASE, head: DEFAULT_HEAD, file: "", oldPath: "" } },
      { base: { kind: "empty" }, head: { kind: "ref", ref: SHA }, commit: { sha: SHA, back: { base: { kind: "merge-base" }, head: { kind: "working-tree" } } }, seq: 0 }],
  ])("%s", (_name, o, want) => {
    const t = target(o);
    expect(diffLocation(t)).toEqual(want);
    // It is all in the tab's params, so it is there after a restart.
    expect(diffLocation(diffOfTab(diffTab(t)) as DiffTarget)).toEqual(want);
  });

  it("is another target for each tab of a checkout, and the same whatever the tab shows", () => {
    const own = diffViewTarget(target());
    expect(own).toBe("worktree:/w");
    expect(diffViewTarget(target({ file: "a.ts", base: { kind: "staged" }, seq: 3 }))).toBe(own);
    const framed = [{ thread: "s-1" }, { thread: "s-2" }, { thread: "s-1", heading: "Look: here/é" }].map((o) => diffViewTarget(target(o)));
    expect(new Set([own, ...framed]).size).toBe(4);
    // One colon between the two parts and none in the first, whatever the title has in it.
    for (const t of framed) expect(t).toMatch(/^worktree:[^/:]+:\/w$/);
  });

  it("of a pull request is the file", () => {
    expect(prDiffLocation({ slug: "o/r", number: 1, file: "" })).toEqual({ seq: 0 });
    expect(prDiffLocation({ slug: "o/r", number: 1, file: "a.ts", seq: 2 })).toEqual({ path: "a.ts", seq: 2 });
    expect(prDiffLocation({ slug: "o/r", number: 1, file: "a.ts", seq: 2, mark: { line: 3, side: "head" } })).toEqual({ path: "a.ts", seq: 2, line: 3, side: "head" });
  });
});

describe("what a page is told of a File tab", () => {
  const file = (o: Partial<FileTarget> = {}): FileTarget => ({ project: "web", base: "/w", path: "/w/a.ts", ...o });
  const ask = { id: "a-1", thread: "s-1", note: "Put the key on line 2" };

  it("is null for a file opened with nothing more", () => {
    expect(fileLocation(file(), "", null)).toBeNull();
    expect(fileLocation(file({ seq: 3 }), "", null)).toBeNull();
  });

  it("has the line it was opened at", () => {
    expect(fileLocation(file({ line: 4, seq: 2 }), "", null)).toEqual({ line: 4, seq: 2 });
    expect(fileLocation(file({ line: 4, endLine: 9 }), "", null)).toEqual({ line: 4, endLine: 9, seq: 0 });
  });

  it("has a thread's request, which opens the editor and lets a missing file be made", () => {
    expect(fileLocation(file({ edit: true, ask, line: 2, seq: 1 }), "Keys", null)).toEqual({
      line: 2, seq: 1, edit: true, create: true, ask: { id: "a-1", threadId: "s-1", threadName: "Keys", note: "Put the key on line 2" },
    });
    expect(fileLocation(file({ edit: true, ask: { ...ask, saved: "e1" } }), "", null)?.ask).toEqual({ id: "a-1", threadId: "s-1", threadName: "", note: ask.note, saved: "e1" });
  });

  it("says why a held tab cannot edit", () => {
    expect(fileLocation(file({ heldFor: "s-1" }), "", "Read-only until this thread's worktree is ready")).toEqual({ seq: 0, readOnlyReason: "Read-only until this thread's worktree is ready" });
  });
});

describe("what a page sets", () => {
  const commit = { sha: "c1", base: DEFAULT_BASE, head: DEFAULT_HEAD, file: "a.ts", oldPath: "" };
  const inCommit = target({ base: { kind: "ref", ref: "c1^" }, head: { kind: "ref", ref: "c1" }, filter: "x", commit });

  it("changes only the members it names", () => {
    const t = target({ base: { kind: "staged" }, file: "b.ts", oldPath: "a.ts", filter: "x", seq: 4, note: "Why" });
    expect(movedDiff(t, {})).toEqual(t);
    expect(movedDiff(t, { head: { kind: "ref", ref: "v1" } })).toEqual({ ...t, head: { kind: "ref", ref: "v1" } });
    expect(movedDiff(t, { path: "c.ts", oldPath: null })).toEqual({ ...t, file: "c.ts", oldPath: "" });
    expect(movedDiff(t, { base: null, path: null, oldPath: null })).toEqual({ ...t, base: DEFAULT_BASE, file: "", oldPath: "" });
    expect(movedDiff(t, { base: { kind: "empty" } }).base).toEqual({ kind: "ref", ref: EMPTY_TREE });
  });

  it("leaves the line with another file or side, and keeps it otherwise", () => {
    const t = target({ file: "a.ts", seq: 4, mark: { line: 3, side: "head" } });
    expect(movedDiff(t, {})).toEqual(t);
    expect(movedDiff(t, { path: "a.ts" })).toEqual(t);
    expect(movedDiff(t, { path: "b.ts" })).not.toHaveProperty("mark");
    expect(movedDiff(t, { head: { kind: "index" } })).not.toHaveProperty("mark");
    const pr = { slug: "o/r", number: 1, file: "a.ts", seq: 2, mark: { line: 3, side: "base" as const } };
    expect(movedPrDiff(pr, { path: "a.ts" })).toEqual(pr);
    expect(movedPrDiff(pr, { path: "b.ts" })).toEqual({ slug: "o/r", number: 1, file: "b.ts", seq: 2 });
  });

  it("leaves the commit with another side, not with a file or the same side", () => {
    expect(movedDiff(inCommit, { path: "b.ts", head: { kind: "ref", ref: "c1" } })).toEqual({ ...inCommit, file: "b.ts" });
    expect(movedDiff(inCommit, { head: null })).not.toHaveProperty("commit");
  });

  it("puts the tab at a commit, at the next one and back", () => {
    const back = { base: { kind: "index" }, head: { kind: "ref", ref: "HEAD" }, path: "b.ts", oldPath: "a.ts" } as const;
    const t = target({ base: { kind: "staged" }, head: COMMITTED_HEAD, file: "b.ts", oldPath: "a.ts", filter: "x" });
    const set = (now: DiffTarget, change: object) => {
      const { path, head } = diffLocation(now);
      const checked = checkedChange("diff", W, change, { path: path ?? null, head });
      if (typeof checked === "string") throw new Error(checked);
      return movedDiff(now, checked);
    };
    const first = set(t, { base: { kind: "ref", ref: PARENT }, head: { kind: "ref", ref: SHA }, path: null, commit: { sha: SHA, back } });
    // The commit against its parent, the file the new list's to pick, and the tab's first view kept.
    const way = { base: t.base, head: t.head, file: t.file, oldPath: t.oldPath };
    expect(first).toEqual({ ...t, base: { kind: "ref", ref: PARENT }, head: { kind: "ref", ref: SHA }, file: "", oldPath: "", commit: { sha: SHA, ...way } });
    const next = set(first, { base: { kind: "ref", ref: SHA }, head: { kind: "ref", ref: PARENT }, commit: { sha: PARENT, back } });
    expect(next).toEqual({ ...first, base: { kind: "ref", ref: SHA }, head: { kind: "ref", ref: PARENT }, commit: { sha: PARENT, ...way } });
    expect(set(next, { ...back, commit: null })).toEqual(t);
    expect(set(next, back)).toEqual(t);
    // The way back alone, and leaving it with the sides as they are.
    expect(set(first, { commit: { sha: SHA, back: { base: back.base, head: back.head } } }).commit).toMatchObject({ file: "", oldPath: "" });
    expect(set(first, { commit: null })).toEqual({ ...first, commit: undefined });
  });

  it("of a pull request's diff keeps how it was opened", () => {
    const t = { slug: "o/r", number: 1, file: "a.ts", seq: 2 };
    expect(movedPrDiff(t, { path: "b.ts" })).toEqual({ ...t, file: "b.ts" });
    expect(movedPrDiff(t, { path: null })).toEqual({ ...t, file: "" });
    expect(movedPrDiff(t, {})).toEqual(t);
  });

  it("is taken as it is named", () => {
    expect(checkedChange("diff", W, {})).toEqual({});
    expect(checkedChange("diff", W, { base: { kind: "index" }, head: null })).toEqual({ base: { kind: "index" }, head: null });
    for (const ref of ["main", "origin/main", "HEAD~2", "v1^", "HEAD@{1}", "a".repeat(40)]) expect(checkedChange("diff", W, { head: { kind: "ref", ref } })).toEqual({ head: { kind: "ref", ref } });
    // A path is another file, so the source of a rename goes unless it is named.
    expect(checkedChange("diff", W, { path: "src/a b.ts" })).toEqual({ path: "src/a b.ts", oldPath: null });
    expect(checkedChange("diff", W, { path: "b.ts", oldPath: "a.ts" })).toEqual({ path: "b.ts", oldPath: "a.ts" });
    expect(checkedChange("diff", W, { path: "./vendor/lib/" })).toMatchObject({ path: "vendor/lib/" });
    // The source of a rename alone is of the file that the tab is at.
    expect(checkedChange("diff", W, { oldPath: "a.ts" }, { path: "b.ts" })).toEqual({ oldPath: "a.ts" });
    expect(checkedChange("diff", W, { oldPath: null })).toEqual({ oldPath: null });
    expect(checkedChange("diff", PR, { path: "a.ts" })).toEqual({ path: "a.ts" });
    // What the page may set is by its target: the same view of a pull request has a file alone.
    expect(checkedChange("diff", PR, { path: "a b.ts" })).toEqual({ path: "a b.ts" });
    expect(checkedChange("file", "file:/r/a.ts", { ask: null })).toEqual({ ask: null });
  });

  const side = (s: object) => ({ base: s as DiffSource });
  const head = { head: { kind: "ref", ref: SHA } };
  const at = (back: object = {}, sha = SHA) => ({ sha, back: { base: { kind: "merge-base" }, head: { kind: "working-tree" }, ...back } });
  it.each<[string, string, unknown, RegExp]>([
    ["nothing", W, undefined, /^expected an object/],
    ["a list", W, ["a.ts"], /^expected an object/],
    ["how it was opened", W, { seq: 3 }, /^seq is not for the page/],
    ["what a thread narrowed it to", W, { paths: ["a.ts"] }, /^paths is not for the page/],
    ["what a thread hid", W, { hide: [] }, /^hide is not for the page/],
    ["a side of a pull request", PR, side({ kind: "index" }), /^base is not for the page/],
    ["the line of a file", "file:/r/a.ts", { line: 3 }, /^line is not for the page/],
    ["a thread's request", "file:/r/a.ts", { ask: { id: "a-1", threadId: "s-1", note: "" } }, /^ask can only be set to null/],
    ["a request by its id", "file:/r/a.ts", { ask: "a-1" }, /^ask can only be set to null/],
    ["the request of a diff", W, { ask: null }, /^ask is not for the page/],
    ["a word for a side", W, { base: "staged" }, /^base is not a side/],
    ["the app's own word for a side", W, side({ kind: "staged" }), /^base is not a side/],
    ["a side with more to it", W, side({ kind: "index", path: "a" }), /^base is not a side/],
    ["no ref", W, side({ kind: "ref" }), /needs a ref/],
    ["a ref with no use for one", W, side({ kind: "index", ref: "main" }), /only with the kind/],
    ["a path out of the checkout", W, { path: "../a.ts" }, /^path: file "..\/a.ts" must be a path inside/],
    ["one of Git's own files", W, { path: "a.ts", oldPath: ".git/config" }, /^oldPath: .* is inside \.git$/],
    ["no file by its name", W, { path: "" }, /^path: /],
    ["a commit of a pull request", PR, { commit: null }, /^commit is not for the page/],
    ["a commit that the tab is not at", W, { commit: at() }, /^commit goes with a head/],
    ["a commit with another head", W, { head: { kind: "ref", ref: PARENT }, commit: at() }, /^commit goes with a head/],
    ["a commit with a new tab's head", W, { head: null, commit: at() }, /^commit goes with a head/],
    ["a short sha", W, { head: { kind: "ref", ref: "ccccccc" }, commit: at({}, "ccccccc") }, /^commit needs its full sha/],
    ["a commit without a way back", W, { ...head, commit: { sha: SHA } }, /^commit needs its full sha and the way back/],
    ["a commit with more to it", W, { ...head, commit: { ...at(), subject: "Fix" } }, /nothing else$/],
    ["a way back to one side", W, { ...head, commit: at({ head: null }) }, /^commit.back needs a base and a head/],
    ["a way back to no side", W, { ...head, commit: at({ base: { kind: "staged" } }) }, /^commit.back: base is not a side/],
    ["a way back out of the checkout", W, { ...head, commit: at({ path: "../a.ts" }) }, /^commit.back: path: /],
    ["a way back to the source of a rename alone", W, { ...head, commit: at({ oldPath: "a.ts" }) }, /^commit.back: oldPath goes with a path/],
    ["a way back to a commit", W, { ...head, commit: at({ commit: at() }) }, /^commit.back: commit is not for the page/],
    ["a number", W, { oldPath: 3 }, /^oldPath: expected a path/],
    ["the source of a rename with no file", W, { oldPath: "a.ts" }, /^oldPath goes with a path/],
    ["the source of a rename without its file", W, { path: null, oldPath: "a.ts" }, /^oldPath goes with a path/],
    ["a path that a pull request cannot have", PR, { path: "./a.ts" }, /^path: expected a repository-relative/],
  ])("is refused: %s", (_name, target, change, why) => {
    expect(checkedChange(target.startsWith("file:") ? "file" : "diff", target, change)).toMatch(why);
  });

  it.each(["main..HEAD", "-p", "^main", "a b", "a:b", "a*", "a\u0000", "a".repeat(257)])("is refused: the ref %j", (ref) => {
    expect(checkedChange("diff", W, { head: { kind: "ref", ref } })).toMatch(/^head has a ref/);
  });
});

describe("the Projects tab's route", () => {
  it.each<[string, Record<string, string>, ReturnType<typeof projectsRoute>]>([
    ["the overview", {}, { view: "projects", location: null }],
    ["a project's page", { project: "p1" }, { view: "project", target: "project:p1", location: null }],
    ["a project's page, with the row asked for", { project: "p1", worktree: "/w/x" }, { view: "project", target: "project:p1", location: { worktree: "/w/x" } }],
    ["a workspace's page, where no row is asked for", { workspace: "w-1", worktree: "/w/x" }, { view: "workspace", target: "workspace:w-1", location: null }],
    ["the project, of both", { project: "p1", workspace: "w-1" }, { view: "project", target: "project:p1", location: null }],
    ["the overview, for a row alone", { worktree: "/w/x" }, { view: "projects", location: null }],
  ])("is %s", (_, params, route) => {
    expect(projectsRoute(params)).toEqual(route);
  });

  it("lets go of the row once the project's page is on it, and keeps the page", () => {
    expect(movedProjects({ project: "p1", worktree: "/w/x" }, { worktree: null })).toEqual({ project: "p1" });
    expect(movedProjects({ project: "p1" }, {})).toEqual({ project: "p1" });
  });

  it("takes from a project's page the row only, to let it go", () => {
    expect(checkedChange("project", "project:p1", { worktree: null })).toEqual({ worktree: null });
  });

  it.each<[string, unknown, RegExp]>([
    ["a row", { worktree: "/w/x" }, /only be set to null/],
    ["another page", { project: "p2" }, /not for the page to set/],
    ["another member", { path: "a.ts" }, /not for the page to set/],
  ])("is refused from a project's page: %s", (_, change, why) => {
    expect(checkedChange("project", "project:p1", change)).toMatch(why);
  });

  it.each<["projects" | "workspace", string | undefined]>([["projects", undefined], ["workspace", "workspace:w-1"]])("is no location of the %s view, which goes to another page by the app's commands", (view, target) => {
    expect(checkedChange(view, target, { worktree: null })).toMatch(/cannot set/);
    expect(checkedChange(view, target, { project: "p1" })).toMatch(/cannot set/);
  });
});
