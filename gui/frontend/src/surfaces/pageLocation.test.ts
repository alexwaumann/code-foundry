import { describe, expect, it } from "vitest";
import { viewCommit } from "@/components/diff/commits";
import type { DiffSource } from "@/pagelib/operations";
import { COMMITTED_HEAD, DEFAULT_BASE, DEFAULT_HEAD, diffOfTab, diffTab, EMPTY_TREE, type DiffTarget } from "./diffTarget";
import { checkedChange, diffLocation, diffViewTarget, movedDiff, movedPrDiff, prDiffLocation } from "./pageLocation";

const target = (o: Partial<DiffTarget> = {}): DiffTarget => ({ project: "web", worktree: "/w", base: DEFAULT_BASE, head: DEFAULT_HEAD, file: "", oldPath: "", own: false, ...o });

const SHA = "c".repeat(40);
const PARENT = "b".repeat(40);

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
      const checked = checkedChange("diff", change, { path: path ?? null, head });
      if (typeof checked === "string") throw new Error(checked);
      return movedDiff(now, checked);
    };
    const first = set(t, { base: { kind: "ref", ref: PARENT }, head: { kind: "ref", ref: SHA }, path: null, commit: { sha: SHA, back } });
    // As the app's own list of commits has it (components/diff/commits.ts).
    expect(first).toEqual({ ...t, ...viewCommit(t, { sha: SHA, parent: PARENT }) });
    const next = set(first, { base: { kind: "ref", ref: SHA }, head: { kind: "ref", ref: PARENT }, commit: { sha: PARENT, back } });
    expect(next).toEqual({ ...first, ...viewCommit(first, { sha: PARENT, parent: SHA }) });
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
    expect(checkedChange("diff", {})).toEqual({});
    expect(checkedChange("diff", { base: { kind: "index" }, head: null })).toEqual({ base: { kind: "index" }, head: null });
    for (const ref of ["main", "origin/main", "HEAD~2", "v1^", "HEAD@{1}", "a".repeat(40)]) expect(checkedChange("diff", { head: { kind: "ref", ref } })).toEqual({ head: { kind: "ref", ref } });
    // A path is another file, so the source of a rename goes unless it is named.
    expect(checkedChange("diff", { path: "src/a b.ts" })).toEqual({ path: "src/a b.ts", oldPath: null });
    expect(checkedChange("diff", { path: "b.ts", oldPath: "a.ts" })).toEqual({ path: "b.ts", oldPath: "a.ts" });
    expect(checkedChange("diff", { path: "./vendor/lib/" })).toMatchObject({ path: "vendor/lib/" });
    // The source of a rename alone is of the file that the tab is at.
    expect(checkedChange("diff", { oldPath: "a.ts" }, { path: "b.ts" })).toEqual({ oldPath: "a.ts" });
    expect(checkedChange("diff", { oldPath: null })).toEqual({ oldPath: null });
    expect(checkedChange("pr-diff", { path: "a.ts" })).toEqual({ path: "a.ts" });
  });

  const side = (s: object) => ({ base: s as DiffSource });
  const head = { head: { kind: "ref", ref: SHA } };
  const at = (back: object = {}, sha = SHA) => ({ sha, back: { base: { kind: "merge-base" }, head: { kind: "working-tree" }, ...back } });
  it.each<[string, Parameters<typeof checkedChange>[0], unknown, RegExp]>([
    ["nothing", "diff", undefined, /^expected an object/],
    ["a list", "diff", ["a.ts"], /^expected an object/],
    ["how it was opened", "diff", { seq: 3 }, /^seq is not for the page/],
    ["what a thread narrowed it to", "diff", { paths: ["a.ts"] }, /^paths is not for the page/],
    ["what a thread hid", "diff", { hide: [] }, /^hide is not for the page/],
    ["a side of a pull request", "pr-diff", side({ kind: "index" }), /^base is not for the page/],
    ["anything of a file", "file", { line: 3 }, /^a page cannot set the location of this view$/],
    ["a word for a side", "diff", { base: "staged" }, /^base is not a side/],
    ["the app's own word for a side", "diff", side({ kind: "staged" }), /^base is not a side/],
    ["a side with more to it", "diff", side({ kind: "index", path: "a" }), /^base is not a side/],
    ["no ref", "diff", side({ kind: "ref" }), /needs a ref/],
    ["a ref with no use for one", "diff", side({ kind: "index", ref: "main" }), /only with the kind/],
    ["a path out of the checkout", "diff", { path: "../a.ts" }, /^path: file "..\/a.ts" must be a path inside/],
    ["one of Git's own files", "diff", { path: "a.ts", oldPath: ".git/config" }, /^oldPath: .* is inside \.git$/],
    ["no file by its name", "diff", { path: "" }, /^path: /],
    ["a commit of a pull request", "pr-diff", { commit: null }, /^commit is not for the page/],
    ["a commit that the tab is not at", "diff", { commit: at() }, /^commit goes with a head/],
    ["a commit with another head", "diff", { head: { kind: "ref", ref: PARENT }, commit: at() }, /^commit goes with a head/],
    ["a commit with a new tab's head", "diff", { head: null, commit: at() }, /^commit goes with a head/],
    ["a short sha", "diff", { head: { kind: "ref", ref: "ccccccc" }, commit: at({}, "ccccccc") }, /^commit needs its full sha/],
    ["a commit without a way back", "diff", { ...head, commit: { sha: SHA } }, /^commit needs its full sha and the way back/],
    ["a commit with more to it", "diff", { ...head, commit: { ...at(), subject: "Fix" } }, /nothing else$/],
    ["a way back to one side", "diff", { ...head, commit: at({ head: null }) }, /^commit.back needs a base and a head/],
    ["a way back to no side", "diff", { ...head, commit: at({ base: { kind: "staged" } }) }, /^commit.back: base is not a side/],
    ["a way back out of the checkout", "diff", { ...head, commit: at({ path: "../a.ts" }) }, /^commit.back: path: /],
    ["a way back to the source of a rename alone", "diff", { ...head, commit: at({ oldPath: "a.ts" }) }, /^commit.back: oldPath goes with a path/],
    ["a way back to a commit", "diff", { ...head, commit: at({ commit: at() }) }, /^commit.back: commit is not for the page/],
    ["a number", "diff", { oldPath: 3 }, /^oldPath: expected a path/],
    ["the source of a rename with no file", "diff", { oldPath: "a.ts" }, /^oldPath goes with a path/],
    ["the source of a rename without its file", "diff", { path: null, oldPath: "a.ts" }, /^oldPath goes with a path/],
    ["a path that a pull request cannot have", "pr-diff", { path: "./a.ts" }, /^path: expected a repository-relative/],
  ])("is refused: %s", (_name, view, change, why) => {
    expect(checkedChange(view, change)).toMatch(why);
  });

  it.each(["main..HEAD", "-p", "^main", "a b", "a:b", "a*", "a\u0000", "a".repeat(257)])("is refused: the ref %j", (ref) => {
    expect(checkedChange("diff", { head: { kind: "ref", ref } })).toMatch(/^head has a ref/);
  });
});
