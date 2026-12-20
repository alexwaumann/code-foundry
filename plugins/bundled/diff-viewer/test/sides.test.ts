import { expect, test } from "bun:test";
import { allChanges, baseBranch, moved, sideName, toCommit } from "../src/sides.ts";

const sha = (c: string) => c.repeat(40);
const commit = (c: string, ...parents: string[]) => ({ commit: sha(c), shortCommit: c.repeat(7), parents: parents.map(sha), shallow: false, subject: c, author: "" });
const tab = { base: { kind: "merge-base" }, head: { kind: "working-tree" }, path: "new.ts", oldPath: "old.ts", seq: 2 } as const;

test("what a side is called", () => {
  expect(sideName({ kind: "merge-base" }, "origin/main")).toBe("origin/main");
  expect(sideName({ kind: "merge-base", ref: "main" }, "…")).toBe("main");
  expect(sideName({ kind: "ref", ref: sha("a") }, "")).toBe("aaaaaaa");
  expect(sideName({ kind: "ref", ref: "v1.2" }, "")).toBe("v1.2");
  expect(sideName({ kind: "stash", ref: "2" } as never, "")).toBe("2");
});

test("a commit is compared with its first parent, and the first commit with nothing", () => {
  expect(moved(tab, toCommit(commit("b", "a", "c"), tab))).toMatchObject({ base: { kind: "ref", ref: sha("a") }, head: { kind: "ref", ref: sha("b") }, commit: { sha: sha("b") } });
  expect(toCommit(commit("a"), tab).base).toEqual({ kind: "empty" });
});

test("the way back leads to where the first commit was chosen", () => {
  const first = moved(tab, toCommit(commit("b", "a"), tab));
  expect(first).not.toHaveProperty("path");
  const second = moved(first, toCommit(commit("c", "b"), { ...first, path: "other.ts" }));
  expect(second.commit).toEqual({ sha: sha("c"), back: { base: tab.base, head: tab.head, path: "new.ts", oldPath: "old.ts" } });
  expect(moved(second, allChanges(second.commit!))).toEqual(tab);
});

test("other sides leave the commit, and a file does not", () => {
  const at = moved(tab, toCommit(commit("b", "a"), tab));
  expect(moved(at, { path: "a.ts", head: at.head }).commit).toBe(at.commit);
  expect(moved(at, { base: { kind: "merge-base" } })).not.toHaveProperty("commit");
  expect(moved(at, { commit: null })).toEqual({ base: at.base, head: at.head, seq: 2 });
});

test("only what a change names is another", () => {
  expect(moved(tab, { base: { kind: "index" } })).toEqual({ ...tab, base: { kind: "index" } });
  expect(moved(tab, { path: "a.ts" })).toEqual({ base: tab.base, head: tab.head, path: "a.ts", seq: 2 });
  expect(moved({ ...tab, head: { kind: "index" } }, { head: null, path: null })).toEqual({ base: tab.base, head: tab.head, seq: 2 });
});

test("the branch that a checkout's one left, with and without a remote", () => {
  const at = { head: sha("a"), branch: "feat" };
  expect(baseBranch({ ...at, status: { base: { name: "origin/main" } } }, "main")).toBe("origin/main");
  expect(baseBranch(at, "main")).toBe("main");
  expect(baseBranch({ head: sha("a") }, "main")).toBe("main");
  expect([baseBranch({ ...at, branch: "main" }, "main"), baseBranch({ branch: "feat" }, "main"), baseBranch(at, undefined)]).toEqual(["HEAD", "HEAD", "HEAD"]);
});
